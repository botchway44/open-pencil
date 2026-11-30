//! MLX models: a folder of safetensors weights with their tokenizer and `config.json`, which
//! `mlx_lm.server` runs on Apple silicon. They sit in the shared models folder beside the GGUF
//! files, in `<publisher>/<model>/`, and are named by that folder.

use std::path::{Path, PathBuf};

/// The server for models that read images, `uv tool install mlx-vlm`.
pub const VISION_SERVER: &str = "mlx_vlm.server";

/// The server `uv tool install mlx-lm` and `pipx install mlx-lm` put on the computer.
pub const SERVER: &str = "mlx_lm.server";

/// Where the server is, on the search path or in the folder those tools install into, which a
/// program started from the desktop does not always have on its path.
pub fn find_server() -> Option<PathBuf> {
    find(SERVER)
}

/// Where the server for models that read images is, found the same way.
pub fn find_vision_server() -> Option<PathBuf> {
    find(VISION_SERVER)
}

fn find(program: &str) -> Option<PathBuf> {
    which::which(program).ok().or_else(|| {
        let local = std::env::home_dir()?
            .join(".local")
            .join("bin")
            .join(program);
        local.is_file().then_some(local)
    })
}

/// Whether the model reads images, which its config says by describing a vision tower. Only the
/// vision server can load one: the text server does not know such a model.
pub fn reads_images(folder: &Path) -> bool {
    std::fs::read_to_string(folder.join("config.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .is_some_and(|config| config.get("vision_config").is_some())
}

fn weights(folder: &Path) -> Vec<(String, u64)> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().ok()?;
            (meta.is_file() && !name.starts_with('.') && name.ends_with(".safetensors"))
                .then_some((name, meta.len()))
        })
        .collect()
}

/// The weights an index names, which a model split over several files lists.
fn indexed_weights(folder: &Path) -> Option<Vec<String>> {
    let text = std::fs::read_to_string(folder.join("model.safetensors.index.json")).ok()?;
    let index: serde_json::Value = serde_json::from_str(&text).ok()?;
    let mut files: Vec<String> = index
        .get("weight_map")?
        .as_object()?
        .values()
        .filter_map(|file| file.as_str().map(str::to_owned))
        .collect();
    files.sort();
    files.dedup();
    Some(files)
}

/// The size of the weights when the folder holds a whole MLX model, otherwise `None`: a download
/// that has not finished (a shard missing, no config yet) is not a model to start.
pub fn model_bytes(folder: &Path) -> Option<u64> {
    if !folder.join("config.json").is_file() {
        return None;
    }
    let have = weights(folder);
    if have.is_empty() {
        return None;
    }
    if let Some(needed) = indexed_weights(folder) {
        if !needed
            .iter()
            .all(|name| have.iter().any(|(got, _)| got == name))
        {
            return None;
        }
    }
    Some(have.iter().map(|(_, bytes)| bytes).sum())
}

/// A file of an MLX repository that is worth fetching: the weights, the tokenizer, and the small
/// JSON, text and template files beside them. Never code (`.py`), which `mlx_lm` would not run.
pub fn is_model_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if name.starts_with('.') || lower == "readme.md" {
        return false;
    }
    [
        ".safetensors",
        ".json",
        ".txt",
        ".model",
        ".jinja",
        ".tiktoken",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(files: &[(&str, &str)]) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "open-pencil-mlx-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        for (name, body) in files {
            std::fs::write(root.join(name), body).unwrap();
        }
        root
    }

    #[test]
    fn a_whole_model_has_its_config_and_weights() {
        let root = folder(&[("config.json", "{}"), ("model.safetensors", "12345")]);
        assert_eq!(model_bytes(&root), Some(5));
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn a_config_with_a_vision_tower_reads_images() {
        let vision = folder(&[(
            "config.json",
            r#"{"model_type":"qwen2_5_vl","vision_config":{}}"#,
        )]);
        assert!(reads_images(&vision));
        let text = folder(&[("config.json", r#"{"model_type":"qwen3"}"#)]);
        assert!(!reads_images(&text));
        assert!(!reads_images(Path::new("/open-pencil-no-such-folder")));
        let _ = std::fs::remove_dir_all(vision);
        let _ = std::fs::remove_dir_all(text);
    }

    #[test]
    fn a_folder_without_config_or_weights_is_no_model() {
        let no_config = folder(&[("model.safetensors", "1")]);
        assert_eq!(model_bytes(&no_config), None);
        let no_weights = folder(&[("config.json", "{}")]);
        assert_eq!(model_bytes(&no_weights), None);
        let _ = std::fs::remove_dir_all(no_config);
    }

    #[test]
    fn a_split_model_is_whole_only_when_every_part_is_there() {
        let index = r#"{"weight_map":{"a":"model-1.safetensors","b":"model-2.safetensors"}}"#;
        let partial = folder(&[
            ("config.json", "{}"),
            ("model.safetensors.index.json", index),
            ("model-1.safetensors", "111"),
        ]);
        assert_eq!(model_bytes(&partial), None);
        std::fs::write(partial.join("model-2.safetensors"), "22").unwrap();
        assert_eq!(model_bytes(&partial), Some(5));
        let _ = std::fs::remove_dir_all(partial);
    }

    #[test]
    fn fetches_model_files_and_never_code() {
        for ok in [
            "model.safetensors",
            "config.json",
            "tokenizer.model",
            "merges.txt",
            "chat_template.jinja",
        ] {
            assert!(is_model_file(ok), "{ok}");
        }
        for no in [
            "README.md",
            ".gitattributes",
            "modeling.py",
            "model.safetensors.part",
        ] {
            assert!(!is_model_file(no), "{no}");
        }
    }
}
