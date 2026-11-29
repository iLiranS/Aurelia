export type OnlineSourceId = "mutopia" | "internet_archive" | "bitmidi";

export interface OnlineSourceInfo {
  id: OnlineSourceId;
  displayName: string;
  description: string;
}

export interface OnlineMidiResult {
  id: string;
  sourceId: OnlineSourceId;
  sourceName: string;
  title: string;
  pageUrl: string;
  downloadUrl: string | null;
  composerOrArtist: string | null;
  instrument: string | null;
  fileSizeBytes: number | null;
  popularity: number | null;
  license: string | null;
  rankScore: number;
}

export interface OnlineSourceStatus {
  sourceId: OnlineSourceId;
  sourceName: string;
  ok: boolean;
  resultCount: number;
  error: string | null;
  elapsedMs: number;
}

export interface OnlineSearchResponse {
  searchId: number;
  query: string;
  results: OnlineMidiResult[];
  sourceStatuses: OnlineSourceStatus[];
}

export interface CachedPreviewInfo {
  cacheKey: string;
  filePath: string;
  fileSizeBytes: number;
  durationSec: number;
  initialBpm: number;
  trackCount: number;
  noteCount: number;
  peakStartSec: number;
}

export interface SavedOnlineMidiResult {
  filePath: string;
  relativePath: string;
  filename: string;
  contentHash: string;
}
