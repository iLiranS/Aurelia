import React from "react";
import { ArrowDownToLine, Loader2, RotateCcw, X } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useUpdateStore } from "@/stores/useUpdateStore";

function truncateNotes(body: string | null): string | null {
  if (!body) return null;
  const trimmed = body.trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.length > 140 ? `${trimmed.slice(0, 137)}...` : trimmed;
}

export const UpdateActionButton: React.FC = () => {
  const status = useUpdateStore((s) => s.status);
  const available = useUpdateStore((s) => s.available);
  const dismissedVersion = useUpdateStore((s) => s.dismissedVersion);
  const progressPct = useUpdateStore((s) => s.progressPct);
  const restartToApply = useUpdateStore((s) => s.restartToApply);
  const dismissBanner = useUpdateStore((s) => s.dismissBanner);
  const openAvailableReleaseNotes = useUpdateStore(
    (s) => s.openAvailableReleaseNotes
  );

  const isActiveTransfer =
    status === "downloading" ||
    status === "installing" ||
    status === "ready-to-restart";

  if (!isActiveTransfer) {
    if (status !== "available" || !available) return null;
    if (dismissedVersion === available.version) return null;
  }

  if (status === "downloading") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <div
            role="status"
            aria-label="Downloading update"
            className="relative h-7 px-2.5 rounded-lg liquid-glass-accent overflow-hidden flex items-center gap-1.5 text-xs text-primary shadow-sm select-none"
          >
            <span
              aria-hidden="true"
              className="absolute inset-y-0 left-0 bg-primary/25 transition-[width] duration-150 ease-out pointer-events-none"
              style={{ width: `${progressPct ?? 0}%` }}
            />
            <Loader2 className="relative z-10 w-3.5 h-3.5 animate-spin shrink-0" />
            <span className="relative z-10 font-mono font-medium tabular-nums whitespace-nowrap">
              {progressPct !== null ? `${progressPct}%` : "Downloading…"}
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          <span>
            Downloading Aurelia v{available?.version ?? "update"}
            {progressPct !== null ? ` (${progressPct}%)` : ""}
          </span>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (status === "installing") {
    return (
      <div
        role="status"
        aria-label="Installing update"
        className="h-7 px-2.5 rounded-lg liquid-glass-accent flex items-center gap-1.5 text-xs text-primary shadow-sm select-none"
      >
        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        <span className="font-medium whitespace-nowrap">Installing…</span>
      </div>
    );
  }

  if (status === "ready-to-restart") {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => void restartToApply()}
            className="h-7 px-2.5 rounded-lg liquid-glass-accent flex items-center gap-1.5 text-xs text-primary hover:text-white transition-all cursor-pointer shadow-sm active:scale-95"
            aria-label="Restart to finish update"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span className="font-medium whitespace-nowrap">Restart</span>
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end">
          <span>Restart Aurelia to apply v{available?.version ?? "update"}</span>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (!available) return null;
  const notesPreview = truncateNotes(available.body);

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className="h-7 rounded-lg liquid-glass-accent flex items-center text-xs text-primary shadow-sm overflow-hidden">
          <button
            type="button"
            onClick={openAvailableReleaseNotes}
            className="h-full pl-2.5 pr-1.5 flex items-center gap-1.5 hover:text-white transition-colors cursor-pointer"
            aria-label={`View release notes and update to Aurelia v${available.version}`}
          >
            <ArrowDownToLine className="w-3.5 h-3.5 shrink-0" />
            <span className="font-medium whitespace-nowrap">
              Update v{available.version}
            </span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              dismissBanner();
            }}
            className="h-full px-1.5 flex items-center justify-center text-primary/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            aria-label="Dismiss update notification"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="max-w-xs">
        <div className="space-y-0.5">
          <div className="font-medium text-zinc-100">
            Update available: v{available.version} · Click for release notes
          </div>
          {notesPreview && (
            <p className="text-[11px] text-zinc-400 leading-snug">
              {notesPreview}
            </p>
          )}
        </div>
      </TooltipContent>
    </Tooltip>
  );
};
