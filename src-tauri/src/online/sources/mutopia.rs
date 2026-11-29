use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use async_trait::async_trait;
use scraper::{ElementRef, Html, Selector};
use serde::{Deserialize, Serialize};

use crate::online::ranking::normalize_text;
use crate::online::sources::MidiSourceAdapter;
use crate::online::types::{OnlineMidiResult, OnlineSourceInfo, SourceError};

const MUTOPIA_BASE: &str = "https://www.mutopiaproject.org";
const MUTOPIA_SEARCH_URL: &str = "https://www.mutopiaproject.org/cgibin/make-table.cgi";
const CACHE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct MutopiaDiskCache {
    cached_queries: HashMap<String, MutopiaCachedQuery>,
    catalog: HashMap<String, OnlineMidiResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutopiaCachedQuery {
    fetched_at_ms: u64,
    items: Vec<OnlineMidiResult>,
}

pub struct MutopiaAdapter {
    cache_file: PathBuf,
    cache_lock: Mutex<()>,
}

impl MutopiaAdapter {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self {
            cache_file: cache_dir.join("mutopia.json"),
            cache_lock: Mutex::new(()),
        }
    }

    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0)
    }

    fn load_cache(&self) -> MutopiaDiskCache {
        let _guard = self.cache_lock.lock().unwrap_or_else(|e| e.into_inner());
        std::fs::read_to_string(&self.cache_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<MutopiaDiskCache>(&raw).ok())
            .unwrap_or_default()
    }

    fn lookup_cached_query(&self, norm_query: &str, now_ms: u64) -> Option<Vec<OnlineMidiResult>> {
        let cache = self.load_cache();
        let entry = cache.cached_queries.get(norm_query)?;
        if now_ms.saturating_sub(entry.fetched_at_ms) <= CACHE_TTL_MS {
            Some(entry.items.clone())
        } else {
            None
        }
    }

    fn store_cached_query(&self, norm_query: &str, now_ms: u64, items: &[OnlineMidiResult]) {
        let _guard = self.cache_lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut cache = std::fs::read_to_string(&self.cache_file)
            .ok()
            .and_then(|raw| serde_json::from_str::<MutopiaDiskCache>(&raw).ok())
            .unwrap_or_default();

        for item in items {
            cache.catalog.insert(item.id.clone(), item.clone());
        }
        cache.cached_queries.insert(
            norm_query.to_string(),
            MutopiaCachedQuery {
                fetched_at_ms: now_ms,
                items: items.to_vec(),
            },
        );
        // Prune expired (> 7 days) queries and drop unreferenced catalog entries so mutopia.json stays bounded.
        cache
            .cached_queries
            .retain(|_, entry| now_ms.saturating_sub(entry.fetched_at_ms) <= CACHE_TTL_MS);
        let active_ids: std::collections::HashSet<String> = cache
            .cached_queries
            .values()
            .flat_map(|q| q.items.iter().map(|i| i.id.clone()))
            .collect();
        cache.catalog.retain(|id, _| active_ids.contains(id));

        if let Some(parent) = self.cache_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(serialized) = serde_json::to_string(&cache) {
            let tmp_path = tmp_path_for(&self.cache_file);
            if std::fs::write(&tmp_path, serialized).is_ok() {
                let _ = std::fs::rename(&tmp_path, &self.cache_file);
            }
        }
    }

    fn fallback_search_catalog(&self, norm_query: &str, limit: usize) -> Vec<OnlineMidiResult> {
        let tokens: Vec<&str> = norm_query.split_whitespace().collect();
        if tokens.is_empty() {
            return Vec::new();
        }
        let cache = self.load_cache();
        cache
            .catalog
            .into_values()
            .filter(|item| {
                let haystack = format!(
                    "{} {} {}",
                    normalize_text(&item.title),
                    item.composer_or_artist
                        .as_deref()
                        .map(normalize_text)
                        .unwrap_or_default(),
                    item.instrument
                        .as_deref()
                        .map(normalize_text)
                        .unwrap_or_default(),
                );
                tokens.iter().all(|t| haystack.contains(t))
            })
            .take(limit)
            .collect()
    }
}

fn tmp_path_for(path: &Path) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(".tmp");
    PathBuf::from(os)
}

