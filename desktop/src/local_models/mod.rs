//! Language models on this computer: the GGUF files in LM Studio's models folder, which Yogurt,
//! LM Studio and llama.cpp share so no app keeps a copy of its own, and the llama.cpp server that
//! runs one for the chat. The webview names a model by its path inside that folder and never
//! gives a path or an argument: what the server is started with is decided here.

use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub mod download;
pub mod mlx;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::capabilities::DesktopCapabilities;

/// The port the server listens on, on this computer only. The frontend's local connection uses it.
const PORT: u16 = 8421;
/// A large model takes a while to read into memory, and the server answers only once it has.
const READY_DEADLINE: Duration = Duration::from_secs(300);
/// The design instructions and tools alone come to about 48,000 tokens, so a small window refuses
/// even the first message; this is room for them and a long conversation. Memory barely grows with it.
const CONTEXT_TOKENS: &str = "131072";
/// Folders below the models folder that are looked into: publisher, model, then the file.
const SCAN_DEPTH: usize = 3;

/// LM Studio's models folder, where each model sits in `<publisher>/<model>/`.
fn models_root() -> Option<PathBuf> {
    std::env::home_dir().map(|home| home.join(".lmstudio").join("models"))
}

/// How a model runs: a GGUF file on llama.cpp, or an MLX folder on `mlx_lm.server`.
#[derive(Serialize, Debug, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Gguf,
    Mlx,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
    kind: Kind,
    /// An MLX model that reads images, which only the vision server runs.
    vision: bool,
    /// The file's path inside the models folder, with `/`, which names the model to start.
    id: String,
    /// The file's name without `.gguf`.
    name: String,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalModels {
    root: String,
    /// Whether `llama-server` is installed, so the frontend can say how to get it before a model is chosen.
    server_installed: bool,
    /// Whether `mlx_lm.server` is installed, which runs the MLX models.
    mlx_installed: bool,
    /// Whether `mlx_vlm.server` is installed, which runs the MLX models that read images.
    mlx_vision_installed: bool,
    models: Vec<LocalModel>,
}

/// A vision projector sits beside a model's weights and is no model of its own.
fn is_model_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".gguf") && !lower.contains("mmproj") && !name.starts_with('.')
}

fn scan(dir: &Path, prefix: &str, depth: usize, found: &mut Vec<LocalModel>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        let id = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        if meta.is_dir() {
            // `<publisher>/<model>` holding a whole MLX model is that model, not a place to look in.
            if depth == 1 {
                if let Some(bytes) = mlx::model_bytes(&entry.path()) {
                    found.push(LocalModel {
                        kind: Kind::Mlx,
                        vision: mlx::reads_images(&entry.path()),
                        id,
                        name,
                        bytes,
                    });
                    continue;
                }
            }
            if depth + 1 < SCAN_DEPTH {
                scan(&entry.path(), &id, depth + 1, found);
            }
        } else if meta.is_file() && is_model_file(&name) {
            found.push(LocalModel {
                kind: Kind::Gguf,
                vision: false,
                name: name
                    .trim_end_matches(".gguf")
                    .trim_end_matches(".GGUF")
                    .to_owned(),
                id,
                bytes: meta.len(),
            });
        }
    }
}

/// The vision projector beside a model's file, which llama.cpp needs to read images: the one named
/// for the model when there are several, otherwise the only one in the folder.
fn projector_for(model: &Path) -> Option<PathBuf> {
    let stem = model.file_stem()?.to_string_lossy().to_ascii_lowercase();
    let mut found: Vec<PathBuf> = std::fs::read_dir(model.parent()?)
        .ok()?
        .flatten()
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            name.starts_with("mmproj") && name.ends_with(".gguf")
        })
        .map(|entry| entry.path())
        .collect();
    found.sort();
    let named = found.iter().find(|path| {
        let name = path
            .file_stem()
            .map(|n| n.to_string_lossy().to_ascii_lowercase())
            .unwrap_or_default();
        // `mmproj-<model>-<quantization>`: the model's own name sits between.
        name.strip_prefix("mmproj-")
            .and_then(|rest| rest.rsplit_once('-'))
            .is_some_and(|(base, _)| stem.starts_with(base))
    });
    match named {
        Some(path) => Some(path.clone()),
        None if found.len() == 1 => found.pop(),
        None => None,
    }
}

