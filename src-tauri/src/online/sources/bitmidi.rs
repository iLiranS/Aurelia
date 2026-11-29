use async_trait::async_trait;
use scraper::{Html, Selector};
use serde::Deserialize;

use crate::online::sources::MidiSourceAdapter;
use crate::online::types::{OnlineMidiResult, OnlineSourceInfo, SourceError};

const BITMIDI_BASE: &str = "https://bitmidi.com";
const BITMIDI_SEARCH_API: &str = "https://bitmidi.com/api/midi/search";

pub struct BitMidiAdapter;

impl BitMidiAdapter {
    pub fn new() -> Self {
        Self
    }
}

impl Default for BitMidiAdapter {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Deserialize)]
struct BitMidiApiEnvelope {
    result: Option<BitMidiApiResultBlock>,
}

#[derive(Debug, Deserialize)]
struct BitMidiApiResultBlock {
    #[serde(default)]
    results: Vec<BitMidiApiItem>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BitMidiApiItem {
    id: Option<u64>,
    name: Option<String>,
    slug: Option<String>,
    url: Option<String>,
    download_url: Option<String>,
    plays: Option<u64>,
    views: Option<u64>,
}

fn resolve_bitmidi_url(path_or_url: &str) -> String {
    let trimmed = path_or_url.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with('/') {
        format!("{BITMIDI_BASE}{trimmed}")
    } else {
        format!("{BITMIDI_BASE}/{trimmed}")
    }
}

fn clean_bitmidi_title(raw_name: &str) -> String {
    let trimmed = raw_name.trim();
    for suffix in [".midi", ".MIDI", ".mid", ".MID"] {
        if let Some(stripped) = trimmed.strip_suffix(suffix) {
            if !stripped.trim().is_empty() {
                return stripped.trim().to_string();
            }
        }
    }
    trimmed.to_string()
}

/// Pure parser for BitMidi's search response (supports both BitMidi's JSON API and HTML fallback).
pub fn parse_bitmidi_search_response(body: &str, limit: usize) -> Vec<OnlineMidiResult> {
    let trimmed = body.trim_start();
    if trimmed.starts_with('{') {
        if let Ok(parsed) = serde_json::from_str::<BitMidiApiEnvelope>(trimmed) {
            if let Some(block) = parsed.result {
                return block
                    .results
                    .into_iter()
                    .filter_map(|item| {
                        let name = item.name.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
                        let page_path = item
                            .url
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                            .or_else(|| {
                                item.slug
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(|s| format!("/{s}"))
                            })?;
                        let id = item
                            .id
                            .map(|n| n.to_string())
                            .or(item.slug)
                            .unwrap_or_else(|| page_path.trim_start_matches('/').to_string());
                        let popularity = item.plays.or(item.views);
                        let download_url = item
                            .download_url
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(resolve_bitmidi_url);

                        Some(OnlineMidiResult {
                            id,
                            source_id: "bitmidi".to_string(),
                            source_name: "BitMidi".to_string(),
                            title: clean_bitmidi_title(name),
                            page_url: resolve_bitmidi_url(&page_path),
                            download_url,
                            composer_or_artist: None,
                            instrument: None,
                            file_size_bytes: None,
                            popularity,
                            license: None,
                            rank_score: 0.0,
                        })
                    })
                    .take(limit)
                    .collect();
            }
        }
    }

    // HTML fallback if an endpoint or fixture returns rendered search cards.
    let document = Html::parse_document(body);
    let Ok(a_sel) = Selector::parse("a[href]") else {
        return Vec::new();
    };
    let mut results = Vec::new();
    for link in document.select(&a_sel) {
        let Some(href) = link.value().attr("href") else {
            continue;
        };
        if !href.ends_with("-mid") && !href.ends_with("-midi") {
            continue;
        }
        let title_raw: String = link.text().collect();
        let title = clean_bitmidi_title(&title_raw);
        if title.is_empty() {
            continue;
        }
        let id = href.trim_start_matches('/').to_string();
        results.push(OnlineMidiResult {
            id,
            source_id: "bitmidi".to_string(),
            source_name: "BitMidi".to_string(),
            title,
            page_url: resolve_bitmidi_url(href),
            download_url: None,
            composer_or_artist: None,
            instrument: None,
            file_size_bytes: None,
            popularity: None,
            license: None,
            rank_score: 0.0,
        });
        if results.len() >= limit {
            break;
        }
    }
    results
}

/// Pure extractor for a direct `.mid` download URL from a BitMidi item page HTML body.
pub fn extract_bitmidi_download_url(body: &str) -> Option<String> {
    let document = Html::parse_document(body);
    let a_sel = Selector::parse("a[href]").ok()?;

    // Prefer `/uploads/<id>.mid` links first.
    let mut fallback: Option<String> = None;
    for link in document.select(&a_sel) {
        let Some(href) = link.value().attr("href") else {
            continue;
        };
        let lower = href.to_ascii_lowercase();
        if lower.ends_with(".mid") || lower.ends_with(".midi") {
            let resolved = resolve_bitmidi_url(href);
            if lower.contains("/uploads/") {
                return Some(resolved);
            }
            if fallback.is_none() {
                fallback = Some(resolved);
            }
        }
    }
    fallback
}

#[async_trait]
impl MidiSourceAdapter for BitMidiAdapter {
    fn info(&self) -> OnlineSourceInfo {
        OnlineSourceInfo {
            id: "bitmidi".to_string(),
            display_name: "BitMidi".to_string(),
            description: "Community-shared pop, game, and anime MIDIs".to_string(),
        }
    }

