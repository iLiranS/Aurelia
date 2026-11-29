import { create } from "zustand";
import { useToastStore } from "@/components/ui/toast";
import { getCachedPreviewNotes } from "@/engine/previewCache";
import { listPreviewManager } from "@/engine/listPreviewDriver";
import {
  audioStartPreview,
  audioStopPreview,
  onlineCancelSearch,
  onlineListSources,
  onlinePreparePreview,
  onlineSaveToLibrary,
  onlineSearch,
} from "@/services/tauriApi";
import type {
  CachedPreviewInfo,
  OnlineMidiResult,
  OnlineSourceId,
  OnlineSourceInfo,
  OnlineSourceStatus,
} from "@/types/online";

export function onlineItemKey(item: Pick<OnlineMidiResult, "sourceId" | "id">): string {
  return `${item.sourceId}:${item.id}`;
}

interface OnlineSearchState {
  sources: OnlineSourceInfo[];
  selectedSource: OnlineSourceId | "all";
  isSearching: boolean;
  lastSearchedQuery: string | null;
  lastSearchedSource: OnlineSourceId | "all" | null;
  results: OnlineMidiResult[];
  sourceStatuses: OnlineSourceStatus[];
  searchError: string | null;
  cachedPreviews: Record<string, CachedPreviewInfo>;
  loadingPreviewKey: string | null;
  playingPreviewKey: string | null;
  previewErrors: Record<string, string>;
  savingKeys: Record<string, boolean>;
  savedKeys: Record<string, string>;

  loadSources: () => Promise<void>;
  setSelectedSource: (source: OnlineSourceId | "all") => void;
  runSearch: (query: string) => Promise<void>;
  togglePreview: (item: OnlineMidiResult) => Promise<void>;
  seekPreview: (
    item: OnlineMidiResult,
    targetSec: number,
    syncAudio: boolean
  ) => Promise<void>;
  stopPreview: () => Promise<void>;
  saveItem: (item: OnlineMidiResult, targetFolderRelative: string) => Promise<void>;
  resetSearch: () => void;
}

let latestSearchSeq = 0;
let latestSearchId = 0;
let previewSessionSeq = 0;

