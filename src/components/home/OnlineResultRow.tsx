import React, { useEffect, useRef } from "react";
import {
  AlertCircle,
  Check,
  Download,
  ExternalLink,
  Loader2,
  Music,
  Play,
  Square,
} from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { listPreviewManager } from "@/engine/listPreviewDriver";
import { openExternalUrl } from "@/services/tauriApi";
import { onlineItemKey } from "@/stores/useOnlineSearchStore";
import type { CachedPreviewInfo, OnlineMidiResult, OnlineSourceId } from "@/types/online";

function formatDuration(sec: number): string {
  if (!sec || isNaN(sec)) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function sourceBadgeLabel(sourceId: OnlineSourceId, fallback: string): string {
  switch (sourceId) {
    case "bitmidi":
      return "BitMidi";
    case "internet_archive":
      return "Archive";
    case "mutopia":
      return "Mutopia";
    default:
      return fallback;
  }
}

interface OnlineResultRowProps {
  item: OnlineMidiResult;
  cached?: CachedPreviewInfo;
  isLoadingPreview: boolean;
  isPlayingPreview: boolean;
  isSaving: boolean;
  savedPath?: string;
  previewError?: string;
  hasRootFolder: boolean;
  onTogglePreview: (item: OnlineMidiResult) => void;
  onSeekPreview: (item: OnlineMidiResult, targetSec: number, syncAudio: boolean) => void;
  onPreviewEnded: () => void;
  onSave: (item: OnlineMidiResult) => void;
}

export const OnlineResultRow: React.FC<OnlineResultRowProps> = ({
  item,
  cached,
  isLoadingPreview,
  isPlayingPreview,
  isSaving,
  savedPath,
  previewError,
  hasRootFolder,
  onTogglePreview,
  onSeekPreview,
  onPreviewEnded,
  onSave,
}) => {
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const progressFillRef = useRef<HTMLDivElement | null>(null);
  const isDraggingProgressRef = useRef(false);
  const lastAudioSeekMsRef = useRef(0);
  const itemKey = onlineItemKey(item);

  const isPiano =
    item.instrument?.toLowerCase().includes("piano") ||
    item.instrument?.toLowerCase().includes("keyboard");

  useEffect(() => {
    if (!isPlayingPreview || !cached || cached.durationSec <= 0) {
      if (!isDraggingProgressRef.current && progressFillRef.current) {
        progressFillRef.current.style.width = "0%";
      }
      return;
    }

    let rafId: number;
    const updateProgress = () => {
      const session = listPreviewManager.session;
      if (session && session.contentHash === itemKey) {
        const elapsed = (performance.now() - session.startedAtPerfMs) / 1000;
        const currentSec = Math.min(cached.durationSec, Math.max(0, session.startSec + elapsed));
        if (progressFillRef.current && !isDraggingProgressRef.current) {
          const pct = (currentSec / cached.durationSec) * 100;
          progressFillRef.current.style.width = `${pct}%`;
        }
        if (currentSec >= cached.durationSec && !isDraggingProgressRef.current) {
          onPreviewEnded();
          return;
        }
      }
      rafId = requestAnimationFrame(updateProgress);
    };

    rafId = requestAnimationFrame(updateProgress);
    return () => cancelAnimationFrame(rafId);
  }, [isPlayingPreview, cached, itemKey, onPreviewEnded]);

  const seekToClientX = (clientX: number, forceAudioSync: boolean) => {
    if (!progressBarRef.current || !cached || cached.durationSec <= 0) return;
    const rect = progressBarRef.current.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetSec = pct * cached.durationSec;

    if (progressFillRef.current) {
      progressFillRef.current.style.width = `${pct * 100}%`;
    }

    const now = performance.now();
    const shouldSync = forceAudioSync || now - lastAudioSeekMsRef.current >= 120;
    if (shouldSync) {
      lastAudioSeekMsRef.current = now;
    }
    onSeekPreview(item, targetSec, shouldSync);
  };

  const handleProgressPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    isDraggingProgressRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    seekToClientX(e.clientX, true);
  };

  const handleProgressPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingProgressRef.current) return;
    e.stopPropagation();
    seekToClientX(e.clientX, false);
  };

  const handleProgressPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingProgressRef.current) return;
    e.stopPropagation();
    isDraggingProgressRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    seekToClientX(e.clientX, true);
  };

  const saveButton = (
    <button
      type="button"
      disabled={!hasRootFolder || isSaving || Boolean(savedPath)}
      onClick={(e) => {
        e.stopPropagation();
        onSave(item);
      }}
      className={`h-7 px-2.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition-all shrink-0 ${
        savedPath
          ? "bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 cursor-default"
          : !hasRootFolder
          ? "liquid-glass-btn text-zinc-500 opacity-60 cursor-not-allowed"
          : "liquid-glass-accent text-primary hover:brightness-110 cursor-pointer active:scale-95 disabled:opacity-60"
      }`}
    >
      {isSaving ? (
        <>
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>Saving…</span>
        </>
      ) : savedPath ? (
        <>
          <Check className="w-3 h-3" />
          <span>Saved</span>
        </>
      ) : (
        <>
          <Download className="w-3 h-3" />
          <span>Save</span>
        </>
      )}
    </button>
  );

  return (
    <div
      onClick={() => onTogglePreview(item)}
      className={`group relative overflow-hidden flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl liquid-glass-card active:!transform-none cursor-pointer transition-all select-none ${
        isPlayingPreview ? "bg-white/[0.09] border-primary/30" : ""
      }`}
    >
      {/* Left: Play/Stop preview button & title/metadata */}
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTogglePreview(item);
          }}
          aria-label="Preview MIDI"
          className={`w-7 h-7 rounded-lg bg-black/40 border flex items-center justify-center transition-colors shrink-0 cursor-pointer ${
            isPlayingPreview
              ? "border-primary/50 text-primary"
              : "border-white/[0.08] text-zinc-400 group-hover:text-primary"
          }`}
        >
          {isLoadingPreview ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
          ) : isPlayingPreview ? (
            <Square className="w-3 h-3 fill-current" />
          ) : (
            <Play className="w-3.5 h-3.5 ml-0.5 fill-current opacity-75 group-hover:opacity-100" />
          )}
        </button>

        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <h4
              className={`text-xs font-medium truncate transition-colors ${
                isPlayingPreview
                  ? "text-primary"
                  : "text-zinc-100 group-hover:text-primary"
              }`}
            >
              {item.title}
            </h4>
            <span className="px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/[0.08] text-[10px] font-medium text-zinc-300 shrink-0">
              {sourceBadgeLabel(item.sourceId, item.sourceName)}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap text-[11px] text-zinc-400 min-w-0">
            {item.composerOrArtist && (
              <span className="truncate max-w-[200px] text-zinc-300/90">
                {item.composerOrArtist}
              </span>
            )}
            {item.instrument && (
              <span
                className={`px-1.5 py-0 rounded text-[10px] border ${
                  isPiano
                    ? "bg-primary/15 border-primary/30 text-primary"
                    : "bg-white/[0.04] border-white/[0.08] text-zinc-400"
                }`}
              >
                {item.instrument}
              </span>
            )}
            {item.license && (
              <span className="hidden md:inline truncate max-w-[160px] text-[10px] text-zinc-500">
                {item.license}
              </span>
            )}
            {cached ? (
              <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                {formatBytes(cached.fileSizeBytes)}
              </span>
            ) : (
              item.fileSizeBytes != null &&
              item.fileSizeBytes > 0 && (
                <span className="text-[10px] font-mono tabular-nums text-zinc-500">
                  {formatBytes(item.fileSizeBytes)}
                </span>
              )
            )}
            {previewError && (
              <span
                title={previewError}
                className="inline-flex items-center gap-1 text-[10px] text-rose-300 truncate max-w-[260px]"
              >
                <AlertCircle className="w-3 h-3 shrink-0" />
                <span className="truncate">{previewError}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: Enriched post-cache metrics + Source button + Save */}
      <div className="relative z-20 flex items-center gap-3 shrink-0">
        {cached && (
          <div className="hidden sm:flex items-center gap-3 text-xs font-mono tabular-nums text-zinc-400">
            <div className="flex items-center gap-1 text-[11px]">
              <Music className="w-3 h-3 text-zinc-400" />
              <span>{cached.trackCount} trk</span>
            </div>
            <div className="hidden md:block text-[11px]">
              {Math.round(cached.initialBpm)} BPM
            </div>
            <span className="text-zinc-200 text-xs w-11 text-right">
              {formatDuration(cached.durationSec)}
            </span>
          </div>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void openExternalUrl(item.pageUrl);
              }}
              aria-label="Open source page"
              className="w-7 h-7 rounded-lg flex items-center justify-center text-zinc-500 hover:text-zinc-200 hover:bg-white/[0.06] transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">
            <span>Open on {item.sourceName}</span>
          </TooltipContent>
        </Tooltip>

        {!hasRootFolder ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>{saveButton}</span>
            </TooltipTrigger>
            <TooltipContent side="top">
              <span>Select a MIDI folder first to save</span>
            </TooltipContent>
          </Tooltip>
        ) : (
          saveButton
        )}
      </div>

      {/* Interactive Scrub Progress Bar along bottom edge (available once cached) */}
      {cached && cached.durationSec > 0 && (
        <div
          ref={progressBarRef}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={handleProgressPointerDown}
          onPointerMove={handleProgressPointerMove}
          onPointerUp={handleProgressPointerUp}
          onPointerCancel={handleProgressPointerUp}
          className={`group/prog absolute bottom-0 left-0 right-0 h-3 flex items-end cursor-pointer transition-opacity duration-150 z-10 ${
            isPlayingPreview ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
          aria-label="Preview progress"
        >
          <div className="w-full h-[3px] group-hover/prog:h-[5px] bg-black/50 transition-all duration-150 overflow-hidden">
            <div
              ref={progressFillRef}
              className="h-full bg-primary shadow-[0_0_8px_var(--theme-color,#f5c26b)]"
              style={{ width: "0%" }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
