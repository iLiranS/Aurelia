pub mod bitmidi;
pub mod internet_archive;
pub mod mutopia;

use std::path::PathBuf;
use std::sync::Arc;

use async_trait::async_trait;

use crate::online::types::{OnlineMidiResult, OnlineSourceInfo, SourceError};

#[async_trait]
pub trait MidiSourceAdapter: Send + Sync {
    fn info(&self) -> OnlineSourceInfo;

    async fn search(
        &self,
        query: &str,
        limit: usize,
        client: &reqwest::Client,
    ) -> Result<Vec<OnlineMidiResult>, SourceError>;

    /// Lazily resolves a direct downloadable .mid URL when `item.download_url` is None.
    async fn resolve_download_url(
        &self,
        item: &OnlineMidiResult,
        client: &reqwest::Client,
    ) -> Result<String, SourceError>;
}

pub fn default_adapters(cache_dir: PathBuf) -> Vec<Arc<dyn MidiSourceAdapter>> {
    vec![
        Arc::new(bitmidi::BitMidiAdapter::new()),
        Arc::new(internet_archive::InternetArchiveAdapter::new()),
        Arc::new(mutopia::MutopiaAdapter::new(cache_dir)),
    ]
}
