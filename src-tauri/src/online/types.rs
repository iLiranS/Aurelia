use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSourceInfo {
    pub id: String,
    pub display_name: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineMidiResult {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub page_url: String,
    pub download_url: Option<String>,
    pub composer_or_artist: Option<String>,
    pub instrument: Option<String>,
    pub file_size_bytes: Option<u64>,
    pub popularity: Option<u64>,
    pub license: Option<String>,
    pub rank_score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSourceStatus {
    pub source_id: String,
    pub source_name: String,
    pub ok: bool,
    pub result_count: usize,
    pub error: Option<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnlineSearchResponse {
    pub search_id: u64,
    pub query: String,
    pub results: Vec<OnlineMidiResult>,
    pub source_statuses: Vec<OnlineSourceStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedPreviewInfo {
    pub cache_key: String,
    pub file_path: String,
    pub file_size_bytes: u64,
    pub duration_sec: f64,
    pub initial_bpm: f64,
    pub track_count: usize,
    pub note_count: usize,
    pub peak_start_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedOnlineMidiResult {
    pub file_path: String,
    pub relative_path: String,
    pub filename: String,
    pub content_hash: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SourceError {
    Timeout,
    Network(String),
    Parse(String),
    NotFound(String),
    Cancelled,
}

impl fmt::Display for SourceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            SourceError::Timeout => write!(f, "Request timed out"),
            SourceError::Network(msg) => write!(f, "Network error: {msg}"),
            SourceError::Parse(msg) => write!(f, "Parse error: {msg}"),
            SourceError::NotFound(msg) => write!(f, "Not found: {msg}"),
            SourceError::Cancelled => write!(f, "Search cancelled"),
        }
    }
}

impl std::error::Error for SourceError {}
