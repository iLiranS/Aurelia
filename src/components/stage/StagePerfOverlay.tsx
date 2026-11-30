import React, { Suspense, useEffect, useState } from "react";

const PERF_STORAGE_KEY = "aurelia.dev.perf";

const LazyPerf = React.lazy(() =>
  import("r3f-perf").then((mod) => ({ default: mod.Perf }))
);

function readInitialPerfEnabled(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get("perf") === "1") return true;
  if (params.get("perf") === "0") return false;
  try {
    return window.localStorage.getItem(PERF_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/**
 * Dev-only R3F performance overlay (`r3f-perf`).
 *
 * - Stripped from production builds when guarded by `import.meta.env.DEV`.
 * - Lazy-loaded only when enabled so it consumes zero memory while disabled.
 * - Toggle in dev with `Ctrl+Shift+P` or `?perf=1`.
 */
export function StagePerfOverlay() {
  const [enabled, setEnabled] = useState<boolean>(readInitialPerfEnabled);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey || e.code !== "KeyP") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setEnabled((prev) => {
        const next = !prev;
        try {
          window.localStorage.setItem(PERF_STORAGE_KEY, String(next));
        } catch {
          // Ignore storage errors in restricted contexts
        }
        return next;
      });
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  if (!import.meta.env.DEV || !enabled) return null;

  return (
    <Suspense fallback={null}>
      <LazyPerf
        position="top-left"
        style={{ top: 70, left: 12 }}
        minimal={false}
        logsPerSecond={2}
      />
    </Suspense>
  );
}