    async fn search(
        &self,
        query: &str,
        limit: usize,
        client: &reqwest::Client,
    ) -> Result<Vec<OnlineMidiResult>, SourceError> {
        let limit = limit.clamp(1, 50);
        let page_size = limit.to_string();

        let resp = client
            .get(BITMIDI_SEARCH_API)
            .query(&[
                ("q", query.trim()),
                ("page", "0"),
                ("pageSize", page_size.as_str()),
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
        Ok(parse_bitmidi_search_response(&body, limit))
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

        let resp = client
            .get(&item.page_url)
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
        extract_bitmidi_download_url(&body)
            .ok_or_else(|| SourceError::NotFound("No .mid download link found on BitMidi page".to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BITMIDI_SEARCH_JSON_FIXTURE: &str = r#"{
        "result": {
            "query": { "q": "nocturne", "page": 0, "pageSize": 15 },
            "results": [
                {
                    "id": 28233,
                    "name": "Nocturne op09 n2.mid",
                    "plays": 9314,
                    "slug": "nocturne-op09-n2-mid",
                    "views": 26794,
                    "url": "/nocturne-op09-n2-mid",
                    "downloadUrl": "/uploads/28233.mid"
                },
                {
                    "id": 28234,
                    "name": "Nocturne op09 n3.mid",
                    "plays": 2236,
                    "slug": "nocturne-op09-n3-mid",
                    "views": 8845,
                    "url": "/nocturne-op09-n3-mid"
                }
            ]
        }
    }"#;

    const BITMIDI_ITEM_HTML_FIXTURE: &str = r#"
<!doctype html>
<html>
<body>
  <main>
    <h1>Nocturne op09 n3.mid</h1>
    <a href="/other-song-mid">Other</a>
    <a download="Nocturne op09 n3.mid" href="/uploads/28234.mid">Download MIDI</a>
  </main>
</body>
</html>
"#;

    #[test]
    fn parses_bitmidi_search_json_fixture() {
        let items = parse_bitmidi_search_response(BITMIDI_SEARCH_JSON_FIXTURE, 10);
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].id, "28233");
        assert_eq!(items[0].source_id, "bitmidi");
        assert_eq!(items[0].title, "Nocturne op09 n2");
        assert_eq!(items[0].page_url, "https://bitmidi.com/nocturne-op09-n2-mid");
        assert_eq!(
            items[0].download_url.as_deref(),
            Some("https://bitmidi.com/uploads/28233.mid")
        );
        assert_eq!(items[0].popularity, Some(9314));

        assert_eq!(items[1].id, "28234");
        assert!(items[1].download_url.is_none());
    }

    #[test]
    fn extracts_bitmidi_download_url_and_handles_malformed_html() {
        let extracted = extract_bitmidi_download_url(BITMIDI_ITEM_HTML_FIXTURE);
        assert_eq!(
            extracted.as_deref(),
            Some("https://bitmidi.com/uploads/28234.mid")
        );

        assert!(extract_bitmidi_download_url("<html><body>No links here</body></html>").is_none());
        assert!(parse_bitmidi_search_response("{not valid json", 10).is_empty());
    }

    #[tokio::test]
    #[ignore]
    async fn live_bitmidi_search_smoke() {
        let adapter = BitMidiAdapter::new();
        let client = reqwest::Client::new();
        let items = adapter.search("nocturne", 5, &client).await.expect("live bitmidi search");
        assert!(!items.is_empty());
        let dl = adapter.resolve_download_url(&items[0], &client).await.expect("resolve url");
        assert!(dl.ends_with(".mid"));
    }
}
