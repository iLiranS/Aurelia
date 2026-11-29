use async_trait::async_trait;
use serde::Deserialize;

use crate::online::ranking::normalize_text;
use crate::online::sources::MidiSourceAdapter;
use crate::online::types::{OnlineMidiResult, OnlineSourceInfo, SourceError};

const IA_SEARCH_URL: &str = "https://archive.org/advancedsearch.php";
const IA_METADATA_BASE: &str = "https://archive.org/metadata";
const IA_DETAILS_BASE: &str = "https://archive.org/details";
const IA_DOWNLOAD_BASE: &str = "https://archive.org/download";
const LARGE_ITEM_THRESHOLD_BYTES: u64 = 25_000_000;
const MAX_MIDI_FILE_BYTES: u64 = 512 * 1024;

pub struct InternetArchiveAdapter;

impl InternetArchiveAdapter {
    pub fn new() -> Self {
        Self
    }
}

impl Default for InternetArchiveAdapter {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Deserialize)]
struct IaSearchEnvelope {
    response: Option<IaSearchResponseBody>,
}

#[derive(Debug, Deserialize)]
struct IaSearchResponseBody {
    #[serde(default)]
    docs: Vec<IaDoc>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum StringOrVec {
    One(String),
    Many(Vec<String>),
}

impl StringOrVec {
    fn into_joined(self) -> Option<String> {
        match self {
            StringOrVec::One(s) => {
                let t = s.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(t.to_string())
                }
            }
            StringOrVec::Many(v) => {
                let joined: Vec<String> = v
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
                if joined.is_empty() {
                    None
                } else {
                    Some(joined.join(", "))
                }
            }
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum U64OrString {
    Num(u64),
    Str(String),
}

impl U64OrString {
    fn into_u64(self) -> Option<u64> {
        match self {
            U64OrString::Num(n) => Some(n),
            U64OrString::Str(s) => s.trim().parse::<u64>().ok(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct IaDoc {
    identifier: Option<String>,
    title: Option<StringOrVec>,
    creator: Option<StringOrVec>,
    downloads: Option<U64OrString>,
    item_size: Option<U64OrString>,
}

#[derive(Debug, Deserialize)]
struct IaFilesEnvelope {
    #[serde(default)]
    result: Vec<IaFileRaw>,
}

#[derive(Debug, Deserialize)]
struct IaFileRaw {
    name: Option<String>,
    size: Option<U64OrString>,
    format: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveFileEntry {
    pub name: String,
    pub size: Option<u64>,
    pub format: Option<String>,
}

fn sanitize_ia_query_terms(query: &str) -> String {
    query
        .split_whitespace()
        .map(|tok| {
            tok.chars()
                .filter(|c| c.is_alphanumeric() || *c == '-' || *c == '_')
                .collect::<String>()
        })
        .filter(|tok| !tok.is_empty())
        .collect::<Vec<_>>()
        .join(" AND ")
}

/// Pure parser for Internet Archive's `advancedsearch.php?output=json` response.
/// Hard-drops items whose bundle `item_size` exceeds 25 MB (mega-packs / audio dumps).
pub fn parse_ia_search_response(raw: &str, limit: usize) -> Result<Vec<OnlineMidiResult>, SourceError> {
    let envelope: IaSearchEnvelope =
        serde_json::from_str(raw).map_err(|e| SourceError::Parse(e.to_string()))?;
    let docs = envelope.response.map(|r| r.docs).unwrap_or_default();

    let mut selected = Vec::new();

    for doc in docs {
        let Some(identifier) = doc
            .identifier
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        else {
            continue;
        };

        let item_size = doc.item_size.and_then(U64OrString::into_u64);
        if item_size.is_some_and(|sz| sz > LARGE_ITEM_THRESHOLD_BYTES) {
            continue;
        }

        let title = doc
            .title
            .and_then(StringOrVec::into_joined)
            .unwrap_or_else(|| identifier.clone());
        let creator = doc.creator.and_then(StringOrVec::into_joined);
        let downloads = doc.downloads.and_then(U64OrString::into_u64);

        selected.push(OnlineMidiResult {
            id: identifier.clone(),
            source_id: "internet_archive".to_string(),
            source_name: "Internet Archive".to_string(),
            title,
            page_url: format!("{IA_DETAILS_BASE}/{}", urlencoding::encode(&identifier)),
            download_url: None,
            composer_or_artist: creator,
            instrument: None,
            // IA `item_size` reflects the full archive bundle, not the individual .mid file.
            file_size_bytes: None,
            popularity: downloads,
            license: None,
            rank_score: 0.0,
        });

        if selected.len() >= limit {
            break;
        }
    }

    Ok(selected)
}

pub fn parse_ia_files_response(raw: &str) -> Result<Vec<ArchiveFileEntry>, SourceError> {
    let envelope: IaFilesEnvelope =
        serde_json::from_str(raw).map_err(|e| SourceError::Parse(e.to_string()))?;
    Ok(envelope
        .result
        .into_iter()
        .filter_map(|f| {
            let name = f.name?.trim().to_string();
            if name.is_empty() {
                return None;
            }
            Some(ArchiveFileEntry {
                name,
                size: f.size.and_then(U64OrString::into_u64),
                format: f.format,
            })
        })
        .collect())
}

/// Selects the best `.mid`/`.midi` file <= 1 MB from an Internet Archive item's files list.
pub fn pick_best_midi_file<'a>(
    files: &'a [ArchiveFileEntry],
    item_title: &str,
) -> Option<&'a ArchiveFileEntry> {
    let norm_title = normalize_text(item_title);
    let title_tokens: Vec<&str> = norm_title.split_whitespace().collect();

    files
        .iter()
        .filter(|entry| {
            let lower = entry.name.to_ascii_lowercase();
            let is_midi = lower.ends_with(".mid") || lower.ends_with(".midi");
            let within_cap = entry
                .size
                .map(|s| s > 0 && s <= MAX_MIDI_FILE_BYTES)
                .unwrap_or(true);
            is_midi && within_cap
        })
        .max_by(|a, b| {
            let score = |entry: &ArchiveFileEntry| -> (usize, usize, i64) {
                let norm_name = normalize_text(&entry.name);
                let token_hits = title_tokens
                    .iter()
                    .filter(|t| norm_name.contains(*t))
                    .count();
                let piano_bonus = usize::from(norm_name.contains("piano"));
                // Prefer smaller valid MIDI gently on tie, or deterministic first
                let size_pref = -(entry.size.unwrap_or(0) as i64);
                (token_hits, piano_bonus, size_pref)
            };
            score(a)
                .cmp(&score(b))
                .then_with(|| b.name.cmp(&a.name))
        })
}

pub fn build_ia_download_url(identifier: &str, filename: &str) -> String {
    let encoded_id = urlencoding::encode(identifier);
    let encoded_path = filename
        .split('/')
        .map(|seg| urlencoding::encode(seg).into_owned())
        .collect::<Vec<_>>()
        .join("/");
    format!("{IA_DOWNLOAD_BASE}/{encoded_id}/{encoded_path}")
}

#[async_trait]
impl MidiSourceAdapter for InternetArchiveAdapter {
    fn info(&self) -> OnlineSourceInfo {
        OnlineSourceInfo {
            id: "internet_archive".to_string(),
            display_name: "Internet Archive".to_string(),
            description: "Community-archived MIDI collections and individual tracks".to_string(),
        }
    }

    async fn search(
        &self,
        query: &str,
        limit: usize,
        client: &reqwest::Client,
    ) -> Result<Vec<OnlineMidiResult>, SourceError> {
        let limit = limit.clamp(1, 50);
        let terms = sanitize_ia_query_terms(query);
        if terms.is_empty() {
            return Ok(Vec::new());
        }

        let ia_query = format!("(format:MIDI OR format:\"Standard MIDI\") AND ({terms})");
        let rows = (limit * 2).min(50).to_string();

        let resp = client
            .get(IA_SEARCH_URL)
            .query(&[
                ("q", ia_query.as_str()),
                ("fl[]", "identifier"),
                ("fl[]", "title"),
                ("fl[]", "creator"),
                ("fl[]", "downloads"),
                ("fl[]", "item_size"),
                ("rows", rows.as_str()),
                ("output", "json"),
            ])
            .send()
            .await
            .map_err(|e| SourceError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(SourceError::Network(format!("HTTP {}", resp.status())));
        }

        let body = resp
            .text()
            .await
            .map_err(|e| SourceError::Network(e.to_string()))?;
        parse_ia_search_response(&body, limit)
    }

    async fn resolve_download_url(
        &self,
        item: &OnlineMidiResult,
        client: &reqwest::Client,
    ) -> Result<String, SourceError> {
        if let Some(url) = item
            .download_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
        {
            return Ok(url.to_string());
        }

        let url = format!("{IA_METADATA_BASE}/{}/files", urlencoding::encode(&item.id));
        let resp = client
            .get(&url)
            .send()
            .await
            .map_err(|e| SourceError::Network(e.to_string()))?;

        if !resp.status().is_success() {
            return Err(SourceError::Network(format!("HTTP {}", resp.status())));
        }

        let body = resp
            .text()
            .await
            .map_err(|e| SourceError::Network(e.to_string()))?;
        let files = parse_ia_files_response(&body)?;
        let chosen = pick_best_midi_file(&files, &item.title).ok_or_else(|| {
            SourceError::NotFound("No .mid file under 512 KB found in Internet Archive item".to_string())
        })?;

        Ok(build_ia_download_url(&item.id, &chosen.name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const IA_SEARCH_FIXTURE: &str = r#"{
        "response": {
            "numFound": 3,
            "docs": [
                {
                    "identifier": "chopin-fantaisie-impromptu",
                    "title": "Chopin - Fantaisie-Impromptu (Op. 66)",
                    "creator": ["Frédéric Chopin", "Encoder"],
                    "downloads": 420,
                    "item_size": 1668908
                },
                {
                    "identifier": "huge-midi-pack",
                    "title": "Giant Archive Pack",
                    "downloads": 5000,
                    "item_size": 500000000
                }
            ]
        }
    }"#;

    const IA_FILES_FIXTURE: &str = r#"{
        "result": [
            { "name": "track.mp3", "size": "400000", "format": "VBR MP3" },
            { "name": "archive.zip", "size": "2048", "format": "ZIP" },
            { "name": "too_big.mid", "size": "2500000", "format": "MIDI" },
            { "name": "Chopin Fantaisie Impromptu Piano.mid", "size": "1930", "format": "MIDI" },
            { "name": "other.mid", "size": "1500", "format": "MIDI" }
        ]
    }"#;

    #[test]
    fn parses_ia_search_fixture_and_handles_array_creator() {
        let items = parse_ia_search_response(IA_SEARCH_FIXTURE, 10).expect("parse IA JSON");
        // Oversized > 25 MB pack is hard-dropped even when < 5 items match.
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "chopin-fantaisie-impromptu");
        assert_eq!(
            items[0].composer_or_artist.as_deref(),
            Some("Frédéric Chopin, Encoder")
        );
        assert_eq!(items[0].popularity, Some(420));
        assert!(items[0].file_size_bytes.is_none());
        assert!(items[0].download_url.is_none());
    }

    #[test]
    fn hard_drops_oversized_packs_even_with_fewer_than_five_items() {
        let json = r#"{"response":{"docs":[
            {"identifier":"small-0","title":"Track 0","item_size":10000},
            {"identifier":"huge","title":"Huge Pack","item_size":30000000}
        ]}}"#;

        let items = parse_ia_search_response(json, 10).expect("parse IA JSON");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "small-0");
    }

    #[test]
    fn pick_best_midi_file_filters_and_encodes_spaces() {
        let files = parse_ia_files_response(IA_FILES_FIXTURE).expect("parse IA files");
        let picked = pick_best_midi_file(&files, "Chopin Fantaisie Impromptu")
            .expect("should pick valid midi");
        assert_eq!(picked.name, "Chopin Fantaisie Impromptu Piano.mid");

        let url = build_ia_download_url("chopin-item", &picked.name);
        assert_eq!(
            url,
            "https://archive.org/download/chopin-item/Chopin%20Fantaisie%20Impromptu%20Piano.mid"
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_ia_search_and_resolve_smoke() {
        let adapter = InternetArchiveAdapter::new();
        let client = reqwest::Client::new();
        let items = adapter.search("chopin", 5, &client).await.expect("live IA search");
        assert!(!items.is_empty());
        let first = &items[0];
        let dl = adapter.resolve_download_url(first, &client).await;
        assert!(dl.is_ok() || matches!(dl, Err(SourceError::NotFound(_))));
    }
}
