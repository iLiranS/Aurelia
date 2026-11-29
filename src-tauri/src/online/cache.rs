use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};

use crate::online::types::CachedPreviewInfo;

pub const PREVIEW_CACHE_MAX_BYTES: u64 = 5 * 1024 * 1024; // 5 MB
pub const MAX_MIDI_DOWNLOAD_BYTES: usize = 512 * 1024; // 512 KB

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestEntry {
    cache_key: String,
    file_size_bytes: u64,
    last_accessed_ms: u64,
    duration_sec: f64,
    initial_bpm: f64,
    track_count: usize,
    note_count: usize,
    peak_start_sec: f64,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheManifest {
    entries: HashMap<String, ManifestEntry>,
}

struct CacheState {
    entries: HashMap<String, ManifestEntry>,
    active_preview_key: Option<String>,
}

pub struct PreviewCache {
    cache_dir: PathBuf,
    state: Mutex<CacheState>,
    tmp_seq: AtomicU64,
}

impl PreviewCache {
    pub fn new(cache_dir: PathBuf) -> Result<Self, String> {
        std::fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Failed to create preview cache directory: {e}"))?;

        cleanup_tmp_files(&cache_dir);

        let manifest_path = cache_dir.join("manifest.json");
        let mut entries = std::fs::read_to_string(&manifest_path)
            .ok()
            .and_then(|raw| serde_json::from_str::<CacheManifest>(&raw).ok())
            .map(|m| m.entries)
            .unwrap_or_default();

        // Reconcile manifest against actual .mid files on disk.
        entries.retain(|key, entry| {
            let path = cache_dir.join(format!("{key}.mid"));
            if let Ok(meta) = std::fs::metadata(&path) {
                if meta.is_file() {
                    entry.file_size_bytes = meta.len();
                    return true;
                }
            }
            false
        });

        // Remove any untracked .mid files so disk usage cannot drift beyond budget.
        if let Ok(read_dir) = std::fs::read_dir(&cache_dir) {
            for item in read_dir.flatten() {
                let path = item.path();
                if path.extension().and_then(|e| e.to_str()) == Some("mid") {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        if !entries.contains_key(stem) {
                            let _ = std::fs::remove_file(&path);
                        }
                    }
                }
            }
        }

        let cache = Self {
            cache_dir,
            state: Mutex::new(CacheState {
                entries,
                active_preview_key: None,
            }),
            tmp_seq: AtomicU64::new(0),
        };

        // Enforce budget on startup in case of manual/stale edits.
        {
            let mut guard = cache.state.lock().unwrap_or_else(|e| e.into_inner());
            evict_until_fits(&cache.cache_dir, &mut guard, 0, None);
            let _ = persist_manifest(&cache.cache_dir, &guard.entries);
        }

        Ok(cache)
    }

    pub fn cache_key(source_id: &str, item_id: &str) -> String {
        blake3::hash(format!("{source_id}:{item_id}").as_bytes())
            .to_hex()
            .to_string()
    }

    pub fn get_cached(&self, key: &str) -> Option<CachedPreviewInfo> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let file_path = self.cache_dir.join(format!("{key}.mid"));
        if !file_path.is_file() {
            if guard.entries.remove(key).is_some() {
                let _ = persist_manifest(&self.cache_dir, &guard.entries);
            }
            return None;
        }

        let next_ts = next_access_stamp(&guard.entries);
        let entry = guard.entries.get_mut(key)?;
        entry.last_accessed_ms = next_ts;
        let info = entry_to_info(entry, &file_path);
        let _ = persist_manifest(&self.cache_dir, &guard.entries);
        Some(info)
    }

    pub fn set_active_preview(&self, key: Option<String>) {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.active_preview_key = key;
    }

    pub fn current_size_bytes(&self) -> u64 {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.entries.values().map(|e| e.file_size_bytes).sum()
    }

    pub fn clear_cache(&self) -> Result<u64, String> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let active = guard.active_preview_key.clone();
        let mut freed: u64 = 0;

        let keys_to_remove: Vec<String> = guard
            .entries
            .keys()
            .filter(|k| Some(*k) != active.as_ref())
            .cloned()
            .collect();

        for key in keys_to_remove {
            if let Some(entry) = guard.entries.remove(&key) {
                let path = self.cache_dir.join(format!("{key}.mid"));
                if std::fs::remove_file(&path).is_ok() {
                    freed += entry.file_size_bytes;
                }
            }
        }

        persist_manifest(&self.cache_dir, &guard.entries)?;
        Ok(freed)
    }

    pub async fn download_and_cache(
        &self,
        key: &str,
        url: &str,
        client: &reqwest::Client,
    ) -> Result<CachedPreviewInfo, String> {
        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Failed to download MIDI: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Download failed (HTTP {})", resp.status()));
        }

        if let Some(len) = resp.content_length() {
            if len > MAX_MIDI_DOWNLOAD_BYTES as u64 {
                return Err("MIDI file exceeds 512 KB limit".to_string());
            }
        }

        let seq = self.tmp_seq.fetch_add(1, Ordering::Relaxed);
        let tmp_path = self.cache_dir.join(format!("{key}.{seq}.mid.tmp"));

        let mut file = File::create(&tmp_path)
            .map_err(|e| format!("Failed to create temporary cache file: {e}"))?;

        let mut stream = resp.bytes_stream();
        let mut total_downloaded: usize = 0;

        while let Some(chunk_res) = stream.next().await {
            let chunk = match chunk_res {
                Ok(c) => c,
                Err(e) => {
                    drop(file);
                    let _ = std::fs::remove_file(&tmp_path);
                    return Err(format!("Download stream interrupted: {e}"));
                }
            };

            total_downloaded = total_downloaded.saturating_add(chunk.len());
            if total_downloaded > MAX_MIDI_DOWNLOAD_BYTES {
                drop(file);
                let _ = std::fs::remove_file(&tmp_path);
                return Err("MIDI file exceeds 512 KB limit".to_string());
            }

            if let Err(e) = file.write_all(&chunk) {
                drop(file);
                let _ = std::fs::remove_file(&tmp_path);
                return Err(format!("Failed to write preview file: {e}"));
            }
        }

        if let Err(e) = file.flush() {
            drop(file);
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!("Failed to flush preview file: {e}"));
        }
        drop(file);

        self.commit_validated_tmp(key, &tmp_path)
    }

    pub(crate) fn commit_validated_tmp(
        &self,
        key: &str,
        tmp_path: &Path,
    ) -> Result<CachedPreviewInfo, String> {
        let validated = match validate_midi_file(tmp_path) {
            Ok(v) => v,
            Err(err) => {
                let _ = std::fs::remove_file(tmp_path);
                return Err(err);
            }
        };

        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        evict_until_fits(
            &self.cache_dir,
            &mut guard,
            validated.file_size_bytes,
            Some(key),
        );

        let final_path = self.cache_dir.join(format!("{key}.mid"));
        if let Err(e) = std::fs::rename(tmp_path, &final_path) {
            let _ = std::fs::remove_file(tmp_path);
            return Err(format!("Failed to finalize cached preview: {e}"));
        }

        let stamp = next_access_stamp(&guard.entries);
        let entry = ManifestEntry {
            cache_key: key.to_string(),
            file_size_bytes: validated.file_size_bytes,
            last_accessed_ms: stamp,
            duration_sec: validated.duration_sec,
            initial_bpm: validated.initial_bpm,
            track_count: validated.track_count,
            note_count: validated.note_count,
            peak_start_sec: validated.peak_start_sec,
        };

        let info = entry_to_info(&entry, &final_path);
        guard.entries.insert(key.to_string(), entry);
        persist_manifest(&self.cache_dir, &guard.entries)?;

        Ok(info)
    }
}

