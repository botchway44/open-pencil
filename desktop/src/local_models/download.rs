//! Getting a model from Hugging Face into the models folder, where every app that reads it finds
//! it. A model already there is not downloaded again, and one that stopped part way carries on
//! from where it stopped.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime, State};
use tokio::io::AsyncWriteExt;

use super::models_root;

const HOST: &str = "https://huggingface.co";
/// The event the window listens to for how far a download has come.
const PROGRESS_EVENT: &str = "local-model-download";
/// Often enough for a smooth bar, rarely enough not to flood the window.
const REPORT_EVERY: Duration = Duration::from_millis(250);

/// The models being downloaded now, so one is never fetched twice at once, each with the flag
/// that stops it.
#[derive(Default)]
pub struct Downloads(Mutex<HashMap<String, Arc<AtomicBool>>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Progress {
    id: String,
    received: u64,
    /// 0 when the server did not say how big the file is.
    total: u64,
}

/// One folder or file name of a repository: letters, digits, dots, dashes and underscores, never
/// hidden or `..`, so nothing it names can leave the models folder.
fn plain_name(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('.')
        && part
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Where a repository's file goes, `<models>/<owner>/<repo>/<file name>`, and the id that names it.
fn target(root: &Path, repo: &str, file: &str) -> Result<(PathBuf, String), &'static str> {
    let mut names = repo.split('/');
    let (Some(owner), Some(name), None) = (names.next(), names.next(), names.next()) else {
        return Err("invalid");
    };
    let segments: Vec<&str> = file.split('/').collect();
    let Some(base) = segments.last().copied() else {
        return Err("invalid");
    };
    if !plain_name(owner)
        || !plain_name(name)
        || !segments.iter().all(|part| plain_name(part))
        || !(is_gguf(base) || super::mlx::is_model_file(base))
    {
        return Err("invalid");
    }
    Ok((
        root.join(owner).join(name).join(base),
        format!("{owner}/{name}/{base}"),
    ))
}

/// A model file, or the vision projector that goes beside it: both are `.gguf` files. A file of an
/// MLX model is checked apart, by `mlx::is_model_file`.
fn is_gguf(name: &str) -> bool {
    !name.starts_with('.') && name.to_ascii_lowercase().ends_with(".gguf")
}

fn partial_path(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}

fn is_present(dest: &Path) -> bool {
    dest.metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

/// Downloads a model file and answers with its id once it is in the folder, at once when it
/// already is. The `Err` is one of `invalid`, `busy`, `cancelled`, `gated` (the model needs a Hugging Face
/// account that accepted its license), `not-found`, `network` and `disk`.
#[tauri::command]
pub async fn local_model_download(
    app: AppHandle,
    downloads: State<'_, Downloads>,
    repo: String,
    file: String,
    token: Option<String>,
) -> Result<String, String> {
    let root = models_root().ok_or("disk")?;
    let (dest, id) = target(&root, &repo, &file)?;
    if is_present(&dest) {
        return Ok(id);
    }
    let stop = Arc::new(AtomicBool::new(false));
    {
        let mut running = downloads.0.lock().map_err(|_| "busy")?;
        if running.contains_key(&id) {
            return Err("busy".into());
        }
        running.insert(id.clone(), Arc::clone(&stop));
    }
    let result = fetch(&app, &id, &repo, &file, &dest, token.as_deref(), &stop).await;
    if let Ok(mut running) = downloads.0.lock() {
        running.remove(&id);
    }
    result.map(|()| id).map_err(str::to_owned)
}

/// Stops a download that is running. What came stays as a partial file, so downloading it again
/// carries on from there. Nothing happens when the file is not being downloaded.
#[tauri::command]
pub fn local_model_download_cancel(
    downloads: State<'_, Downloads>,
    repo: String,
    file: String,
) -> Result<(), String> {
    let root = models_root().ok_or("disk")?;
    let (_, id) = target(&root, &repo, &file)?;
    if let Some(stop) = downloads.0.lock().map_err(|_| "busy")?.get(&id) {
        stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

async fn fetch<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    repo: &str,
    file: &str,
    dest: &Path,
    token: Option<&str>,
    stop: &AtomicBool,
) -> Result<(), &'static str> {
    let folder = dest.parent().ok_or("disk")?;
    tokio::fs::create_dir_all(folder)
        .await
        .map_err(|_| "disk")?;
    let part = partial_path(dest);
    let have = tokio::fs::metadata(&part)
        .await
        .map_or(0, |meta| meta.len());

    let mut request = reqwest::Client::new().get(format!("{HOST}/{repo}/resolve/main/{file}"));
    if let Some(token) = token.map(str::trim).filter(|token| !token.is_empty()) {
        request = request.bearer_auth(token);
    }
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut response = request.send().await.map_err(|_| "network")?;
    match response.status().as_u16() {
        200 | 206 => {}
        401 | 403 => return Err("gated"),
        404 => return Err("not-found"),
        416 => {
            // What is on disk is not a start of this file: begin again next time.
            let _ = tokio::fs::remove_file(&part).await;
            return Err("network");
        }
        _ => return Err("network"),
    }
    let resumed = response.status().as_u16() == 206;
    let mut received = if resumed { have } else { 0 };
    let total = response.content_length().unwrap_or(0) + received;

    let mut out = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(resumed)
        .truncate(!resumed)
        .open(&part)
        .await
        .map_err(|_| "disk")?;
    let report = |received: u64| {
        let _ = app.emit(
            PROGRESS_EVENT,
            Progress {
                id: id.to_owned(),
                received,
                total,
            },
        );
    };
    let mut last = Instant::now();
    report(received);
    while let Some(chunk) = response.chunk().await.map_err(|_| "network")? {
        if stop.load(Ordering::Relaxed) {
            // What came stays, so the next try carries on from it.
            let _ = out.flush().await;
            return Err("cancelled");
        }
        out.write_all(&chunk).await.map_err(|_| "disk")?;
        received += chunk.len() as u64;
        if last.elapsed() >= REPORT_EVERY {
            report(received);
            last = Instant::now();
        }
    }
    out.flush().await.map_err(|_| "disk")?;
    drop(out);
    // Cut short: what came stays, so the next try carries on from it.
    if total > 0 && received != total {
        return Err("network");
    }
    tokio::fs::rename(&part, dest).await.map_err(|_| "disk")?;
    report(received);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puts_a_file_in_its_owner_and_repo_folder() {
        let root = Path::new("/models");
        let (path, id) = target(root, "unsloth/gemma-E4B-GGUF", "gemma-Q3_K_S.gguf").unwrap();
        assert_eq!(path, root.join("unsloth/gemma-E4B-GGUF/gemma-Q3_K_S.gguf"));
        assert_eq!(id, "unsloth/gemma-E4B-GGUF/gemma-Q3_K_S.gguf");
        // A file in a folder of the repository lands beside the others, not in a folder of its own.
        let (nested, _) = target(root, "a/b", "Q4/model.gguf").unwrap();
        assert_eq!(nested, root.join("a/b/model.gguf"));
    }

    #[test]
    fn takes_the_files_of_an_mlx_model_beside_each_other() {
        let root = Path::new("/models");
        let (path, id) = target(root, "mlx-community/Qwen-4bit", "config.json").unwrap();
        assert_eq!(path, root.join("mlx-community/Qwen-4bit/config.json"));
        assert_eq!(id, "mlx-community/Qwen-4bit/config.json");
        assert!(target(root, "mlx-community/Qwen-4bit", "model.safetensors").is_ok());
        assert_eq!(
            target(root, "mlx-community/Qwen-4bit", "modeling.py"),
            Err("invalid")
        );
    }

    #[test]
    fn refuses_what_could_leave_the_folder_or_is_not_a_model() {
        let root = Path::new("/models");
        for (repo, file) in [
            ("a", "m.gguf"),
            ("a/b/c", "m.gguf"),
            ("../b", "m.gguf"),
            ("a/..", "m.gguf"),
            ("a/b", "../m.gguf"),
            ("a/b", "/etc/m.gguf"),
            ("a/b", ".hidden.gguf"),
            ("a/b", "readme.md"),
            ("a/b", ""),
            ("a b/c", "m.gguf"),
        ] {
            assert_eq!(target(root, repo, file), Err("invalid"), "{repo} {file}");
        }
    }

    #[test]
    fn a_vision_projector_is_downloaded_beside_its_model() {
        let (path, _) = target(Path::new("/m"), "a/b", "mmproj-F16.gguf").unwrap();
        assert_eq!(path, Path::new("/m/a/b/mmproj-F16.gguf"));
    }

    #[test]
    fn a_partial_download_has_its_own_name() {
        assert_eq!(
            partial_path(Path::new("/m/a/b/x.gguf")),
            PathBuf::from("/m/a/b/x.gguf.part")
        );
    }

    #[test]
    fn a_file_with_content_counts_as_present_an_empty_one_does_not() {
        let dir = std::env::temp_dir().join(format!("open-pencil-dl-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let full = dir.join("full.gguf");
        let empty = dir.join("empty.gguf");
        std::fs::write(&full, b"gguf").unwrap();
        std::fs::write(&empty, b"").unwrap();
        assert!(is_present(&full));
        assert!(!is_present(&empty));
        assert!(!is_present(&dir.join("none.gguf")));
        let _ = std::fs::remove_dir_all(dir);
    }
}