fn list_models(root: &Path) -> Vec<LocalModel> {
    let mut found = Vec::new();
    scan(root, "", 0, &mut found);
    found.sort_by(|a, b| a.id.cmp(&b.id));
    found
}

/// What a model id names: a `.gguf` file, or an MLX model's folder.
#[derive(Debug, PartialEq, Eq)]
struct Resolved {
    kind: Kind,
    path: PathBuf,
}

/// The model an id names, only when it is inside the models folder: a `.gguf` file, or a whole MLX
/// model's `<publisher>/<model>` folder. No absolute path, no `..`, and nothing a link leads out of
/// the folder with.
fn resolve_model(root: &Path, id: &str) -> Result<Resolved, &'static str> {
    let relative = Path::new(id);
    let names: Vec<String> = relative
        .components()
        .filter_map(|part| match part {
            Component::Normal(name) => Some(name.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    let plain = !id.is_empty() && names.len() == relative.components().count();
    let kind = match names.last() {
        Some(last) if is_model_file(last) => Kind::Gguf,
        Some(_) if names.len() == 2 => Kind::Mlx,
        _ => return Err("no-such-model"),
    };
    if !plain {
        return Err("no-such-model");
    }
    let path = root
        .join(relative)
        .canonicalize()
        .map_err(|_| "no-such-model")?;
    let root = root.canonicalize().map_err(|_| "no-such-model")?;
    let inside = path.starts_with(&root);
    let whole = match kind {
        Kind::Gguf => path.is_file(),
        Kind::Mlx => path.is_dir() && mlx::model_bytes(&path).is_some(),
    };
    if inside && whole {
        Ok(Resolved { kind, path })
    } else {
        Err("no-such-model")
    }
}

struct Running {
    model: String,
    child: Child,
}

#[derive(Default)]
pub struct LocalServer(Mutex<Option<Running>>);

impl LocalServer {
    fn stop(&self) {
        if let Some(mut running) = self.0.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = running.child.kill();
            let _ = running.child.wait();
        }
    }

    /// Starts the server on a model unless it already runs that one; false when it was already running.
    fn ensure_started(
        &self,
        program: &Path,
        model: &str,
        target: &Resolved,
        root: &Path,
    ) -> Result<bool, &'static str> {
        let mut slot = self.0.lock().map_err(|_| "exited")?;
        if let Some(running) = slot.as_mut() {
            if running.model == model && matches!(running.child.try_wait(), Ok(None)) {
                return Ok(false);
            }
            let _ = running.child.kill();
            let _ = running.child.wait();
            *slot = None;
        }
        let mut command = Command::new(program);
        match target.kind {
            Kind::Gguf => {
                command.arg("-m").arg(&target.path);
                if let Some(projector) = projector_for(&target.path) {
                    command.arg("--mmproj").arg(projector);
                }
                command
                    .args(["--host", "127.0.0.1", "--port", &PORT.to_string()])
                    // Without its own chat template the server cannot hand a model's tool calls back.
                    // One conversation at a time, so the whole window is that conversation's, not a quarter of it.
                    .args([
                        "--jinja",
                        "-c",
                        CONTEXT_TOKENS,
                        "-np",
                        "1",
                        "--alias",
                        model,
                    ]);
            }
            // Started in the models folder and given the model's id as its path there, so the id the
            // chat sends is the very name the server runs: any other name it would look up online.
            Kind::Mlx => {
                command.current_dir(root).arg("--model").arg(model).args([
                    "--host",
                    "127.0.0.1",
                    "--port",
                    &PORT.to_string(),
                ]);
            }
        }
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log_file())
            .spawn()
            .map_err(|_| "missing-server")?;
        *slot = Some(Running {
            model: model.to_owned(),
            child,
        });
        Ok(true)
    }

    /// Whether the server for this model is still there, for the wait to stop when it died.
    fn alive(&self, model: &str) -> bool {
        self.0.lock().is_ok_and(|mut slot| {
            slot.as_mut().is_some_and(|running| {
                running.model == model && matches!(running.child.try_wait(), Ok(None))
            })
        })
    }
}