struct ValidatedMidi {
    file_size_bytes: u64,
    duration_sec: f64,
    initial_bpm: f64,
    track_count: usize,
    note_count: usize,
    peak_start_sec: f64,
}

fn validate_midi_file(path: &Path) -> Result<ValidatedMidi, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Invalid cached file: {e}"))?;
    let file_size_bytes = meta.len();
    if file_size_bytes == 0 {
        return Err("Downloaded MIDI file is empty".to_string());
    }
    if file_size_bytes > MAX_MIDI_DOWNLOAD_BYTES as u64 {
        return Err("MIDI file exceeds 512 KB limit".to_string());
    }

    let parsed = crate::midi::parser::parse_midi_file(path)
        .map_err(|_| "Invalid MIDI file".to_string())?;
    if parsed.notes.is_empty() || parsed.duration_sec <= 0.0 {
        return Err("MIDI file contains no playable notes".to_string());
    }

    let previews = crate::midi::preview::compute_song_previews(&parsed);
    Ok(ValidatedMidi {
        file_size_bytes,
        duration_sec: parsed.duration_sec,
        initial_bpm: parsed.initial_bpm,
        track_count: parsed.tracks.len(),
        note_count: parsed.notes.len(),
        peak_start_sec: previews.peak_start_sec,
    })
}

