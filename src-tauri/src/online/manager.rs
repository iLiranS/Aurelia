use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

use crate::online::ranking::rank_and_dedupe;
use crate::online::sources::MidiSourceAdapter;
use crate::online::types::{
    OnlineMidiResult, OnlineSearchResponse, OnlineSourceInfo, OnlineSourceStatus, SourceError,
};

const DEFAULT_SOURCE_TIMEOUT: Duration = Duration::from_secs(7);
const USER_AGENT: &str = "Aurelia/0.1.0 (Desktop MIDI Visualizer)";

pub struct OnlineSearchManager {
    client: reqwest::Client,
    adapters: Vec<Arc<dyn MidiSourceAdapter>>,
    search_seq: AtomicU64,
    active_token: Mutex<Option<CancellationToken>>,
    per_source_timeout: Duration,
}

impl OnlineSearchManager {
    pub fn new(adapters: Vec<Arc<dyn MidiSourceAdapter>>) -> Result<Self, String> {
        Self::with_timeout(adapters, DEFAULT_SOURCE_TIMEOUT)
    }

    pub fn with_timeout(
        adapters: Vec<Arc<dyn MidiSourceAdapter>>,
        per_source_timeout: Duration,
    ) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("Failed to build HTTP client: {e}"))?;

        Ok(Self {
            client,
            adapters,
            search_seq: AtomicU64::new(0),
            active_token: Mutex::new(None),
            per_source_timeout,
        })
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    pub fn list_sources(&self) -> Vec<OnlineSourceInfo> {
        self.adapters.iter().map(|a| a.info()).collect()
    }

    pub fn cancel_active_search(&self) {
        let mut guard = self.active_token.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(token) = guard.take() {
            token.cancel();
        }
    }

    pub async fn search(
        &self,
        query: &str,
        source_filter: Option<&str>,
        per_source_limit: usize,
    ) -> Result<OnlineSearchResponse, String> {
        let trimmed = query.trim();
        if trimmed.chars().count() < 2 {
            let seq = self.search_seq.load(Ordering::Relaxed);
            return Ok(OnlineSearchResponse {
                search_id: seq,
                query: trimmed.to_string(),
                results: Vec::new(),
                source_statuses: Vec::new(),
            });
        }

        let search_id = self.search_seq.fetch_add(1, Ordering::SeqCst) + 1;
        let token = CancellationToken::new();
        {
            let mut guard = self.active_token.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(prev) = guard.take() {
                prev.cancel();
            }
            *guard = Some(token.clone());
        }

        let normalized_filter = source_filter
            .map(str::trim)
            .filter(|f| !f.is_empty() && !f.eq_ignore_ascii_case("all"));

        let selected_adapters: Vec<Arc<dyn MidiSourceAdapter>> = self
            .adapters
            .iter()
            .filter(|adapter| match normalized_filter {
                Some(filter_id) => adapter.info().id == filter_id,
                None => true,
            })
            .cloned()
            .collect();

        let mut join_set = JoinSet::new();
        let query_owned = trimmed.to_string();
        let timeout = self.per_source_timeout;

        for adapter in selected_adapters {
            let client = self.client.clone();
            let q = query_owned.clone();
            let task_token = token.clone();
            join_set.spawn(async move {
                let info = adapter.info();
                let started = Instant::now();
                let outcome = tokio::select! {
                    _ = task_token.cancelled() => Err(SourceError::Cancelled),
                    res = tokio::time::timeout(timeout, adapter.search(&q, per_source_limit, &client)) => {
                        match res {
                            Ok(inner) => inner,
                            Err(_) => Err(SourceError::Timeout),
                        }
                    }
                };
                let elapsed_ms = started.elapsed().as_millis() as u64;
                (info, elapsed_ms, outcome)
            });
        }

        let mut all_results: Vec<OnlineMidiResult> = Vec::new();
        let mut source_statuses: Vec<OnlineSourceStatus> = Vec::new();

        while let Some(joined) = join_set.join_next().await {
            if token.is_cancelled() {
                join_set.abort_all();
                return Err("Search cancelled".to_string());
            }

            match joined {
                Ok((info, elapsed_ms, Ok(items))) => {
                    let count = items.len();
                    all_results.extend(items);
                    source_statuses.push(OnlineSourceStatus {
                        source_id: info.id,
                        source_name: info.display_name,
                        ok: true,
                        result_count: count,
                        error: None,
                        elapsed_ms,
                    });
                }
                Ok((info, elapsed_ms, Err(SourceError::Cancelled))) => {
                    join_set.abort_all();
                    let _ = (info, elapsed_ms);
                    return Err("Search cancelled".to_string());
                }
                Ok((info, elapsed_ms, Err(err))) => {
                    source_statuses.push(OnlineSourceStatus {
                        source_id: info.id,
                        source_name: info.display_name,
                        ok: false,
                        result_count: 0,
                        error: Some(err.to_string()),
                        elapsed_ms,
                    });
                }
                Err(join_err) => {
                    source_statuses.push(OnlineSourceStatus {
                        source_id: "unknown".to_string(),
                        source_name: "Unknown".to_string(),
                        ok: false,
                        result_count: 0,
                        error: Some(format!("Task failed: {join_err}")),
                        elapsed_ms: 0,
                    });
                }
            }
        }

        if token.is_cancelled() {
            return Err("Search cancelled".to_string());
        }

        // Clear active_token if it still belongs to this search
        {
            let mut guard = self.active_token.lock().unwrap_or_else(|e| e.into_inner());
            if self.search_seq.load(Ordering::SeqCst) == search_id {
                *guard = None;
            }
        }

        source_statuses.sort_by(|a, b| a.source_id.cmp(&b.source_id));
        let ranked = rank_and_dedupe(trimmed, all_results);

        Ok(OnlineSearchResponse {
            search_id,
            query: trimmed.to_string(),
            results: ranked,
            source_statuses,
        })
    }

    pub async fn resolve_download_url(&self, item: &OnlineMidiResult) -> Result<String, SourceError> {
        if let Some(url) = item
            .download_url
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
        {
            return Ok(url.to_string());
        }

        let adapter = self
            .adapters
            .iter()
            .find(|a| a.info().id == item.source_id)
            .ok_or_else(|| SourceError::NotFound(format!("Unknown source: {}", item.source_id)))?;

        adapter.resolve_download_url(item, &self.client).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use async_trait::async_trait;

    struct MockAdapter {
        id: &'static str,
        name: &'static str,
        delay: Duration,
        mode: MockMode,
    }

    enum MockMode {
        Success,
        Fail,
    }

    #[async_trait]
    impl MidiSourceAdapter for MockAdapter {
        fn info(&self) -> OnlineSourceInfo {
            OnlineSourceInfo {
                id: self.id.to_string(),
                display_name: self.name.to_string(),
                description: format!("Mock {}", self.name),
            }
        }

        async fn search(
            &self,
            query: &str,
            _limit: usize,
            _client: &reqwest::Client,
        ) -> Result<Vec<OnlineMidiResult>, SourceError> {
            if !self.delay.is_zero() {
                tokio::time::sleep(self.delay).await;
            }
            match self.mode {
                MockMode::Success => Ok(vec![OnlineMidiResult {
                    id: format!("{}-1", self.id),
                    source_id: self.id.to_string(),
                    source_name: self.name.to_string(),
                    title: query.to_string(),
                    page_url: format!("https://example.com/{}", self.id),
                    download_url: Some(format!("https://example.com/{}/track.mid", self.id)),
                    composer_or_artist: Some("Test Composer".to_string()),
                    instrument: Some("Piano".to_string()),
                    file_size_bytes: Some(4096),
                    popularity: Some(100),
                    license: None,
                    rank_score: 0.0,
                }]),
                MockMode::Fail => Err(SourceError::Network("simulated 503".to_string())),
            }
        }

        async fn resolve_download_url(
            &self,
            item: &OnlineMidiResult,
            _client: &reqwest::Client,
        ) -> Result<String, SourceError> {
            Ok(format!("https://resolved.example.com/{}.mid", item.id))
        }
    }

    #[tokio::test]
    async fn partial_failure_and_timeout_isolation() {
        let adapters: Vec<Arc<dyn MidiSourceAdapter>> = vec![
            Arc::new(MockAdapter {
                id: "fast",
                name: "Fast Source",
                delay: Duration::from_millis(5),
                mode: MockMode::Success,
            }),
            Arc::new(MockAdapter {
                id: "failing",
                name: "Failing Source",
                delay: Duration::from_millis(5),
                mode: MockMode::Fail,
            }),
            Arc::new(MockAdapter {
                id: "slow",
                name: "Slow Source",
                delay: Duration::from_millis(250),
                mode: MockMode::Success,
            }),
        ];

        let mgr = OnlineSearchManager::with_timeout(adapters, Duration::from_millis(60))
            .expect("manager build");
        let resp = mgr.search("Moonlight Sonata", None, 20).await.expect("search ok");

        assert_eq!(resp.results.len(), 1);
        assert_eq!(resp.results[0].source_id, "fast");
        assert_eq!(resp.source_statuses.len(), 3);

        let fast_status = resp
            .source_statuses
            .iter()
            .find(|s| s.source_id == "fast")
            .unwrap();
        assert!(fast_status.ok);
        assert_eq!(fast_status.result_count, 1);

        let fail_status = resp
            .source_statuses
            .iter()
            .find(|s| s.source_id == "failing")
            .unwrap();
        assert!(!fail_status.ok);
        assert!(fail_status.error.as_deref().unwrap().contains("simulated 503"));

        let slow_status = resp
            .source_statuses
            .iter()
            .find(|s| s.source_id == "slow")
            .unwrap();
        assert!(!slow_status.ok);
        assert_eq!(slow_status.error.as_deref(), Some("Request timed out"));
    }

    #[tokio::test]
    async fn cancel_active_search_aborts_in_flight() {
        let adapters: Vec<Arc<dyn MidiSourceAdapter>> = vec![Arc::new(MockAdapter {
            id: "slow",
            name: "Slow Source",
            delay: Duration::from_secs(5),
            mode: MockMode::Success,
        })];

        let mgr = Arc::new(
            OnlineSearchManager::with_timeout(adapters, Duration::from_secs(10))
                .expect("manager build"),
        );

        let mgr_clone = mgr.clone();
        let handle = tokio::spawn(async move { mgr_clone.search("Chopin Nocturne", None, 20).await });

        tokio::time::sleep(Duration::from_millis(25)).await;
        mgr.cancel_active_search();

        let res = handle.await.expect("join search task");
        assert_eq!(res.err().as_deref(), Some("Search cancelled"));
    }

    #[tokio::test]
    async fn short_query_skips_adapters() {
        let adapters: Vec<Arc<dyn MidiSourceAdapter>> = vec![Arc::new(MockAdapter {
            id: "failing",
            name: "Failing Source",
            delay: Duration::ZERO,
            mode: MockMode::Fail,
        })];

        let mgr = OnlineSearchManager::new(adapters).expect("manager build");
        let resp = mgr.search(" a ", None, 10).await.expect("short query ok");
        assert!(resp.results.is_empty());
        assert!(resp.source_statuses.is_empty());
    }
}
