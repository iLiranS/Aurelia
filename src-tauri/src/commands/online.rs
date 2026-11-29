use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

use crate::commands::library::{
    canonical_root, next_available_import_path, sanitize_single_segment,
};
use crate::library::db::LibraryDb;
use crate::library::scanner::index_single_file;
use crate::online::cache::PreviewCache;
use crate::online::manager::OnlineSearchManager;
use crate::online::types::{
    CachedPreviewInfo, OnlineMidiResult, OnlineSearchResponse, OnlineSourceInfo,
    SavedOnlineMidiResult,
};

#[tauri::command]
pub fn online_list_sources(mgr: State<'_, Arc<OnlineSearchManager>>) -> Vec<OnlineSourceInfo> {
    mgr.list_sources()
}

#[tauri::command]
pub async fn online_search(
    mgr: State<'_, Arc<OnlineSearchManager>>,
    query: String,
    source_filter: Option<String>,
    per_source_limit: Option<usize>,
) -> Result<OnlineSearchResponse, String> {
    let limit = per_source_limit.unwrap_or(15).clamp(1, 50);
    mgr.search(&query, source_filter.as_deref(), limit).await
}

#[tauri::command]
pub fn online_cancel_search(mgr: State<'_, Arc<OnlineSearchManager>>) -> Result<(), String> {
    mgr.cancel_active_search();
    Ok(())
}

#[tauri::command]
pub async fn online_prepare_preview(
    mgr: State<'_, Arc<OnlineSearchManager>>,
    cache: State<'_, Arc<PreviewCache>>,
    item: OnlineMidiResult,
) -> Result<CachedPreviewInfo, String> {
    let key = PreviewCache::cache_key(&item.source_id, &item.id);

    if let Some(info) = cache.get_cached(&key) {
        cache.set_active_preview(Some(key));
        return Ok(info);
    }

    let url = mgr
        .resolve_download_url(&item)
        .await
        .map_err(|e| e.to_string())?;

    let info = cache.download_and_cache(&key, &url, mgr.client()).await?;
    cache.set_active_preview(Some(key));
    Ok(info)
}

#[tauri::command]
pub async fn online_save_to_library(
    app: AppHandle,
    db: State<'_, Arc<LibraryDb>>,
    mgr: State<'_, Arc<OnlineSearchManager>>,
    cache: State<'_, Arc<PreviewCache>>,
    item: OnlineMidiResult,
    target_folder_relative: String,
) -> Result<SavedOnlineMidiResult, String> {
    let canon_root = canonical_root(&db)?;

    let clean_target = target_folder_relative
        .replace('\\', "/")
        .trim_matches('/')
        .to_string();

    let target_dir = if clean_target.is_empty() {
        canon_root.clone()
    } else {
        let mut candidate = canon_root.clone();
        for seg in clean_target.split('/').filter(|s| !s.is_empty()) {
            if seg == "." || seg == ".." {
                return Err("Refused to save outside configured MIDI library folder".to_string());
            }
            let safe_seg = sanitize_single_segment(seg)?;
            candidate.push(safe_seg);
        }
        if !candidate.exists() {
            std::fs::create_dir_all(&candidate)
                .map_err(|e| format!("Failed to create target folder: {e}"))?;
        }
        candidate
    };

    let canon_target_dir = std::fs::canonicalize(&target_dir)
        .map_err(|e| format!("Target folder invalid: {e}"))?;
    if !canon_target_dir.starts_with(&canon_root) {
        return Err("Refused to save file outside configured MIDI library folder".to_string());
    }

    let key = PreviewCache::cache_key(&item.source_id, &item.id);
    let cached = if let Some(existing) = cache.get_cached(&key) {
        existing
    } else {
        let url = mgr
            .resolve_download_url(&item)
            .await
            .map_err(|e| e.to_string())?;
        cache.download_and_cache(&key, &url, mgr.client()).await?
    };

    let raw_title = item.title.trim();
    let stripped = raw_title
        .strip_suffix(".midi")
        .or_else(|| raw_title.strip_suffix(".MIDI"))
        .or_else(|| raw_title.strip_suffix(".mid"))
        .or_else(|| raw_title.strip_suffix(".MID"))
        .unwrap_or(raw_title);
    let safe_stem =
        sanitize_single_segment(stripped).unwrap_or_else(|_| "Online MIDI".to_string());

    let dest_path: PathBuf = next_available_import_path(&canon_target_dir, &safe_stem, "mid");
    std::fs::copy(&cached.file_path, &dest_path)
        .map_err(|e| format!("Failed to save MIDI file to library: {e}"))?;

    index_single_file(&canon_root, &dest_path, &db)?;

    let bytes = std::fs::read(&dest_path)
        .map_err(|e| format!("Failed to verify saved MIDI file: {e}"))?;
    let content_hash = blake3::hash(&bytes).to_hex().to_string();

    let canon_dest = std::fs::canonicalize(&dest_path).unwrap_or_else(|_| dest_path.clone());
    let relative_path = canon_dest
        .strip_prefix(&canon_root)
        .unwrap_or(&canon_dest)
        .to_string_lossy()
        .replace('\\', "/");
    let filename = dest_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| format!("{safe_stem}.mid"));

    let _ = app.emit("library:updated", ());

    Ok(SavedOnlineMidiResult {
        file_path: canon_dest.to_string_lossy().to_string(),
        relative_path,
        filename,
        content_hash,
    })
}

#[tauri::command]
pub fn online_clear_preview_cache(cache: State<'_, Arc<PreviewCache>>) -> Result<u64, String> {
    cache.clear_cache()
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://")) {
        return Err("Refused to open non-HTTP(S) URL".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid URL".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", trimmed])
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(trimmed)
            .spawn()
            .map_err(|e| format!("Failed to open browser: {e}"))?;
    }

    Ok(())
}