fn evict_until_fits(
    cache_dir: &Path,
    state: &mut CacheState,
    incoming_bytes: u64,
    incoming_key: Option<&str>,
) {
    let mut total_bytes: u64 = state
        .entries
        .iter()
        .filter(|(k, _)| Some(k.as_str()) != incoming_key)
        .map(|(_, e)| e.file_size_bytes)
        .sum();

    while total_bytes.saturating_add(incoming_bytes) > PREVIEW_CACHE_MAX_BYTES {
        let victim_key = state
            .entries
            .iter()
            .filter(|(k, _)| {
                Some(k.as_str()) != incoming_key
                    && state.active_preview_key.as_deref() != Some(k.as_str())
            })
            .min_by_key(|(k, e)| (e.last_accessed_ms, k.as_str()))
            .map(|(k, _)| k.clone());

        let Some(victim) = victim_key else {
            break;
        };

        if let Some(removed) = state.entries.remove(&victim) {
            total_bytes = total_bytes.saturating_sub(removed.file_size_bytes);
            let _ = std::fs::remove_file(cache_dir.join(format!("{victim}.mid")));
        }
    }
}

fn entry_to_info(entry: &ManifestEntry, file_path: &Path) -> CachedPreviewInfo {
    CachedPreviewInfo {
        cache_key: entry.cache_key.clone(),
        file_path: file_path.to_string_lossy().to_string(),
        file_size_bytes: entry.file_size_bytes,
        duration_sec: entry.duration_sec,
        initial_bpm: entry.initial_bpm,
        track_count: entry.track_count,
        note_count: entry.note_count,
        peak_start_sec: entry.peak_start_sec,
    }
}

fn next_access_stamp(entries: &HashMap<String, ManifestEntry>) -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let max_existing = entries
        .values()
        .map(|e| e.last_accessed_ms)
        .max()
        .unwrap_or(0);
    now.max(max_existing.saturating_add(1))
}

