use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::UNIX_EPOCH;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::library::db::LibraryDb;
use crate::midi::SongSettings;

const ALLOWED_IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundImageInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_ms: i64,
}

fn backgrounds_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let app_data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {}", e))?;
    let dir = app_data_dir.join("backgrounds");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create backgrounds directory: {}", e))?;
    Ok(dir)
}

fn validated_image_ext(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if ALLOWED_IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        Some(ext)
    } else {
        None
    }
}

fn validate_safe_filename(filename: &str) -> Result<(), String> {
    if filename.is_empty()
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.chars().any(|c| c.is_control())
    {
        return Err("Invalid background filename".to_string());
    }
    let mut comps = Path::new(filename).components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err("Invalid background filename".to_string()),
    }
}

fn sanitize_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => ' ',
            _ => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.');
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "background".to_string()
    } else {
        trimmed.to_string()
    }
}

fn next_available_image_path(dir: &Path, stem: &str, ext: &str) -> (String, PathBuf) {
    let first_name = format!("{}.{}", stem, ext);
    let first_path = dir.join(&first_name);
    if !first_path.exists() {
        return (first_name, first_path);
    }

    let mut counter = 2u32;
    loop {
        let candidate_name = format!("{}-{}.{}", stem, counter, ext);
        let candidate_path = dir.join(&candidate_name);
        if !candidate_path.exists() {
            return (candidate_name, candidate_path);
        }
        counter += 1;
    }
}

fn build_image_info(filename: String, path: &Path) -> Result<BackgroundImageInfo, String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Failed to read background metadata: {}", e))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    Ok(BackgroundImageInfo {
        filename,
        path: path.to_string_lossy().to_string(),
        size_bytes: meta.len(),
        modified_ms,
    })
}

#[tauri::command]
pub fn list_backgrounds(app: AppHandle) -> Result<Vec<BackgroundImageInfo>, String> {
    let dir = backgrounds_dir(&app)?;
    let entries = std::fs::read_dir(&dir)
        .map_err(|e| format!("Failed to read backgrounds directory: {}", e))?;

    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || validated_image_ext(&path).is_none() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Ok(info) = build_image_info(name.to_string(), &path) {
            out.push(info);
        }
    }

    out.sort_by(|a, b| {
        b.modified_ms
            .cmp(&a.modified_ms)
            .then_with(|| a.filename.cmp(&b.filename))
    });
    Ok(out)
}

#[tauri::command]
pub fn import_background_image(
    app: AppHandle,
    source_path: String,
) -> Result<BackgroundImageInfo, String> {
    let src = std::fs::canonicalize(&source_path)
        .map_err(|e| format!("Source image not found: {}", e))?;
    if !src.is_file() {
        return Err("Source path is not a file".to_string());
    }
    let ext = validated_image_ext(&src).ok_or_else(|| {
        "Unsupported image format. Please choose a PNG, JPG, JPEG, or WEBP file.".to_string()
    })?;

    let dir = backgrounds_dir(&app)?;
    let raw_stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("background");
    let safe_stem = sanitize_stem(raw_stem);
    let (filename, dest_path) = next_available_image_path(&dir, &safe_stem, &ext);

    std::fs::copy(&src, &dest_path)
        .map_err(|e| format!("Failed to copy background image: {}", e))?;

    build_image_info(filename, &dest_path)
}

#[tauri::command]
pub fn delete_background_image(app: AppHandle, filename: String) -> Result<(), String> {
    validate_safe_filename(&filename)?;
    let dir = backgrounds_dir(&app)?;
    let target = dir.join(&filename);
    if !target.exists() {
        return Ok(());
    }

    let canon_dir = std::fs::canonicalize(&dir)
        .map_err(|e| format!("Failed to resolve backgrounds directory: {}", e))?;
    let canon_target = std::fs::canonicalize(&target)
        .map_err(|e| format!("Failed to resolve background image: {}", e))?;
    if !canon_target.starts_with(&canon_dir) || !canon_target.is_file() {
        return Err("Refused to delete path outside backgrounds directory".to_string());
    }

    std::fs::remove_file(&canon_target)
        .map_err(|e| format!("Failed to delete background image: {}", e))
}

#[tauri::command]
pub fn open_backgrounds_folder(app: AppHandle) -> Result<(), String> {
    let dir = backgrounds_dir(&app)?;

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open Finder: {}", e))?;
    }

    #[cfg(target_os = "windows")]
    {
        let display_path = dir.to_string_lossy();
        let clean_path = display_path.strip_prefix(r"\\?\").unwrap_or(&display_path);
        std::process::Command::new("explorer")
            .arg(clean_path)
            .spawn()
            .map_err(|e| format!("Failed to open Explorer: {}", e))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed to open file manager: {}", e))?;
    }

    Ok(())
}

#[tauri::command]
pub fn set_song_background(
    db: State<'_, Arc<LibraryDb>>,
    content_hash: String,
    background_json: Option<String>,
) -> Result<(), String> {
    db.update_song_background(&content_hash, background_json.as_deref())
}

#[tauri::command]
pub fn get_song_settings(
    db: State<'_, Arc<LibraryDb>>,
    content_hash: String,
) -> Result<SongSettings, String> {
    db.get_song_settings(&content_hash)
}
