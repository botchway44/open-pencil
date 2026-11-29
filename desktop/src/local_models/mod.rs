//! Language models on this computer: the GGUF files in LM Studio's models folder, which Yogurt,
//! LM Studio and llama.cpp share so no app keeps a copy of its own, and the llama.cpp server that
//! runs one for the chat. The webview names a model by its path inside that folder and never
//! gives a path or an argument: what the server is started with is decided here.

use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub mod download;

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

#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModel {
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
            if depth + 1 < SCAN_DEPTH {
                scan(&entry.path(), &id, depth + 1, found);
            }
        } else if meta.is_file() && is_model_file(&name) {
            found.push(LocalModel {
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

/// The file a model id names, only when it is a `.gguf` inside the models folder: no absolute
/// path, no `..`, and nothing a link leads out of the folder with.
fn resolve_model(root: &Path, id: &str) -> Result<PathBuf, &'static str> {
    let relative = Path::new(id);
    let plain = !id.is_empty()
        && relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        && is_model_file(
            &relative
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default(),
        );
    if !plain {
        return Err("no-such-model");
    }
    let file = root
        .join(relative)
        .canonicalize()
        .map_err(|_| "no-such-model")?;
    let root = root.canonicalize().map_err(|_| "no-such-model")?;
    if file.starts_with(&root) && file.is_file() {
        Ok(file)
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
        file: &Path,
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
        command.arg("-m").arg(file);
        if let Some(projector) = projector_for(file) {
            command.arg("--mmproj").arg(projector);
        }
        let child = command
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
            ])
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
    let file = resolve_model(&root, &model)?;
    let program = which::which("llama-server").map_err(|_| "missing-server")?;
    server.ensure_started(&program, &model, &file)?;

    let client = reqwest::Client::new();
    let health = format!("http://127.0.0.1:{PORT}/health");
    let deadline = Instant::now() + READY_DEADLINE;
    loop {
        if !server.alive(&model) {
            return Err("exited".into());
        }
        let ready = client
            .get(&health)
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .is_ok_and(|response| response.status().is_success());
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
            Path::new("/x"),
        );
        assert_eq!(result, Err("missing-server"));
        assert!(!server.alive("m.gguf"));
    }
}