fn cleanup_tmp_files(cache_dir: &Path) {
    if let Ok(read_dir) = std::fs::read_dir(cache_dir) {
        for item in read_dir.flatten() {
            let path = item.path();
            if path.extension().and_then(|e| e.to_str()) == Some("tmp") {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

fn persist_manifest(cache_dir: &Path, entries: &HashMap<String, ManifestEntry>) -> Result<(), String> {
    let manifest = CacheManifest {
        entries: entries.clone(),
    };
    let json = serde_json::to_string(&manifest)
        .map_err(|e| format!("Failed to serialize cache manifest: {e}"))?;
    let tmp_path = cache_dir.join("manifest.json.tmp");
    let final_path = cache_dir.join("manifest.json");
    std::fs::write(&tmp_path, json)
        .map_err(|e| format!("Failed to write cache manifest: {e}"))?;
    std::fs::rename(&tmp_path, &final_path)
        .map_err(|e| format!("Failed to commit cache manifest: {e}"))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_cache_dir(suffix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "aurelia_preview_cache_{}_{}_{}",
            suffix,
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    /// Generates a valid SMF Format 0 MIDI file padded with a dummy meta text event so its
    /// byte size approximates `target_bytes` while remaining strictly parseable by `midly`.
    fn write_padded_valid_midi(path: &Path, target_bytes: usize) {
        let mut track_events: Vec<u8> = Vec::new();
        // Tempo: 500000 us/beat (120 BPM)
        track_events.extend_from_slice(&[0x00, 0xFF, 0x51, 0x03, 0x07, 0xA1, 0x20]);
        // Note On C4 vel 80 at delta 0
        track_events.extend_from_slice(&[0x00, 0x90, 60, 80]);
        // Note Off C4 at delta 480 (1 beat = 0.5s)
        track_events.extend_from_slice(&[0x83, 0x60, 0x80, 60, 0]);

        // Optional large meta text padding event to hit desired byte size (<= 1 MB)
        let header_and_base = 14 + 8 + track_events.len() + 4;
        if target_bytes > header_and_base + 10 {
            let pad_len = target_bytes - header_and_base - 6;
            track_events.extend_from_slice(&[0x00, 0xFF, 0x01]);
            // Variable-length quantity for pad_len
            let mut vlq = Vec::new();
            let mut val = pad_len;
            vlq.push((val & 0x7F) as u8);
            val >>= 7;
            while val > 0 {
                vlq.push(((val & 0x7F) as u8) | 0x80);
                val >>= 7;
            }
            vlq.reverse();
            track_events.extend_from_slice(&vlq);
            track_events.resize(track_events.len() + pad_len, b'A');
        }

        // End of track
        track_events.extend_from_slice(&[0x00, 0xFF, 0x2F, 0x00]);

        let mut bytes = Vec::with_capacity(14 + 8 + track_events.len());
        bytes.extend_from_slice(b"MThd");
        bytes.extend_from_slice(&6u32.to_be_bytes());
        bytes.extend_from_slice(&0u16.to_be_bytes()); // format 0
        bytes.extend_from_slice(&1u16.to_be_bytes()); // 1 track
        bytes.extend_from_slice(&480u16.to_be_bytes()); // tpqn
        bytes.extend_from_slice(b"MTrk");
        bytes.extend_from_slice(&(track_events.len() as u32).to_be_bytes());
        bytes.extend_from_slice(&track_events);

        std::fs::write(path, &bytes).expect("write padded midi");
    }

    #[test]
    fn enforces_5mb_lru_eviction() {
        let dir = temp_cache_dir("lru");
        let cache = PreviewCache::new(dir.clone()).expect("init cache");

        // Insert 12 valid MIDI files of ~480 KB each (~5.7 MB total > 5 MB cap)
        for i in 0..12 {
            let key = format!("k{i}");
            let tmp = dir.join(format!("{key}.tmp"));
            write_padded_valid_midi(&tmp, 480 * 1024);
            cache.commit_validated_tmp(&key, &tmp).expect("commit midi");
        }

        assert!(cache.current_size_bytes() <= PREVIEW_CACHE_MAX_BYTES);
        // Oldest entry k0 must have been evicted; newest k11 must remain
        assert!(!dir.join("k0.mid").exists());
        assert!(dir.join("k11.mid").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn active_preview_is_protected_from_lru_eviction() {
        let dir = temp_cache_dir("active");
        let cache = PreviewCache::new(dir.clone()).expect("init cache");

        for i in 0..10 {
            let key = format!("track{i}");
            let tmp = dir.join(format!("{key}.tmp"));
            write_padded_valid_midi(&tmp, 480 * 1024);
            cache.commit_validated_tmp(&key, &tmp).expect("commit midi");
        }

        // Mark oldest (track0) as actively playing
        cache.set_active_preview(Some("track0".to_string()));

        // Insert an 11th ~480 KB file so eviction is required
        let tmp = dir.join("track10.tmp");
        write_padded_valid_midi(&tmp, 480 * 1024);
        cache.commit_validated_tmp("track10", &tmp).expect("commit track10");

        assert!(cache.current_size_bytes() <= PREVIEW_CACHE_MAX_BYTES);
        assert!(dir.join("track0.mid").exists(), "active preview must not be evicted");
        assert!(!dir.join("track1.mid").exists(), "next-oldest entry must be evicted");
        assert!(dir.join("track10.mid").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_corrupt_or_empty_midi_and_leaves_no_artifacts() {
        let dir = temp_cache_dir("corrupt");
        let cache = PreviewCache::new(dir.clone()).expect("init cache");

        let html_tmp = dir.join("bad_html.tmp");
        std::fs::write(&html_tmp, b"<html><body>404 Not Found</body></html>").unwrap();
        let err = cache
            .commit_validated_tmp("bad_html", &html_tmp)
            .expect_err("HTML must be rejected");
        assert!(!err.is_empty());
        assert!(!html_tmp.exists());
        assert!(!dir.join("bad_html.mid").exists());

        // Valid MIDI header with zero notes
        let empty_midi_tmp = dir.join("empty_notes.tmp");
        let empty_bytes: Vec<u8> = vec![
            b'M', b'T', b'h', b'd', 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xE0, b'M', b'T', b'r', b'k', 0, 0,
            0, 4, 0x00, 0xFF, 0x2F, 0x00,
        ];
        std::fs::write(&empty_midi_tmp, empty_bytes).unwrap();
        let err2 = cache
            .commit_validated_tmp("empty_notes", &empty_midi_tmp)
            .expect_err("empty MIDI must be rejected");
        assert!(!err2.is_empty());
        assert!(!empty_midi_tmp.exists());
        assert!(!dir.join("empty_notes.mid").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn startup_removes_orphaned_tmp_files() {
        let dir = temp_cache_dir("orphan");
        std::fs::create_dir_all(&dir).unwrap();
        let orphan = dir.join("leftover.mid.tmp");
        std::fs::write(&orphan, b"partial").unwrap();
        assert!(orphan.exists());

        let _cache = PreviewCache::new(dir.clone()).expect("init cache");
        assert!(!orphan.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