fn clean_cell_text(el: ElementRef<'_>) -> String {
    let raw: String = el.text().collect();
    raw.replace('\u{a0}', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn strip_prefix_case_insensitive<'a>(text: &'a str, prefix: &str) -> &'a str {
    let trimmed = text.trim();
    if trimmed.len() >= prefix.len() && trimmed[..prefix.len()].eq_ignore_ascii_case(prefix) {
        trimmed[prefix.len()..].trim()
    } else {
        trimmed
    }
}

fn resolve_mutopia_url(href: &str) -> String {
    let trimmed = href.trim();
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.starts_with('/') {
        format!("{MUTOPIA_BASE}{trimmed}")
    } else if let Some(rest) = trimmed.strip_prefix("../") {
        format!("{MUTOPIA_BASE}/{rest}")
    } else {
        format!("{MUTOPIA_BASE}/cgibin/{trimmed}")
    }
}

fn extract_piece_id(href: &str) -> Option<String> {
    let (_, query) = href.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "id" && !v.trim().is_empty() {
                return Some(v.trim().to_string());
            }
        }
    }
    None
}

/// Pure parser for Mutopia's `make-table.cgi` HTML response.
pub fn parse_mutopia_results(raw: &str) -> Result<Vec<OnlineMidiResult>, SourceError> {
    let document = Html::parse_document(raw);
    let table_sel = Selector::parse("table.result-table")
        .map_err(|e| SourceError::Parse(format!("Invalid Mutopia table selector: {e:?}")))?;
    let tr_sel = Selector::parse("tr")
        .map_err(|e| SourceError::Parse(format!("Invalid tr selector: {e:?}")))?;
    let td_sel = Selector::parse("td")
        .map_err(|e| SourceError::Parse(format!("Invalid td selector: {e:?}")))?;
    let a_sel = Selector::parse("a[href]")
        .map_err(|e| SourceError::Parse(format!("Invalid link selector: {e:?}")))?;

    let mut results = Vec::new();

    for table in document.select(&table_sel) {
        let rows: Vec<ElementRef<'_>> = table.select(&tr_sel).collect();
        if rows.is_empty() {
            continue;
        }

        let row0_cells: Vec<ElementRef<'_>> = rows[0].select(&td_sel).collect();
        let title = row0_cells
            .first()
            .copied()
            .map(clean_cell_text)
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }

        let composer_or_artist = row0_cells
            .get(1)
            .copied()
            .map(clean_cell_text)
            .map(|text| strip_prefix_case_insensitive(&text, "by ").to_string())
            .filter(|s| !s.is_empty());

        let instrument = rows
            .get(1)
            .and_then(|row| row.select(&td_sel).next())
            .map(clean_cell_text)
            .map(|text| strip_prefix_case_insensitive(&text, "for ").to_string())
            .filter(|s| !s.is_empty());

        let mut license: Option<String> = None;
        let mut piece_id: Option<String> = None;
        let mut page_url: Option<String> = None;
        let mut download_url: Option<String> = None;

        for link in table.select(&a_sel) {
            let Some(href) = link.value().attr("href") else {
                continue;
            };
            let href_lower = href.to_ascii_lowercase();

            if download_url.is_none()
                && (href_lower.ends_with(".mid") || href_lower.ends_with(".midi"))
            {
                download_url = Some(resolve_mutopia_url(href));
            } else if piece_id.is_none() && href_lower.contains("piece-info.cgi") {
                piece_id = extract_piece_id(href);
                page_url = Some(resolve_mutopia_url(href));
            } else if license.is_none() && href_lower.contains("legal.html") {
                let text = clean_cell_text(link);
                if !text.is_empty() {
                    license = Some(text);
                }
            }
        }

        // Only emit items that actually advertise a MIDI download link.
        let Some(dl_url) = download_url else {
            continue;
        };

        let id = piece_id.unwrap_or_else(|| {
            blake3::hash(dl_url.as_bytes())
                .to_hex()
                .chars()
                .take(16)
                .collect()
        });
        let page_url = page_url.unwrap_or_else(|| format!("{MUTOPIA_BASE}/browse.html"));

        results.push(OnlineMidiResult {
            id,
            source_id: "mutopia".to_string(),
            source_name: "Mutopia Project".to_string(),
            title,
            page_url,
            download_url: Some(dl_url),
            composer_or_artist,
            instrument,
            file_size_bytes: None,
            popularity: None,
            license,
            rank_score: 0.0,
        });
    }

    Ok(results)
}

