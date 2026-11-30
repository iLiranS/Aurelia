import React, { useMemo, useRef, useState } from "react";
import { usePlaybackStore, cancelCountIn } from "@/stores/usePlaybackStore";
import { useLibraryStore } from "@/stores/useLibraryStore";
import { useThemeStore } from "@/stores/useThemeStore";
import { playbackClock } from "@/engine/playbackClock";
import { audioPause, audioPlay, audioSeek } from "@/services/tauriApi";

const TICK_COUNT = 88;

function formatSec(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const s = Math.floor(clamped % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getMeasureNumberAtSec(measureTimesSec: number[] | undefined, sec: number): number | null {
  if (!measureTimesSec || measureTimesSec.length === 0) return null;
  let lo = 0;
  let hi = measureTimesSec.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (measureTimesSec[mid] <= sec + 0.02) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans + 1;
}

interface DensityTick {
  heightPct: number; // 18..100
  hand: "left" | "right" | "neutral";
  hasNotes: boolean;
}

export const TimelineScrubber: React.FC = () => {
  const activeSong = useLibraryStore((s) => s.activeSong);

  const durationSec = usePlaybackStore((s) => s.durationSec);
  const displayTimeSec = usePlaybackStore((s) => s.displayTimeSec);
  const setDisplayTimeSec = usePlaybackStore((s) => s.setDisplayTimeSec);

  const leftHandActive = usePlaybackStore((s) => s.leftHandActive);
  const rightHandActive = usePlaybackStore((s) => s.rightHandActive);
  const trackHands = usePlaybackStore((s) => s.trackHands);
  const useSplitPoint = usePlaybackStore((s) => s.useSplitPoint);
  const splitPointMidi = usePlaybackStore((s) => s.splitPointMidi);

  const loopEnabled = usePlaybackStore((s) => s.loopEnabled);
  const loopStartSec = usePlaybackStore((s) => s.loopStartSec);
  const loopEndSec = usePlaybackStore((s) => s.loopEndSec);
  const setLoopPoints = usePlaybackStore((s) => s.setLoopPoints);

  const leftHandColor = useThemeStore((s) => s.leftHandColor);
  const rightHandColor = useThemeStore((s) => s.rightHandColor);

  const trackRef = useRef<HTMLDivElement>(null);
  const isDraggingBarRef = useRef(false);
  const dragWasPlayingRef = useRef(false);
  const dragTargetSecRef = useRef(0);
  const isDraggingARef = useRef(false);
  const isDraggingBRef = useRef(false);

  const [isHovered, setIsHovered] = useState(false);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [activeDrag, setActiveDrag] = useState<"bar" | "A" | "B" | null>(null);

  const isExpanded = isHovered || activeDrag !== null;

  // Compute crisp upward-growing ruler/density ticks (reference style)
  const ticks = useMemo<DensityTick[]>(() => {
    if (!activeSong || activeSong.notes.length === 0 || durationSec <= 0) {
      return Array.from({ length: TICK_COUNT }, (_, i) => ({
        heightPct: i % 4 === 0 ? 45 : 22,
        hand: "neutral",
        hasNotes: false,
      }));
    }

    const leftCounts = new Float32Array(TICK_COUNT);
    const rightCounts = new Float32Array(TICK_COUNT);

    const trackDefaultMap = new Map<number, string>();
    for (const t of activeSong.tracks) {
      trackDefaultMap.set(t.trackIndex, t.defaultHand);
    }

    for (let i = 0; i < activeSong.notes.length; i++) {
      const n = activeSong.notes[i];
      const idx = Math.min(
        TICK_COUNT - 1,
        Math.max(0, Math.floor((n.startSec / durationSec) * TICK_COUNT))
      );

      let hand: "left" | "right" | "none" = n.defaultHand;
      if (useSplitPoint) {
        hand = n.midi < splitPointMidi ? "left" : "right";
      } else {
        const role = trackHands[n.trackIndex] ?? trackDefaultMap.get(n.trackIndex) ?? n.defaultHand;
        if (role === "none") {
          hand = "none";
        } else if (role === "both") {
          hand = n.midi < splitPointMidi ? "left" : "right";
        } else if (role === "left" || role === "right") {
          hand = role;
        }
      }

      if (hand === "left") {
        leftCounts[idx] += 1;
      } else if (hand === "right") {
        rightCounts[idx] += 1;
      }
    }

    let maxTotal = 1;
    for (let i = 0; i < TICK_COUNT; i++) {
      const total = leftCounts[i] + rightCounts[i];
      if (total > maxTotal) maxTotal = total;
    }

    const result: DensityTick[] = new Array(TICK_COUNT);
    for (let i = 0; i < TICK_COUNT; i++) {
      const l = leftCounts[i];
      const r = rightCounts[i];
      const total = l + r;
      if (total === 0) {
        result[i] = {
          heightPct: i % 4 === 0 ? 32 : 18,
          hand: "neutral",
          hasNotes: false,
        };
      } else {
        // Expressive contrast so phrase peaks stand out like studio ruler needles
        const norm = Math.pow(total / maxTotal, 0.72);
        const heightPct = Math.round(26 + norm * 74);
        const hand: "left" | "right" = r >= l ? "right" : "left";
        result[i] = { heightPct, hand, hasNotes: true };
      }
    }
    return result;
  }, [activeSong, durationSec, trackHands, useSplitPoint, splitPointMidi]);

  const computePctFromClientX = (clientX: number): number => {
    if (!trackRef.current) return 0;
    const rect = trackRef.current.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  // Update visual scrub position locally (no audio IPC spam while dragging)
  const scrubToClientX = (clientX: number) => {
    if (durationSec <= 0) return;
    cancelCountIn();
    const pct = computePctFromClientX(clientX);
    const targetSec = pct * durationSec;

    dragTargetSecRef.current = targetSec;
    setHoverPct(pct * 100);
    setDisplayTimeSec(targetSec);
    playbackClock.seekLocal(targetSec);
  };

  const handleBarPointerDown = (e: React.PointerEvent) => {
    if (isDraggingARef.current || isDraggingBRef.current) return;
    isDraggingBarRef.current = true;
    setActiveDrag("bar");
    dragWasPlayingRef.current = usePlaybackStore.getState().isPlaying;
    playbackClock.setScrubbing(true);
    if (dragWasPlayingRef.current) {
      audioPause().catch(() => {});
    }
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    scrubToClientX(e.clientX);
  };

  const handleBarPointerMove = (e: React.PointerEvent) => {
    if (durationSec > 0 && !isDraggingARef.current && !isDraggingBRef.current) {
      setHoverPct(computePctFromClientX(e.clientX) * 100);
    }
    if (isDraggingBarRef.current) {
      scrubToClientX(e.clientX);
    }
  };

  const finishBarDrag = (e: React.PointerEvent) => {
    if (!isDraggingBarRef.current) return;
    isDraggingBarRef.current = false;
    setActiveDrag(null);
    const wasPlaying = dragWasPlayingRef.current;
    dragWasPlayingRef.current = false;
    const finalSec = dragTargetSecRef.current;

    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }

    playbackClock.seekLocal(finalSec);
    void (async () => {
      try {
        await audioSeek(finalSec).catch(() => {});
        if (wasPlaying && usePlaybackStore.getState().isPlaying) {
          await audioPlay().catch(() => {});
        }
      } finally {
        playbackClock.seekLocal(finalSec);
        playbackClock.setScrubbing(false);
      }
    })();
  };

  // Drag Loop Bracket A
  const handlePointerDownA = (e: React.PointerEvent) => {
    e.stopPropagation();
    isDraggingARef.current = true;
    setActiveDrag("A");
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMoveA = (e: React.PointerEvent) => {
    if (!isDraggingARef.current || durationSec <= 0) return;
    e.stopPropagation();
    const pct = computePctFromClientX(e.clientX);
    let targetSec = pct * durationSec;

    const currentEnd = usePlaybackStore.getState().loopEndSec;
    if (currentEnd !== null) {
      targetSec = Math.min(targetSec, Math.max(0, currentEnd - 0.2));
    }

    setLoopPoints(targetSec, currentEnd);
  };

  const handlePointerUpA = (e: React.PointerEvent) => {
    if (!isDraggingARef.current) return;
    e.stopPropagation();
    isDraggingARef.current = false;
    setActiveDrag(null);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  // Drag Loop Bracket B
  const handlePointerDownB = (e: React.PointerEvent) => {
    e.stopPropagation();
    isDraggingBRef.current = true;
    setActiveDrag("B");
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMoveB = (e: React.PointerEvent) => {
    if (!isDraggingBRef.current || durationSec <= 0) return;
    e.stopPropagation();
    const pct = computePctFromClientX(e.clientX);
    let targetSec = pct * durationSec;

    const currentStart = usePlaybackStore.getState().loopStartSec;
    if (currentStart !== null) {
      targetSec = Math.max(targetSec, Math.min(durationSec, currentStart + 0.2));
    }

    setLoopPoints(currentStart, targetSec);
  };

  const handlePointerUpB = (e: React.PointerEvent) => {
    if (!isDraggingBRef.current) return;
    e.stopPropagation();
    isDraggingBRef.current = false;
    setActiveDrag(null);
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
  };

  const progressPct =
    durationSec > 0 ? Math.min(100, (displayTimeSec / durationSec) * 100) : 0;

  let loopStartPct: number | null = null;
  let loopWidthPct: number | null = null;
  let loopEndPct: number | null = null;
  if (
    durationSec > 0 &&
    loopStartSec !== null &&
    loopEndSec !== null &&
    loopStartSec !== loopEndSec
  ) {
    const minSec = Math.max(0, Math.min(loopStartSec, loopEndSec));
    const maxSec = Math.min(durationSec, Math.max(loopStartSec, loopEndSec));
    loopStartPct = (minSec / durationSec) * 100;
    loopEndPct = (maxSec / durationSec) * 100;
    loopWidthPct = Math.max(0.5, loopEndPct - loopStartPct);
  }

  const hoverTimeSec =
    hoverPct !== null && durationSec > 0 ? (hoverPct / 100) * durationSec : null;
  const hoverMeasure =
    hoverTimeSec !== null
      ? getMeasureNumberAtSec(activeSong?.measureTimesSec, hoverTimeSec)
      : null;

  return (
    <div
      className="relative w-full h-[22px] select-none pointer-events-auto"
      onPointerEnter={() => setIsHovered(true)}
      onPointerLeave={() => {
        setIsHovered(false);
        setHoverPct(null);
      }}
    >
      {/* Generous hover/drag hit area extending slightly below the dock */}
      <div
        onPointerDown={handleBarPointerDown}
        onPointerMove={handleBarPointerMove}
        onPointerUp={finishBarDrag}
        onPointerCancel={finishBarDrag}
        className="absolute top-0 left-0 right-0 pb-2.5 cursor-pointer touch-none"
      >
        {/* Expandable 2nd Layer Surface */}
        <div
          className={`relative w-full px-3 rounded-b-2xl border-t border-white/[0.04] transition-[height,background-color] duration-150 ease-out ${
            isExpanded
              ? "h-[34px] bg-[#0b0c11]/95 shadow-[0_14px_30px_-10px_rgba(0,0,0,0.85)]"
              : "h-[22px] bg-black/[0.14]"
          }`}
        >
          {/* Inner Track Container (inset horizontally & with bottom margin for the themed progress bar) */}
          <div ref={trackRef} className="relative w-full h-full">
            {/* Upper Lane: Crisp Upward-Growing Studio Ruler / Density Ticks */}
            <div
              className="absolute inset-x-0 top-[3px] bottom-[9px] flex items-end justify-between pointer-events-none"
              aria-hidden="true"
            >
              {ticks.map((tick, i) => {
                const tickPct = ((i + 0.5) / TICK_COUNT) * 100;
                const insideLoop =
                  loopEnabled &&
                  loopStartPct !== null &&
                  loopEndPct !== null &&
                  tickPct >= loopStartPct &&
                  tickPct <= loopEndPct;

                const isHandActive =
                  tick.hand === "left"
                    ? leftHandActive
                    : tick.hand === "right"
                      ? rightHandActive
                      : true;

                const bgColor = !tick.hasNotes
                  ? "rgba(255, 255, 255, 0.22)"
                  : tick.hand === "left"
                    ? leftHandColor
                    : rightHandColor;

                const opacity = !tick.hasNotes
                  ? isExpanded
                    ? 0.45
                    : 0.28
                  : !isHandActive
                    ? 0.14
                    : insideLoop
                      ? 0.95
                      : isExpanded
                        ? 0.78
                        : 0.48;

                return (
                  <span
                    key={i}
                    className="w-[2px] rounded-t-full transition-opacity duration-150"
                    style={{
                      height: `${tick.heightPct}%`,
                      backgroundColor: bgColor,
                      opacity,
                    }}
                  />
                );
              })}
            </div>

            {/* DAW-Style A–B Loop Shaded Band (covers tick lane + progress rail) */}
            {loopStartPct !== null && loopWidthPct !== null && (
              <div
                className={`absolute top-0 bottom-0 pointer-events-none transition-opacity duration-150 ${
                  loopEnabled
                    ? "bg-primary/[0.14] border-y border-primary/25"
                    : "bg-white/[0.05] border-y border-white/15 opacity-55"
                }`}
                style={{
                  left: `${loopStartPct}%`,
                  width: `${loopWidthPct}%`,
                }}
              />
            )}

            {/* Nested Bottom Sub-Layer: Accent-Themed Duration Progress Bar with bottom margin */}
            <div
              className={`absolute left-0 right-0 bottom-[5px] rounded-full bg-white/[0.12] overflow-hidden pointer-events-none transition-[height] duration-150 ${
                isExpanded ? "h-[3px]" : "h-[2.5px]"
              }`}
            >
              <div
                className="h-full rounded-full bg-primary"
                style={{
                  width: `${progressPct}%`,
                  boxShadow: "0 0 8px rgba(var(--theme-color-rgb, 245, 194, 107), 0.75)",
                }}
              />
            </div>

            {/* Playhead Accent Indicator */}
            <div
              className={`absolute top-[2px] bottom-[4px] -translate-x-1/2 pointer-events-none rounded-full transition-[width] duration-150 bg-primary ${
                isExpanded ? "w-[2px]" : "w-[1.5px]"
              }`}
              style={{
                left: `${progressPct}%`,
                boxShadow: "0 0 8px rgba(var(--theme-color-rgb, 245, 194, 107), 0.95)",
              }}
            />

            {/* Hover Navigation Cursor + Floating Time/Bar Pill */}
            {isExpanded &&
              hoverPct !== null &&
              hoverTimeSec !== null &&
              activeDrag !== "A" &&
              activeDrag !== "B" && (
                <div
                  className="absolute top-[2px] bottom-[4px] -translate-x-1/2 pointer-events-none z-20"
                  style={{ left: `${hoverPct}%` }}
                >
                  <div className="w-px h-full bg-white/55" />
                  <div
                    className="absolute top-full mt-2 px-1.5 py-0.5 rounded-md bg-[#111218]/95 border border-white/15 text-[10px] font-mono text-zinc-100 tabular-nums whitespace-nowrap shadow-xl"
                    style={{
                      transform:
                        hoverPct < 10
                          ? "translateX(0%)"
                          : hoverPct > 90
                            ? "translateX(-100%)"
                            : "translateX(-50%)",
                    }}
                  >
                    <span>{formatSec(hoverTimeSec)}</span>
                    {hoverMeasure !== null && (
                      <span className="text-zinc-400"> · Bar {hoverMeasure}</span>
                    )}
                  </div>
                </div>
              )}

            {/* Draggable DAW Bracket Handle A: `[` */}
            {durationSec > 0 && loopStartSec !== null && (
              <div
                onPointerDown={handlePointerDownA}
                onPointerMove={handlePointerMoveA}
                onPointerUp={handlePointerUpA}
                onPointerCancel={handlePointerUpA}
                className="absolute top-0 bottom-0 -translate-x-1/2 w-5 flex items-center justify-center cursor-ew-resize z-30 group/pinA touch-none"
                style={{ left: `${(loopStartSec / durationSec) * 100}%` }}
                title={`Loop Start (${formatSec(loopStartSec)})`}
              >
                <div
                  className={`h-full w-1.5 border-l-2 border-y-2 rounded-l-[3px] transition-colors duration-150 ${
                    activeDrag === "A"
                      ? "border-primary scale-x-125 drop-shadow-[0_0_8px_var(--theme-color)]"
                      : loopEnabled
                        ? "border-primary/95 group-hover/pinA:border-primary drop-shadow-[0_0_5px_var(--theme-color)]"
                        : "border-zinc-400/75 group-hover/pinA:border-zinc-200"
                  }`}
                />
                <span
                  className={`absolute top-full mt-2 text-[9px] font-mono font-semibold text-primary bg-[#0e1016]/95 px-1.5 py-0.5 rounded border border-primary/35 shadow-lg pointer-events-none whitespace-nowrap transition-opacity ${
                    activeDrag === "A"
                      ? "opacity-100"
                      : "opacity-0 group-hover/pinA:opacity-100"
                  }`}
                >
                  A · {formatSec(loopStartSec)}
                </span>
              </div>
            )}

            {/* Draggable DAW Bracket Handle B: `]` */}
            {durationSec > 0 && loopEndSec !== null && (
              <div
                onPointerDown={handlePointerDownB}
                onPointerMove={handlePointerMoveB}
                onPointerUp={handlePointerUpB}
                onPointerCancel={handlePointerUpB}
                className="absolute top-0 bottom-0 -translate-x-1/2 w-5 flex items-center justify-center cursor-ew-resize z-30 group/pinB touch-none"
                style={{ left: `${(loopEndSec / durationSec) * 100}%` }}
                title={`Loop End (${formatSec(loopEndSec)})`}
              >
                <div
                  className={`h-full w-1.5 border-r-2 border-y-2 rounded-r-[3px] transition-colors duration-150 ${
                    activeDrag === "B"
                      ? "border-primary scale-x-125 drop-shadow-[0_0_8px_var(--theme-color)]"
                      : loopEnabled
                        ? "border-primary/95 group-hover/pinB:border-primary drop-shadow-[0_0_5px_var(--theme-color)]"
                        : "border-zinc-400/75 group-hover/pinB:border-zinc-200"
                  }`}
                />
                <span
                  className={`absolute top-full mt-2 text-[9px] font-mono font-semibold text-primary bg-[#0e1016]/95 px-1.5 py-0.5 rounded border border-primary/35 shadow-lg pointer-events-none whitespace-nowrap transition-opacity ${
                    activeDrag === "B"
                      ? "opacity-100"
                      : "opacity-0 group-hover/pinB:opacity-100"
                  }`}
                >
                  B · {formatSec(loopEndSec)}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
