use std::collections::HashSet;
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ExtendedColorType, ImageReader, Limits, Rgb, RgbImage};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::library::db::LibraryDb;
use crate::midi::SongSettings;

const ALLOWED_IMAGE_EXTENSIONS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
const THUMB_MAX_WIDTH: u32 = 320;
const THUMB_MAX_HEIGHT: u32 = 200;
const THUMB_JPEG_QUALITY: u8 = 80;
const THUMB_BG_R: u16 = 8;
const THUMB_BG_G: u16 = 10;
const THUMB_BG_B: u16 = 16;

static IN_FLIGHT_THUMBS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static FAILED_THUMBS: OnceLock<Mutex<HashSet<(String, i64)>>> = OnceLock::new();

fn in_flight_thumbs() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_THUMBS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn failed_thumbs() -> &'static Mutex<HashSet<(String, i64)>> {
    FAILED_THUMBS.get_or_init(|| Mutex::new(HashSet::new()))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundImageInfo {
    pub filename: String,
    pub path: String,
    pub thumb_path: Option<String>,
    pub thumb_failed: bool,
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

fn thumbs_dir(bg_dir: &Path) -> PathBuf {
    bg_dir.join(".thumbs")
}

fn ensure_thumbs_dir(bg_dir: &Path) -> Result<PathBuf, String> {
    let dir = thumbs_dir(bg_dir);
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create thumbnails directory: {}", e))?;
    Ok(dir)
}

fn thumb_filename_for(filename: &str) -> String {
    format!("{}.jpg", filename)
}

fn temp_thumb_path_for(dest: &Path) -> PathBuf {
    let mut os = dest.as_os_str().to_os_string();
    os.push(".tmp");
    PathBuf::from(os)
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

fn metadata_modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn generate_thumbnail(src: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create thumbnail parent directory: {}", e))?;
    }

    let mut reader = ImageReader::open(src)
        .map_err(|e| format!("Failed to open source image: {}", e))?
        .with_guessed_format()
        .map_err(|e| format!("Failed to detect image format: {}", e))?;

    let mut limits = Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(256 * 1024 * 1024);
    reader.limits(limits);

    let decoded = reader
        .decode()
        .map_err(|e| format!("Failed to decode source image: {}", e))?;

    let resized = decoded.resize(THUMB_MAX_WIDTH, THUMB_MAX_HEIGHT, FilterType::Triangle);
    let rgba = resized.to_rgba8();
    let (w, h) = rgba.dimensions();
    let mut rgb = RgbImage::new(w, h);

    for (x, y, px) in rgba.enumerate_pixels() {
        let [r, g, b, a] = px.0;
        if a == 255 {
            rgb.put_pixel(x, y, Rgb([r, g, b]));
        } else if a == 0 {
            rgb.put_pixel(
                x,
                y,
                Rgb([THUMB_BG_R as u8, THUMB_BG_G as u8, THUMB_BG_B as u8]),
            );
        } else {
            let alpha = a as u16;
            let inv = 255 - alpha;
            let out_r = ((r as u16 * alpha + THUMB_BG_R * inv + 127) / 255) as u8;
            let out_g = ((g as u16 * alpha + THUMB_BG_G * inv + 127) / 255) as u8;
            let out_b = ((b as u16 * alpha + THUMB_BG_B * inv + 127) / 255) as u8;
            rgb.put_pixel(x, y, Rgb([out_r, out_g, out_b]));
        }
    }

    let tmp_path = temp_thumb_path_for(dest);
    let write_res = (|| -> Result<(), String> {
        let file = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temp thumbnail: {}", e))?;
        let mut writer = BufWriter::new(file);
        let mut encoder = JpegEncoder::new_with_quality(&mut writer, THUMB_JPEG_QUALITY);
        encoder
            .encode(rgb.as_raw(), w, h, ExtendedColorType::Rgb8)
            .map_err(|e| format!("Failed to encode JPEG thumbnail: {}", e))?;
        writer
            .flush()
            .map_err(|e| format!("Failed to flush JPEG thumbnail: {}", e))?;
        drop(writer);
        std::fs::rename(&tmp_path, dest)
            .map_err(|e| format!("Failed to finalize thumbnail: {}", e))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = std::fs::remove_file(&tmp_path);
    }

    write_res
}

fn prune_orphaned_thumbs(thumbs: &Path, expected_thumbs: &HashSet<String>) {
    let Ok(entries) = std::fs::read_dir(thumbs) else {
        return;
    };
    let in_flight_snapshot: HashSet<String> = {
        in_flight_thumbs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };

        if let Some(thumb_name) = name.strip_suffix(".tmp") {
            let source_name = thumb_name.strip_suffix(".jpg").unwrap_or(thumb_name);
            if !expected_thumbs.contains(thumb_name) || !in_flight_snapshot.contains(source_name) {
                let _ = std::fs::remove_file(&path);
            }
            continue;
        }

        if !expected_thumbs.contains(name) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn build_image_info(
    filename: String,
    path: &Path,
    thumb_path: Option<String>,
    thumb_failed: bool,
) -> Result<BackgroundImageInfo, String> {
    let meta = std::fs::metadata(path)
        .map_err(|e| format!("Failed to read background metadata: {}", e))?;
    let modified_ms = metadata_modified_ms(&meta);
    Ok(BackgroundImageInfo {
        filename,
        path: path.to_string_lossy().to_string(),
        thumb_path,
        thumb_failed,
        size_bytes: meta.len(),
        modified_ms,
    })
}

#[tauri::command]
pub fn list_backgrounds(app: AppHandle) -> Result<Vec<BackgroundImageInfo>, String> {
    let dir = backgrounds_dir(&app)?;
    let thumbs = ensure_thumbs_dir(&dir)?;
    let entries = std::fs::read_dir(&dir)
        .map_err(|e| format!("Failed to read backgrounds directory: {}", e))?;

    struct Candidate {
        filename: String,
        src_path: PathBuf,
        size_bytes: u64,
        modified_ms: i64,
    }

    let mut candidates = Vec::new();
    let mut expected_thumbs = HashSet::new();

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || validated_image_ext(&path).is_none() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let filename = name.to_string();
        expected_thumbs.insert(thumb_filename_for(&filename));
        candidates.push(Candidate {
            filename,
            src_path: path,
            size_bytes: meta.len(),
            modified_ms: metadata_modified_ms(&meta),
        });
    }

    prune_orphaned_thumbs(&thumbs, &expected_thumbs);

    let failed_snapshot: HashSet<(String, i64)> = {
        failed_thumbs()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    };

    let mut out = Vec::with_capacity(candidates.len());
    let mut missing: Vec<(String, PathBuf, PathBuf, i64)> = Vec::new();

    for item in candidates {
        let thumb_dest = thumbs.join(thumb_filename_for(&item.filename));
        let thumb_ready = std::fs::metadata(&thumb_dest)
            .ok()
            .filter(|m| m.is_file() && m.len() > 0)
            .map(|m| metadata_modified_ms(&m) >= item.modified_ms)
            .unwrap_or(false);

        let (thumb_path, thumb_failed) = if thumb_ready {
            (Some(thumb_dest.to_string_lossy().to_string()), false)
        } else if failed_snapshot.contains(&(item.filename.clone(), item.modified_ms)) {
            (None, true)
        } else {
            missing.push((
                item.filename.clone(),
                item.src_path.clone(),
                thumb_dest,
                item.modified_ms,
            ));
            (None, false)
        };

        out.push(BackgroundImageInfo {
            filename: item.filename,
            path: item.src_path.to_string_lossy().to_string(),
            thumb_path,
            thumb_failed,
            size_bytes: item.size_bytes,
            modified_ms: item.modified_ms,
        });
    }

    if !missing.is_empty() {
        let to_process: Vec<(String, PathBuf, PathBuf, i64)> = {
            let mut in_flight = in_flight_thumbs()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            missing
                .into_iter()
                .filter(|(name, _, _, _)| in_flight.insert(name.clone()))
                .collect()
        };

        if !to_process.is_empty() {
            let app_handle = app.clone();
            std::thread::spawn(move || {
                let mut completed_in_batch = 0usize;

                for (filename, src_path, thumb_dest, modified_ms) in to_process {
                    let result = generate_thumbnail(&src_path, &thumb_dest);
                    match result {
                        Ok(()) => {
                            let mut failed = failed_thumbs()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            failed.retain(|(name, _)| name != &filename);
                        }
                        Err(_) => {
                            let mut failed = failed_thumbs()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            failed.insert((filename.clone(), modified_ms));
                        }
                    }

                    {
                        let mut in_flight = in_flight_thumbs()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        in_flight.remove(&filename);
                    }

                    completed_in_batch += 1;
                    if completed_in_batch >= 4 {
                        completed_in_batch = 0;
                        let _ = app_handle.emit("backgrounds:thumbs-ready", ());
                    }
                }

                if completed_in_batch > 0 {
                    let _ = app_handle.emit("backgrounds:thumbs-ready", ());
                }
            });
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
    let thumbs = ensure_thumbs_dir(&dir)?;
    let raw_stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("background");
    let safe_stem = sanitize_stem(raw_stem);
    let (filename, dest_path) = next_available_image_path(&dir, &safe_stem, &ext);

    std::fs::copy(&src, &dest_path)
        .map_err(|e| format!("Failed to copy background image: {}", e))?;

    let thumb_dest = thumbs.join(thumb_filename_for(&filename));
    let (thumb_path, thumb_failed) = match generate_thumbnail(&dest_path, &thumb_dest) {
        Ok(()) => (Some(thumb_dest.to_string_lossy().to_string()), false),
        Err(_) => (None, true),
    };

    let info = build_image_info(filename.clone(), &dest_path, thumb_path, thumb_failed)?;
    if info.thumb_failed {
        let mut failed = failed_thumbs()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        failed.insert((filename, info.modified_ms));
    }

    Ok(info)
}

#[tauri::command]
pub fn delete_background_image(app: AppHandle, filename: String) -> Result<(), String> {
    validate_safe_filename(&filename)?;
    let dir = backgrounds_dir(&app)?;
    let target = dir.join(&filename);
    if target.exists() {
        let canon_dir = std::fs::canonicalize(&dir)
            .map_err(|e| format!("Failed to resolve backgrounds directory: {}", e))?;
        let canon_target = std::fs::canonicalize(&target)
            .map_err(|e| format!("Failed to resolve background image: {}", e))?;
        if !canon_target.starts_with(&canon_dir) || !canon_target.is_file() {
            return Err("Refused to delete path outside backgrounds directory".to_string());
        }

        std::fs::remove_file(&canon_target)
            .map_err(|e| format!("Failed to delete background image: {}", e))?;
    }

    let thumb_dest = thumbs_dir(&dir).join(thumb_filename_for(&filename));
    if thumb_dest.is_file() {
        let _ = std::fs::remove_file(&thumb_dest);
    }
    let thumb_tmp = temp_thumb_path_for(&thumb_dest);
    if thumb_tmp.is_file() {
        let _ = std::fs::remove_file(&thumb_tmp);
    }

    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba, RgbaImage};
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "aurelia_bg_test_{}_{}_{}",
            label,
            std::process::id(),
            nanos
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn thumb_filename_avoids_same_stem_collision() {
        let png_thumb = thumb_filename_for("sunset.png");
        let jpg_thumb = thumb_filename_for("sunset.jpg");
        assert_eq!(png_thumb, "sunset.png.jpg");
        assert_eq!(jpg_thumb, "sunset.jpg.jpg");
        assert_ne!(png_thumb, jpg_thumb);
    }

    #[test]
    fn generate_thumbnail_resizes_flattens_rgba_and_writes_atomically() {
        let dir = unique_temp_dir("rgba_flatten");
        let src = dir.join("transparent.png");
        let dest = dir.join(".thumbs").join("transparent.png.jpg");

        // 640x400 fully transparent PNG -> should resize to 320x200 and flatten onto #080a10
        let img = RgbaImage::from_pixel(640, 400, Rgba([255, 255, 255, 0]));
        img.save_with_format(&src, ImageFormat::Png).unwrap();

        generate_thumbnail(&src, &dest).unwrap();

        assert!(dest.is_file());
        assert!(!temp_thumb_path_for(&dest).exists());

        let decoded = ImageReader::open(&dest)
            .unwrap()
            .with_guessed_format()
            .unwrap()
            .decode()
            .unwrap();
        assert_eq!(decoded.width(), 320);
        assert_eq!(decoded.height(), 200);

        let rgb = decoded.to_rgb8();
        let center = rgb.get_pixel(160, 100);
        // JPEG compression may shift channels by +/- 2 from (8, 10, 16)
        assert!(center[0].abs_diff(8) <= 3, "expected ~8, got {}", center[0]);
        assert!(center[1].abs_diff(10) <= 3, "expected ~10, got {}", center[1]);
        assert!(center[2].abs_diff(16) <= 3, "expected ~16, got {}", center[2]);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn generate_thumbnail_rejects_corrupt_file_and_cleans_tmp() {
        let dir = unique_temp_dir("corrupt");
        let src = dir.join("corrupt.png");
        let dest = dir.join(".thumbs").join("corrupt.png.jpg");
        std::fs::write(&src, b"not a real png file").unwrap();

        let res = generate_thumbnail(&src, &dest);
        assert!(res.is_err());
        assert!(!dest.exists());
        assert!(!temp_thumb_path_for(&dest).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