export const useOnlineSearchStore = create<OnlineSearchState>((set, get) => ({
  sources: [],
  selectedSource: "all",
  isSearching: false,
  lastSearchedQuery: null,
  lastSearchedSource: null,
  results: [],
  sourceStatuses: [],
  searchError: null,
  cachedPreviews: {},
  loadingPreviewKey: null,
  playingPreviewKey: null,
  previewErrors: {},
  savingKeys: {},
  savedKeys: {},

  loadSources: async () => {
    if (get().sources.length > 0) return;
    try {
      const sources = await onlineListSources();
      if (sources.length > 0) {
        set({ sources });
      }
    } catch {
      // Ignore if called outside Tauri
    }
  },

  setSelectedSource: (selectedSource) => set({ selectedSource }),

  runSearch: async (rawQuery) => {
    const query = rawQuery.trim();
    if (query.length < 2) {
      set({ searchError: "Enter at least 2 characters to search online." });
      return;
    }

    const mySeq = ++latestSearchSeq;
    const sourceFilter = get().selectedSource;

    await get().stopPreview();

    set({
      isSearching: true,
      searchError: null,
      lastSearchedQuery: query,
      lastSearchedSource: sourceFilter,
    });

    try {
      const response = await onlineSearch(query, sourceFilter);
      if (mySeq !== latestSearchSeq) return;
      if (response.searchId > 0 && response.searchId < latestSearchId) return;
      latestSearchId = Math.max(latestSearchId, response.searchId);

      set({
        isSearching: false,
        results: response.results,
        sourceStatuses: response.sourceStatuses,
        searchError: null,
      });
    } catch (err) {
      if (mySeq !== latestSearchSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("cancel")) {
        set({ isSearching: false });
        return;
      }
      set({
        isSearching: false,
        results: [],
        sourceStatuses: [],
        searchError: msg,
      });
    }
  },

  togglePreview: async (item) => {
    const key = onlineItemKey(item);
    const { playingPreviewKey, loadingPreviewKey } = get();

    if (playingPreviewKey === key) {
      await get().stopPreview();
      return;
    }
    if (loadingPreviewKey === key) {
      return;
    }

    const mySession = ++previewSessionSeq;
    listPreviewManager.stop();
    await audioStopPreview().catch(() => {});

    set((state) => {
      const nextErrors = { ...state.previewErrors };
      delete nextErrors[key];
      return {
        loadingPreviewKey: key,
        playingPreviewKey: null,
        previewErrors: nextErrors,
      };
    });

    try {
      const cached = await onlinePreparePreview(item);
      if (previewSessionSeq !== mySession) return;

      set((state) => ({
        cachedPreviews: { ...state.cachedPreviews, [key]: cached },
      }));

      const notes = await getCachedPreviewNotes(cached.filePath).catch(() => []);
      if (previewSessionSeq !== mySession) return;

      await audioStartPreview(cached.filePath, cached.peakStartSec, 0.45);
      if (previewSessionSeq !== mySession) {
        await audioStopPreview().catch(() => {});
        return;
      }

      listPreviewManager.start(
        key,
        notes,
        cached.peakStartSec,
        cached.durationSec
      );

      set({
        loadingPreviewKey: null,
        playingPreviewKey: key,
      });
    } catch (err) {
      if (previewSessionSeq !== mySession) return;
      const msg = err instanceof Error ? err.message : String(err);
      set((state) => ({
        loadingPreviewKey: null,
        playingPreviewKey: null,
        previewErrors: { ...state.previewErrors, [key]: msg },
      }));
    }
  },

  seekPreview: async (item, targetSec, syncAudio) => {
    const key = onlineItemKey(item);
    const existingCached = get().cachedPreviews[key];
    if (!existingCached || existingCached.durationSec <= 0) return;

    const mySession = ++previewSessionSeq;
    const isAlreadyPlayingThis = get().playingPreviewKey === key;

    try {
      let cached = existingCached;
      if (!isAlreadyPlayingThis) {
        listPreviewManager.stop();
        await audioStopPreview().catch(() => {});
        set((state) => {
          const nextErrors = { ...state.previewErrors };
          delete nextErrors[key];
          return {
            loadingPreviewKey: key,
            playingPreviewKey: null,
            previewErrors: nextErrors,
          };
        });

        cached = await onlinePreparePreview(item);
        if (previewSessionSeq !== mySession) return;
        set((state) => ({
          cachedPreviews: { ...state.cachedPreviews, [key]: cached },
        }));
      }

      const clampedSec = Math.max(0, Math.min(cached.durationSec, targetSec));
      const notes = await getCachedPreviewNotes(cached.filePath).catch(() => []);
      if (previewSessionSeq !== mySession) return;

      if (syncAudio) {
        await audioStartPreview(cached.filePath, clampedSec, 0.45);
        if (previewSessionSeq !== mySession) {
          await audioStopPreview().catch(() => {});
          return;
        }
      }

      listPreviewManager.start(key, notes, clampedSec, cached.durationSec);
      set({
        loadingPreviewKey: null,
        playingPreviewKey: key,
      });
    } catch (err) {
      if (previewSessionSeq !== mySession) return;
      const msg = err instanceof Error ? err.message : String(err);
      listPreviewManager.stop();
      set((state) => ({
        loadingPreviewKey: null,
        playingPreviewKey: null,
        previewErrors: { ...state.previewErrors, [key]: msg },
      }));
    }
  },

  stopPreview: async () => {
    previewSessionSeq++;
    listPreviewManager.stop();
    const hadActive =
      get().playingPreviewKey !== null || get().loadingPreviewKey !== null;
    if (hadActive) {
      set({ playingPreviewKey: null, loadingPreviewKey: null });
    }
    await audioStopPreview().catch(() => {});
  },

  saveItem: async (item, targetFolderRelative) => {
    const key = onlineItemKey(item);
    if (get().savingKeys[key]) return;

    set((state) => {
      const nextErrors = { ...state.previewErrors };
      delete nextErrors[key];
      return {
        savingKeys: { ...state.savingKeys, [key]: true },
        previewErrors: nextErrors,
      };
    });

    try {
      const saved = await onlineSaveToLibrary(item, targetFolderRelative);
      set((state) => {
        const nextSaving = { ...state.savingKeys };
        delete nextSaving[key];
        return {
          savingKeys: nextSaving,
          savedKeys: { ...state.savedKeys, [key]: saved.relativePath },
        };
      });

      useToastStore.getState().showToast({
        id: `online-saved-${key}`,
        title: "Saved to Library",
        description: saved.filename,
        durationMs: 2400,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set((state) => {
        const nextSaving = { ...state.savingKeys };
        delete nextSaving[key];
        return {
          savingKeys: nextSaving,
          previewErrors: { ...state.previewErrors, [key]: msg },
        };
      });

      useToastStore.getState().showToast({
        id: `online-save-error-${key}`,
        title: "Failed to Save MIDI",
        description: msg,
        durationMs: 3200,
      });
    }
  },

  resetSearch: () => {
    latestSearchSeq++;
    previewSessionSeq++;
    listPreviewManager.stop();
    onlineCancelSearch().catch(() => {});
    audioStopPreview().catch(() => {});
    set({
      isSearching: false,
      lastSearchedQuery: null,
      lastSearchedSource: null,
      results: [],
      sourceStatuses: [],
      searchError: null,
      loadingPreviewKey: null,
      playingPreviewKey: null,
    });
  },
}));