/// Where the server writes what it says, which is how a request it refused is told from one it
/// never got. Replaced at each start; the server runs without it when the file cannot be made.
pub fn log_path() -> PathBuf {
    std::env::temp_dir().join("open-pencil-llama-server.log")
}

fn log_file() -> Stdio {
    std::fs::File::create(log_path()).map_or_else(|_| Stdio::null(), Stdio::from)
}

/// The models in the models folder, which is made when it is not there yet so a download has a place.
#[tauri::command]
pub fn local_models_list() -> Result<LocalModels, String> {
    let root = models_root().ok_or("Could not find the home folder")?;
    let _ = std::fs::create_dir_all(&root);
    Ok(LocalModels {
        server_installed: which::which("llama-server").is_ok(),
        mlx_installed: mlx::find_server().is_some(),
        mlx_vision_installed: mlx::find_vision_server().is_some(),
        models: list_models(&root),
        root: root.to_string_lossy().into_owned(),
    })
}

/// Starts the server on a model and answers once it can take requests. The `Err` is one of
/// `disabled`, `no-such-model`, `missing-server`, `exited` and `timeout`, which the frontend words.
#[tauri::command]
pub async fn local_server_start(
    capabilities: State<'_, DesktopCapabilities>,
    server: State<'_, LocalServer>,
    model: String,
) -> Result<(), String> {
    if !capabilities.host_processes {
        return Err("disabled".into());
    }
    let root = models_root().ok_or("no-such-model")?;
    let target = resolve_model(&root, &model)?;
    let program = match target.kind {
        Kind::Gguf => which::which("llama-server").ok(),
        // A model that reads images runs on the vision server alone; the text server does not know it.
        Kind::Mlx if mlx::reads_images(&target.path) => mlx::find_vision_server(),
        Kind::Mlx => mlx::find_server(),
    }
    .ok_or("missing-server")?;
    server.ensure_started(&program, &model, &target, &root)?;
    let vision = target.kind == Kind::Mlx && mlx::reads_images(&target.path);

    let client = reqwest::Client::new();
    let health = format!("http://127.0.0.1:{PORT}/health");
    let deadline = Instant::now() + READY_DEADLINE;
    loop {
        if !server.alive(&model) {
            return Err("exited".into());
        }
        let ready = match client
            .get(&health)
            .timeout(Duration::from_secs(2))
            .send()
            .await
        {
            // The vision server answers before its model is read in, and says when it has.
            Ok(response) if response.status().is_success() => {
                !vision
                    || response
                        .text()
                        .await
                        .is_ok_and(|body| body.contains("\"model_ready\":true"))
            }
            _ => false,
        };
        if ready {
            return Ok(());
        }
        if Instant::now() >= deadline {
            return Err("timeout".into());
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

#[tauri::command]
pub fn local_server_stop(server: State<'_, LocalServer>) {
    server.stop();
}

/// The server belongs to the app: it stops when the app does.
pub fn stop_on_exit(app: &AppHandle) {
    if let Some(server) = app.try_state::<LocalServer>() {
        server.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree(files: &[&str]) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "open-pencil-models-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        for file in files {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"gguf").unwrap();
        }
        root
    }

    #[test]
    fn lists_models_by_their_path_and_skips_what_is_not_a_model() {
        let root = tree(&[
            "google/gemma/gemma-q4.gguf",
            "google/gemma/gemma-q4.gguf.ok",
            "google/gemma/mmproj-gemma.gguf",
            "unsloth/small/small-Q3.gguf",
            "unsloth/small/small-Q3.gguf.part",
            "loose.gguf",
            "a/b/c/too-deep.gguf",
            ".hidden/x/y.gguf",
        ]);
        let ids: Vec<String> = list_models(&root).into_iter().map(|m| m.id).collect();
        assert_eq!(
            ids,
            vec![
                "google/gemma/gemma-q4.gguf",
                "loose.gguf",
                "unsloth/small/small-Q3.gguf"
            ]
        );
        let first = &list_models(&root)[0];
        assert_eq!((first.name.as_str(), first.bytes), ("gemma-q4", 4));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn finds_the_vision_projector_beside_a_model() {
        let root = tree(&[
            "o/vl/Qwen-VL-Q4_K_M.gguf",
            "o/vl/mmproj-Qwen-VL-Q8_0.gguf",
            "o/vl/mmproj-Other-F16.gguf",
            "o/lone/lone-Q4.gguf",
            "o/lone/mmproj-F16.gguf",
            "o/plain/plain-Q4.gguf",
        ]);
        let found = |file: &str| {
            projector_for(&root.join(file))
                .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
        };
        assert_eq!(
            found("o/vl/Qwen-VL-Q4_K_M.gguf").as_deref(),
            Some("mmproj-Qwen-VL-Q8_0.gguf")
        );
        assert_eq!(
            found("o/lone/lone-Q4.gguf").as_deref(),
            Some("mmproj-F16.gguf")
        );
        assert_eq!(found("o/plain/plain-Q4.gguf"), None);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn lists_a_whole_mlx_model_by_its_folder_and_resolves_it() {
        let root = tree(&[
            "mlx-community/Qwen-4bit/config.json",
            "mlx-community/Qwen-4bit/model.safetensors",
            "mlx-community/Qwen-4bit/tokenizer.json",
            "mlx-community/Half/config.json",
            "google/gemma/gemma-q4.gguf",
        ]);
        let listed = list_models(&root);
        let mlx: Vec<_> = listed.iter().filter(|m| m.kind == Kind::Mlx).collect();
        assert_eq!(mlx.len(), 1);
        assert_eq!(
            (mlx[0].id.as_str(), mlx[0].name.as_str()),
            ("mlx-community/Qwen-4bit", "Qwen-4bit")
        );
        assert_eq!(listed.len(), 2, "a folder with no weights is not listed");
        let resolved = resolve_model(&root, "mlx-community/Qwen-4bit").unwrap();
        assert_eq!(resolved.kind, Kind::Mlx);
        assert_eq!(
            resolve_model(&root, "mlx-community/Half"),
            Err("no-such-model")
        );
        assert_eq!(
            resolve_model(&root, "mlx-community/../google"),
            Err("no-such-model")
        );
        assert_eq!(resolve_model(&root, "mlx-community"), Err("no-such-model"));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_missing_folder_has_no_models() {
        assert!(list_models(Path::new("/open-pencil-no-such-folder")).is_empty());
    }

    #[test]
    fn resolves_only_gguf_files_inside_the_folder() {
        let root = tree(&["google/gemma/gemma-q4.gguf", "notes.txt"]);
        assert!(resolve_model(&root, "google/gemma/gemma-q4.gguf").is_ok());
        for bad in [
            "",
            "../outside.gguf",
            "google/../../outside.gguf",
            "/etc/passwd.gguf",
            "notes.txt",
            "google/gemma/missing.gguf",
            "google/gemma/mmproj-x.gguf",
            "google/gemma",
        ] {
            assert_eq!(resolve_model(&root, bad), Err("no-such-model"), "{bad}");
        }
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leaves_the_folder_is_refused() {
        let root = tree(&["a/b/real.gguf"]);
        let outside =
            std::env::temp_dir().join(format!("open-pencil-outside-{}.gguf", std::process::id()));
        std::fs::write(&outside, b"x").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("a/b/link.gguf")).unwrap();
        assert_eq!(resolve_model(&root, "a/b/link.gguf"), Err("no-such-model"));
        assert!(resolve_model(&root, "a/b/real.gguf").is_ok());
        let _ = std::fs::remove_dir_all(root);
        let _ = std::fs::remove_file(outside);
    }

    #[test]
    fn starting_without_the_program_says_so() {
        let server = LocalServer::default();
        let result = server.ensure_started(
            Path::new("/open-pencil/no-llama-server"),
            "m.gguf",
            &Resolved {
                kind: Kind::Gguf,
                path: PathBuf::from("/x"),
            },
            Path::new("/"),
        );
        assert_eq!(result, Err("missing-server"));
        assert!(!server.alive("m.gguf"));
    }

    /// Runs the real servers on every MLX model in the folder: `cargo test -- --ignored mlx_server`.
    /// A model that reads images is given a red picture and must say so.
    #[test]
    #[ignore = "needs mlx-lm (and mlx-vlm) and MLX models in the models folder"]
    fn mlx_server_starts_on_each_model_in_the_folder() {
        const RED: &str = "iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAABC0lEQVR4nO3OMQ0AIAAEsfdvGhyw9gaSCujO9j34QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UGcH8T5QZwfxPlBnB/E+UHcBWwZ3g5gacwjAAAAAElFTkSuQmCC";
        let root = models_root().unwrap();
        let models: Vec<_> = list_models(&root)
            .into_iter()
            .filter(|m| m.kind == Kind::Mlx)
            .collect();
        assert!(!models.is_empty(), "an MLX model in the models folder");
        let curl = |args: &[&str]| {
            let out = std::process::Command::new("curl")
                .args(args)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        for model in models {
            let target = resolve_model(&root, &model.id).unwrap();
            let program = if model.vision {
                mlx::find_vision_server().expect("mlx_vlm.server")
            } else {
                mlx::find_server().expect("mlx_lm.server")
            };
            let server = LocalServer::default();
            assert_eq!(
                server.ensure_started(&program, &model.id, &target, &root),
                Ok(true)
            );
            assert_eq!(
                server.ensure_started(&program, &model.id, &target, &root),
                Ok(false)
            );
            let health = format!("http://127.0.0.1:{PORT}/health");
            let mut ready = false;
            for _ in 0..240 {
                let body = curl(&["-s", "-m", "2", &health]);
                if body.contains("ok") && !model.vision || body.contains("\"model_ready\":true") {
                    ready = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(500));
            }
            let url = format!("http://127.0.0.1:{PORT}/v1/chat/completions");
            let ask = |content: String| {
                curl(&[
                    "-s",
                    "-m",
                    "120",
                    &url,
                    "-H",
                    "content-type: application/json",
                    "-d",
                    &format!(
                        r#"{{"model":"{}","max_tokens":12,"messages":[{{"role":"user","content":{content}}}]}}"#,
                        model.id
                    ),
                ])
            };
            let text = ask(r#""Say hi""#.into());
            let picture = model.vision.then(|| ask(format!(
                r#"[{{"type":"text","text":"What color is this image? One word."}},{{"type":"image_url","image_url":{{"url":"data:image/png;base64,{RED}"}}}}]"#
            )));
            server.stop();
            assert!(ready, "{}: the server never became ready", model.id);
            assert!(
                text.contains("\"choices\""),
                "{}: no reply: {text}",
                model.id
            );
            if let Some(picture) = picture {
                assert!(
                    picture.to_lowercase().contains("red"),
                    "{}: {picture}",
                    model.id
                );
            }
        }
    }
}
