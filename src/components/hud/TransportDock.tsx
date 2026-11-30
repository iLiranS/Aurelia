import React, { useEffect, useRef, useState } from "react";
import { GraduationCap, Play, Pause } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TimelineScrubber } from "@/components/hud/TimelineScrubber";
import { HandControlsPopover } from "@/components/hud/HandControlsPopover";
import { TempoPopover, LoopButton } from "@/components/hud/TempoLoopPopover";
import { QuickVolumePopover } from "@/components/hud/QuickVolumePopover";
import {
  usePlaybackStore,
  cancelCountIn,
  startPlaybackWithOptionalCountIn,
} from "@/stores/usePlaybackStore";
import { useShortcutStore } from "@/stores/useShortcutStore";
import { isMac } from "@/types/shortcuts";
import { playbackClock } from "@/engine/playbackClock";
import { metronomeEngine } from "@/engine/metronome";
import { audioPause, audioSeek } from "@/services/tauriApi";

function formatTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const s = Math.floor(clamped % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const MetronomeIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
  >
    <path d="M5.5 20h13l-3.6-15.2a1 1 0 0 0-.97-.8h-3.86a1 1 0 0 0-.97.8L5.5 20Z" />
    <path d="M12 16 18 7" />
    <circle cx="15.5" cy="10.75" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

export const TransportDock: React.FC = () => {
  const isPlaying = usePlaybackStore((s) => s.isPlaying);
  const setIsPlaying = usePlaybackStore((s) => s.setIsPlaying);
  const countInBeat = usePlaybackStore((s) => s.countInBeat);
  const durationSec = usePlaybackStore((s) => s.durationSec);
  const displayTimeSec = usePlaybackStore((s) => s.displayTimeSec);
  const setDisplayTimeSec = usePlaybackStore((s) => s.setDisplayTimeSec);
  const initialBpm = usePlaybackStore((s) => s.initialBpm);
  const tempoScale = usePlaybackStore((s) => s.tempoScale);
  const studyMode = usePlaybackStore((s) => s.studyMode);
  const toggleStudyMode = usePlaybackStore((s) => s.toggleStudyMode);
  const isWaitingForInput = usePlaybackStore((s) => s.isWaitingForInput);

  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [beatPulse, setBeatPulse] = useState(false);
  const pulseTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const effectiveBpm = Math.max(40, Math.min(200, Math.round(initialBpm * tempoScale)));

  useEffect(() => {
    metronomeEngine.setConfig({ bpm: effectiveBpm });
  }, [effectiveBpm]);

  useEffect(() => {
    if (metronomeEnabled && isPlaying) {
      metronomeEngine.setConfig({ bpm: effectiveBpm });
      metronomeEngine.start();
    } else {
      metronomeEngine.stop();
    }
  }, [metronomeEnabled, isPlaying, effectiveBpm]);

  useEffect(() => {
    const unsubBeat = metronomeEngine.onBeat(() => {
      setBeatPulse(true);
      if (pulseTimeoutRef.current) clearTimeout(pulseTimeoutRef.current);
      pulseTimeoutRef.current = setTimeout(() => setBeatPulse(false), 110);
    });
    return () => {
      unsubBeat();
      if (pulseTimeoutRef.current) clearTimeout(pulseTimeoutRef.current);
      metronomeEngine.stop();
    };
  }, []);

  const restartShortcut = useShortcutStore((s) => s.getFormattedBinding("playback.restart"));
  const playPauseShortcut = useShortcutStore((s) => s.getFormattedBinding("playback.toggle"));
  const studyShortcut = useShortcutStore((s) => s.getFormattedBinding("practice.studyMode"));

  const handlePlayPause = async () => {
    if (countInBeat !== null) {
      cancelCountIn();
      return;
    }
    const next = !isPlaying;
    if (next) {
      await startPlaybackWithOptionalCountIn();
    } else {
      setIsPlaying(false);
      playbackClock.syncFromRust(displayTimeSec, false, tempoScale);
      await audioPause();
    }
  };

  const handleRestart = async () => {
    cancelCountIn();
    setDisplayTimeSec(0);
    playbackClock.seekLocal(0);
    await audioSeek(0);
  };

  return (
    <nav
      aria-label="Playback and Practice Controls"
      className={`fixed ${isMac ? "top-8" : "top-2.5"} left-1/2 -translate-x-1/2 z-30 w-[440px] sm:w-[490px] md:w-[540px] lg:w-[570px] max-w-[calc(100vw-220px)] select-none pointer-events-auto`}
    >
      {/* Floating 2-Layer Smoked Obsidian Studio Dock */}
      <div className="liquid-glass-dock rounded-2xl overflow-visible">
        {/* Layer 1: Left (Transport) | Center (Practice Core) | Right (Speed, Loop, Volume) */}
        <div className="h-9 px-2.5 grid grid-cols-[1fr_auto_1fr] items-center gap-2">
          {/* Far Left: Play / Pause + Timecode */}
          <div className="flex items-center gap-1 justify-start min-w-0">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={handlePlayPause}
                  className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer shrink-0 focus:outline-none ${
                    isPlaying || countInBeat !== null
                      ? "liquid-glass-accent text-primary"
                      : "liquid-glass-dock-btn text-zinc-100 hover:text-white"
                  }`}
                  aria-label={isPlaying || countInBeat !== null ? "Pause" : "Play"}
                >
                  {isPlaying || countInBeat !== null ? (
                    <Pause className="w-3.5 h-3.5 fill-current text-current" />
                  ) : (
                    <Play className="w-3.5 h-3.5 fill-current text-current ml-0.5" />
                  )}
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <span>
                  {isPlaying || countInBeat !== null
                    ? `Pause (${playPauseShortcut})`
                    : `Play (${playPauseShortcut})`}
                </span>
              </TooltipContent>
            </Tooltip>

            <div className="flex items-center gap-1 font-mono text-[11px] tabular-nums shrink-0 pl-0.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={handleRestart}
                    className="font-medium text-zinc-200 hover:text-white cursor-pointer transition-colors"
                    aria-label="Restart from beginning"
                  >
                    {formatTime(displayTimeSec)}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="bottom">
                  <span>Click to restart ({restartShortcut})</span>
                </TooltipContent>
              </Tooltip>
              <span className="text-zinc-600">/</span>
              <span className="text-zinc-500">{formatTime(durationSec)}</span>
            </div>
          </div>

          {/* Center: Practice Core (Study Mode, Practice Hands, One-Click Metronome) */}
          <div className="flex items-center gap-1 justify-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggleStudyMode}
                  className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0 ${
                    studyMode
                      ? "liquid-glass-accent text-primary"
                      : "liquid-glass-dock-btn text-zinc-400 hover:text-white"
                  }`}
                  aria-pressed={studyMode}
                  aria-label="Toggle Study Mode"
                >
                  <GraduationCap
                    className={`w-3.5 h-3.5 shrink-0 ${
                      studyMode && isWaitingForInput ? "animate-pulse" : ""
                    }`}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <span>
                  Study Mode {studyMode ? "On" : "Off"} — waits for your keys ({studyShortcut})
                </span>
              </TooltipContent>
            </Tooltip>

            <HandControlsPopover />

            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => setMetronomeEnabled((v) => !v)}
                  className={`relative w-7 h-7 rounded-full flex items-center justify-center transition-colors duration-150 cursor-pointer shrink-0 ${
                    metronomeEnabled
                      ? "liquid-glass-accent text-primary"
                      : "liquid-glass-dock-btn text-zinc-400 hover:text-white"
                  }`}
                  aria-pressed={metronomeEnabled}
                  aria-label={metronomeEnabled ? "Disable Metronome" : "Enable Metronome"}
                >
                  <MetronomeIcon
                    className={`w-3.5 h-3.5 transition-transform duration-75 ${
                      metronomeEnabled && beatPulse ? "scale-115" : "scale-100"
                    }`}
                  />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                <span>
                  Metronome {metronomeEnabled ? "On" : "Off"} ({effectiveBpm} BPM)
                </span>
              </TooltipContent>
            </Tooltip>
          </div>

          {/* Far Right: Speed, Loop, Volume */}
          <div className="flex items-center gap-1 justify-end">
            <TempoPopover />
            <LoopButton />
            <QuickVolumePopover buttonClassName="w-7 h-7 rounded-full liquid-glass-dock-btn text-zinc-400 hover:text-white flex items-center justify-center cursor-pointer shrink-0" />
          </div>
        </div>

        {/* Layer 2: Hover-Expanding Musical Timeline Rail */}
        <TimelineScrubber />
      </div>
    </nav>
  );
};