fn extract_mutopia_midi_from_piece_page(raw: &str) -> Option<String> {
    let document = Html::parse_document(raw);
    let a_sel = Selector::parse("a[href]").ok()?;
    for link in document.select(&a_sel) {
        if let Some(href) = link.value().attr("href") {
            let lower = href.to_ascii_lowercase();
            if lower.ends_with(".mid") || lower.ends_with(".midi") {
                return Some(resolve_mutopia_url(href));
            }
        }
    }
    None
}

#[async_trait]
impl MidiSourceAdapter for MutopiaAdapter {
    fn info(&self) -> OnlineSourceInfo {
        OnlineSourceInfo {
            id: "mutopia".to_string(),
            display_name: "Mutopia Project".to_string(),
            description: "Public-domain & Creative Commons classical sheet music & MIDIs"
                .to_string(),
        }
    }

    async fn search(
        &self,
        query: &str,
        limit: usize,
        client: &reqwest::Client,
    ) -> Result<Vec<OnlineMidiResult>, SourceError> {
        let limit = limit.clamp(1, 50);
        let norm_query = normalize_text(query);
        let now_ms = Self::now_ms();

        if !norm_query.is_empty() {
            if let Some(cached) = self.lookup_cached_query(&norm_query, now_ms) {
                return Ok(cached.into_iter().take(limit).collect());
            }
        }

        let encoded = urlencoding::encode(query.trim());
        let mut combined: Vec<OnlineMidiResult> = Vec::new();
        let max_pages = if limit > 10 { 2 } else { 1 };

        for page in 0..max_pages {
            let startat = page * 10;
            let url = if startat == 0 {
                format!("{MUTOPIA_SEARCH_URL}?searchingfor={encoded}")
            } else {
                format!("{MUTOPIA_SEARCH_URL}?startat={startat}&searchingfor={encoded}")
            };

            let resp = match client.get(&url).send().await {
                Ok(r) => r,
                Err(e) => {
                    if page == 0 {
                        let fallback = self.fallback_search_catalog(&norm_query, limit);
                        if !fallback.is_empty() {
                            return Ok(fallback);
                        }
                        return Err(SourceError::Network(e.to_string()));
                    }
                    break;
                }
            };

            if !resp.status().is_success() {
                if page == 0 {
                    let fallback = self.fallback_search_catalog(&norm_query, limit);
                    if !fallback.is_empty() {
                        return Ok(fallback);
                    }
                    return Err(SourceError::Network(format!("HTTP {}", resp.status())));
                }
                break;
            }

            let body = resp
                .text()
                .await
                .map_err(|e| SourceError::Network(e.to_string()))?;
            let page_items = parse_mutopia_results(&body)?;
            let count = page_items.len();
            combined.extend(page_items);

            if count < 10 || combined.len() >= limit {
                break;
            }
        }

        if !norm_query.is_empty() {
            self.store_cached_query(&norm_query, now_ms, &combined);
        }

        Ok(combined.into_iter().take(limit).collect())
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
        extract_mutopia_midi_from_piece_page(&body)
            .ok_or_else(|| SourceError::NotFound("No MIDI file link on Mutopia page".to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MUTOPIA_FIXTURE: &str = r#"
<!DOCTYPE html>
<html lang="en">
<body>
<table>
<tr><td>
<table class="table-bordered result-table">
<tr><td>Trois Nouvelles Etudes, No. 1 F Minor</td>
<td>by F. F. Chopin (1810–1849)</td>
<td>B.130</td>
<td>&nbsp;</td>
</tr><tr>
<td>for Piano</td>
<td>&nbsp;</td>
<td>Classical</td>
<td></td>
</tr><tr>
<td>IMSLP00329, pages #128-129 - Bote &amp; Bock, 1880</td>
<td><a href="../legal.html#publicdomain">Public Domain</a></td>
<td><a href="piece-info.cgi?id=1895">More Information</a></td>
<td>2013/12/14</td>
</tr><tr>
<td>Download: <a href="https://www.mutopiaproject.org/ftp/ChopinFF/B130/TroisNouvellesEtudes_Chopin_n1/TroisNouvellesEtudes_Chopin_n1.ly">.ly file</a></td>
<td><a href="https://www.mutopiaproject.org/ftp/ChopinFF/B130/TroisNouvellesEtudes_Chopin_n1/TroisNouvellesEtudes_Chopin_n1.mid">.mid file</a></td>
<td><a href="https://www.mutopiaproject.org/ftp/ChopinFF/B130/TroisNouvellesEtudes_Chopin_n1/TroisNouvellesEtudes_Chopin_n1-preview.png">Preview image</a></td>
<td><a href="https://www.mutopiaproject.org/ftp/ChopinFF/B130/TroisNouvellesEtudes_Chopin_n1/">Appropriate FTP area</a></td>
</tr>
</table>
</td></tr>
<tr><td>
<table class="table-bordered result-table">
<tr><td>Mazurka: Op.6, No.1</td>
<td>by F. F. Chopin (1810–1849)</td>
<td>Op. 6, No. 1</td>
<td>&nbsp;</td>
</tr><tr>
<td>for Piano</td>
<td>1830</td>
<td>Romantic</td>
<td></td>
</tr><tr>
<td>G. Schirmer, 1894</td>
<td><a href="../legal.html#cca">Creative Commons Attribution 3.0</a></td>
<td><a href="piece-info.cgi?id=1687">More Information</a></td>
<td>2009/06/23</td>
</tr><tr>
<td>Download: <a href="https://www.mutopiaproject.org/ftp/ChopinFF/O6/mazurka_op6_1/mazurka_op6_1.mid">.mid file</a></td>
</tr>
</table>
</td></tr>
</table>
</body>
</html>
"#;

    #[test]
    fn parses_mutopia_fixture_with_metadata_and_midi_url() {
        let items = parse_mutopia_results(MUTOPIA_FIXTURE).expect("parse fixture");
        assert_eq!(items.len(), 2);

        assert_eq!(items[0].id, "1895");
        assert_eq!(items[0].source_id, "mutopia");
        assert_eq!(items[0].title, "Trois Nouvelles Etudes, No. 1 F Minor");
        assert_eq!(
            items[0].composer_or_artist.as_deref(),
            Some("F. F. Chopin (1810–1849)")
        );
        assert_eq!(items[0].instrument.as_deref(), Some("Piano"));
        assert_eq!(items[0].license.as_deref(), Some("Public Domain"));
        assert_eq!(
            items[0].page_url,
            "https://www.mutopiaproject.org/cgibin/piece-info.cgi?id=1895"
        );
        assert_eq!(
            items[0].download_url.as_deref(),
            Some("https://www.mutopiaproject.org/ftp/ChopinFF/B130/TroisNouvellesEtudes_Chopin_n1/TroisNouvellesEtudes_Chopin_n1.mid")
        );

        assert_eq!(items[1].id, "1687");
        assert_eq!(
            items[1].license.as_deref(),
            Some("Creative Commons Attribution 3.0")
        );
    }

    #[test]
    fn disk_cache_roundtrip_and_ttl() {
        let dir = std::env::temp_dir().join(format!(
            "aurelia_mutopia_test_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let adapter = MutopiaAdapter::new(dir.clone());
        let parsed = parse_mutopia_results(MUTOPIA_FIXTURE).unwrap();

        adapter.store_cached_query("chopin", 1_000_000, &parsed);
        let hit = adapter.lookup_cached_query("chopin", 1_000_500);
        assert!(hit.is_some());
        assert_eq!(hit.unwrap().len(), 2);

        let stale = adapter.lookup_cached_query("chopin", 1_000_000 + CACHE_TTL_MS + 1);
        assert!(stale.is_none());

        // Storing a new query after TTL expires should prune the expired entry & its unreferenced catalog items.
        adapter.store_cached_query("bach", 1_000_000 + CACHE_TTL_MS + 10, &[]);
        let cache = adapter.load_cache();
        assert!(!cache.cached_queries.contains_key("chopin"));
        assert!(cache.catalog.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    #[ignore]
    async fn live_mutopia_search_smoke() {
        let dir = std::env::temp_dir().join("aurelia_mutopia_live_smoke");
        let adapter = MutopiaAdapter::new(dir.clone());
        let client = reqwest::Client::new();
        let items = adapter.search("chopin", 10, &client).await.expect("live search");
        assert!(!items.is_empty());
        assert!(items.iter().all(|i| i.download_url.is_some()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
