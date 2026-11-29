import { create } from "zustand";
import type { Update } from "@tauri-apps/plugin-updater";
import { audioPause, audioStopPreview, isTauri } from "@/services/tauriApi";
import { useToastStore } from "@/components/ui/toast";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "ready-to-restart"
  | "error";

export interface AvailableUpdateMeta {
  version: string;
  date: string | null;
  body: string | null;
}

export interface UpdateState {
  currentVersion: string;
  status: UpdateStatus;
  available: AvailableUpdateMeta | null;
  dismissedVersion: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPct: number | null;
  error: string | null;
  lastCheckedAt: number | null;

  initCurrentVersion: () => Promise<void>;
  checkForUpdates: (opts?: { silent?: boolean }) => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  restartToApply: () => Promise<void>;
  dismissBanner: () => void;
}

const FALLBACK_APP_VERSION = "0.1.2";

// Held outside Zustand state so the Tauri Resource handle is never serialized
// and can be closed cleanly before replacement.
let pendingUpdate: Update | null = null;
let startupCheckTriggered = false;
let versionInitialized = false;

async function closePendingUpdate(): Promise<void> {
  const prev = pendingUpdate;
  pendingUpdate = null;
  if (prev) {
    await prev.close().catch(() => {});
  }
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  currentVersion: FALLBACK_APP_VERSION,
  status: "idle",
  available: null,
  dismissedVersion: null,
  downloadedBytes: 0,
  totalBytes: null,
  progressPct: null,
  error: null,
  lastCheckedAt: null,

  initCurrentVersion: async () => {
    if (versionInitialized || !isTauri) return;
    versionInitialized = true;
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      const version = await getVersion();
      if (version) {
        set({ currentVersion: version });
      }
    } catch {
      // Keep fallback version when app API is unavailable.
    }
  },

  checkForUpdates: async (opts) => {
    const silent = opts?.silent ?? false;
    const { status } = get();
    if (
      status === "checking" ||
      status === "downloading" ||
      status === "installing" ||
      status === "ready-to-restart"
    ) {
      return;
    }

    if (!isTauri) {
      if (!silent) {
        set({
          status: "up-to-date",
          available: null,
          error: null,
          lastCheckedAt: Date.now(),
        });
        useToastStore.getState().showToast({
          id: "updater-status",
          title: "Aurelia is up to date",
          icon: "check",
          durationMs: 2200,
        });
      }
      return;
    }

    set({ status: "checking", error: null });

    try {
      const { check } = await import("@tauri-apps/plugin-updater");
      const update = await check();
      await closePendingUpdate();

      if (update) {
        pendingUpdate = update;
        const prevDismissed = get().dismissedVersion;
        const dismissedVersion =
          prevDismissed && prevDismissed === update.version ? prevDismissed : null;

        set({
          status: "available",
          available: {
            version: update.version,
            date: update.date ?? null,
            body: update.body ?? null,
          },
          dismissedVersion,
          downloadedBytes: 0,
          totalBytes: null,
          progressPct: null,
          error: null,
          lastCheckedAt: Date.now(),
        });
        return;
      }

      set({
        status: "up-to-date",
        available: null,
        error: null,
        lastCheckedAt: Date.now(),
      });

      if (!silent) {
        useToastStore.getState().showToast({
          id: "updater-status",
          title: "Aurelia is up to date",
          icon: "check",
          durationMs: 2200,
        });
      }
    } catch (err) {
      if (silent) {
        set({ status: "idle", error: null });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      set({
        status: "error",
        error: message || "Failed to check for updates",
        lastCheckedAt: Date.now(),
      });
    }
  },

  downloadAndInstall: async () => {
    const { status } = get();
    if (
      !isTauri ||
      !pendingUpdate ||
      status === "downloading" ||
      status === "installing"
    ) {
      return;
    }

    set({
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: null,
      progressPct: null,
      error: null,
    });

    try {
      await pendingUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          const total = event.data.contentLength ?? null;
          set({
            totalBytes: total,
            downloadedBytes: 0,
            progressPct: total && total > 0 ? 0 : null,
          });
        } else if (event.event === "Progress") {
          const downloadedBytes = get().downloadedBytes + event.data.chunkLength;
          const total = get().totalBytes;
          const progressPct =
            total && total > 0
              ? Math.min(100, Math.round((downloadedBytes / total) * 100))
              : null;
          set({ downloadedBytes, progressPct });
        } else if (event.event === "Finished") {
          set({ status: "installing", progressPct: 100 });
          void audioPause().catch(() => {});
          void audioStopPreview().catch(() => {});
        }
      });

      await closePendingUpdate();
      set({ status: "ready-to-restart", progressPct: 100 });
      await get().restartToApply();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        status: "error",
        error: message || "Failed to download update",
      });
    }
  },

  restartToApply: async () => {
    if (!isTauri) return;
    await Promise.allSettled([audioPause(), audioStopPreview()]);
    try {
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        status: "ready-to-restart",
        error: message || "Please restart Aurelia to finish updating",
      });
    }
  },

  dismissBanner: () => {
    const version = get().available?.version ?? null;
    if (version) {
      set({ dismissedVersion: version });
    }
  },
}));

/**
 * Schedules a single non-blocking silent update check ~3s after launch.
 * Module-level guard prevents React StrictMode double-invocation.
 */
export function scheduleStartupUpdateCheck(): void {
  if (startupCheckTriggered || !isTauri) return;
  startupCheckTriggered = true;

  void useUpdateStore.getState().initCurrentVersion();
  window.setTimeout(() => {
    void useUpdateStore.getState().checkForUpdates({ silent: true });
  }, 3000);
}
