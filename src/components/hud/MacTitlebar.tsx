import React from "react";
import { useLibraryStore } from "@/stores/useLibraryStore";
import { useViewStore } from "@/stores/useViewStore";
import { isMac } from "@/types/shortcuts";

/**
 * Transparent macOS overlay titlebar drag region and top-left piece title.
 * Kept at `top-0 h-7` above the floating HUD while the stage canvas remains full-bleed.
 */
export const MacTitlebar: React.FC = () => {
  const viewMode = useViewStore((s) => s.viewMode);
  const activeSong = useLibraryStore((s) => s.activeSong);

  if (!isMac) {
    return null;
  }

  const label =
    viewMode === "song" && activeSong
      ? activeSong.title
      : viewMode === "freeplay"
        ? "Free Play"
        : null;

  return (
    <div
      data-tauri-drag-region
      className="fixed top-0 left-0 right-0 h-7 z-40 flex items-center pl-20 pr-20 select-none pointer-events-auto"
    >
      {label && (
        <span className="pointer-events-none text-[13px] font-semibold tracking-tight text-zinc-200 truncate max-w-[45vw] drop-shadow-[0_1px_2px_rgba(0,0,0,0.85)]">
          {label}
        </span>
      )}
    </div>
  );
};
