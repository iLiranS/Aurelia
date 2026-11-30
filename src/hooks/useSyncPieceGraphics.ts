import { useEffect } from "react";
import { useLibraryStore } from "@/stores/useLibraryStore";
import { useThemeStore } from "@/stores/useThemeStore";
import { useViewStore } from "@/stores/useViewStore";

export function useSyncPieceGraphics(): void {
  const viewMode = useViewStore((s) => s.viewMode);
  const activeSongHash = useLibraryStore((s) => s.activeSong?.contentHash ?? null);
  const graphicsJson = useLibraryStore(
    (s) => s.activeSongSettings?.graphicsJson ?? null
  );

  useEffect(() => {
    if (viewMode === "song" && activeSongHash) {
      useThemeStore
        .getState()
        .syncPieceGraphicsContext(activeSongHash, graphicsJson);
    } else {
      useThemeStore.getState().syncPieceGraphicsContext(null, null);
    }
  }, [viewMode, activeSongHash, graphicsJson]);

  useEffect(() => {
    const flush = () => {
      useThemeStore.getState().flushPieceGraphicsSave();
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, []);
}
