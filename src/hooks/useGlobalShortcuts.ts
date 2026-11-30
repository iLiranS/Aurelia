import { useEffect } from "react";
import { eventToBinding, type ShortcutActionId } from "@/types/shortcuts";
import { useShortcutStore } from "@/stores/useShortcutStore";
import {
  usePlaybackStore,
  cancelCountIn,
  startPlaybackWithOptionalCountIn,
} from "@/stores/usePlaybackStore";
import { useRecordingStore } from "@/stores/useRecordingStore";
import { useThemeStore } from "@/stores/useThemeStore";
import { useMidiStore } from "@/stores/useMidiStore";
import { playbackClock } from "@/engine/playbackClock";
import {
  audioPause,
  audioPlay,
  audioSeek,
  audioSetLiveVolume,
  audioSetSongVolume,
  audioStopPreview,
} from "@/services/tauriApi";
import { useViewStore } from "@/stores/useViewStore";
import {
  showVolumeToast,
  showQwertyOctaveToast,
} from "@/components/ui/toast";
import {
  QWERTY_KEY_CODE_SET,
  formatQwertyRange,
} from "@/engine/qwertyLayout";

async function adjustGlobalVolume(delta: number, viewMode: string): Promise<void> {
  const playback = usePlaybackStore.getState();

  if (viewMode !== "song") {
    const nextLive = Math.max(
      0,
      Math.min(1, Math.round((playback.liveVolume + delta) * 100) / 100)
    );
    playback.setLiveVolume(nextLive);
    showVolumeToast(nextLive, "Keyboard");
    await audioSetLiveVolume(nextLive).catch(() => {});
    return;
  }

  const { songVolume, liveVolume } = playback;
  const currentMax = Math.max(songVolume, liveVolume);
  let nextSong: number;
  let nextLive: number;

  if (currentMax <= 0) {
    const step = Math.max(0, Math.min(1, Math.round(delta * 100) / 100));
    nextSong = step;
    nextLive = step;
  } else {
    const targetMax = Math.max(
      0,
      Math.min(1, Math.round((currentMax + delta) * 100) / 100)
    );
    const scale = targetMax / currentMax;
    nextSong = Math.max(
      0,
      Math.min(1, Math.round(songVolume * scale * 1000) / 1000)
    );
    nextLive = Math.max(
      0,
      Math.min(1, Math.round(liveVolume * scale * 1000) / 1000)
    );
  }

  playback.setSongVolume(nextSong);
  playback.setLiveVolume(nextLive);

  const songPct = Math.round(nextSong * 100);
  const livePct = Math.round(nextLive * 100);
  const toastDesc =
    songPct === livePct ? `${livePct}%` : `Song ${songPct}% · Keys ${livePct}%`;
  showVolumeToast(Math.max(nextSong, nextLive), "Volume", toastDesc);

  await Promise.all([
    audioSetSongVolume(nextSong).catch(() => {}),
    audioSetLiveVolume(nextLive).catch(() => {}),
  ]);
}

export function useGlobalShortcuts(): void {
  useEffect(() => {
    let scrubRafId: number | null = null;
    let scrubDirection: -1 | 1 | 0 = 0;
    let scrubBinding: string | null = null;
    let scrubStartMs = 0;
    let scrubLastFrameMs = 0;
    let scrubInitialSec = 0;
    let scrubCurrentSec = 0;
    let scrubWasPlaying = false;

    const stopScrub = () => {
      if (scrubRafId !== null) {
        cancelAnimationFrame(scrubRafId);
        scrubRafId = null;
      }
      if (scrubDirection !== 0) {
        const dir = scrubDirection;
        const wasPlaying = scrubWasPlaying;
        const state = usePlaybackStore.getState();
        const duration = state.durationSec;

        // If released before the first rAF tick (quick tap), nudge by a crisp 2s step
        let finalSec = scrubCurrentSec;
        if (finalSec === scrubInitialSec && duration > 0) {
          finalSec = Math.max(0, Math.min(duration, scrubInitialSec + dir * 2.0));
          state.setDisplayTimeSec(finalSec);
        }

        scrubDirection = 0;
        scrubBinding = null;
        scrubWasPlaying = false;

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
      }
    };

    const stepScrub = (now: number) => {
      if (scrubDirection === 0) return;
      const state = usePlaybackStore.getState();
      const duration = state.durationSec;
      if (duration <= 0) {
        stopScrub();
        return;
      }

      const dtSec = Math.min(0.05, Math.max(0, (now - scrubLastFrameMs) / 1000));
      scrubLastFrameMs = now;

      // Smoothly ramp speed from fine control on tap to fast travel when held
      const heldSec = (now - scrubStartMs) / 1000;
      const ramp = Math.min(1, heldSec / 1.2);
      const minSpeed = Math.max(6, duration * 0.04);
      const maxSpeed = Math.max(22, duration * 0.16);
      const speed = minSpeed + (maxSpeed - minSpeed) * (ramp * ramp);

      scrubCurrentSec = Math.max(
        0,
        Math.min(duration, scrubCurrentSec + scrubDirection * speed * dtSec)
      );

      state.setDisplayTimeSec(scrubCurrentSec);
      playbackClock.seekLocal(scrubCurrentSec);

      scrubRafId = requestAnimationFrame(stepScrub);
    };

    const startScrub = (direction: -1 | 1, binding: string) => {
      if (scrubDirection === direction) return;
      if (scrubDirection !== 0) {
        stopScrub();
      }
      const state = usePlaybackStore.getState();
      if (state.durationSec <= 0) return;

      scrubDirection = direction;
      scrubBinding = binding;
      scrubWasPlaying = state.isPlaying;
      scrubStartMs = performance.now();
      scrubLastFrameMs = scrubStartMs;
      scrubInitialSec = playbackClock.getTime();
      scrubCurrentSec = scrubInitialSec;

      playbackClock.setScrubbing(true);
      if (scrubWasPlaying) {
        audioPause().catch(() => {});
      }

      scrubRafId = requestAnimationFrame(stepScrub);
    };

    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;

      const shortcutStore = useShortcutStore.getState();

      // Suspension Rule 1: A modal dialog is open (e.g. Shortcut Manager, Settings, Recording Review)
      if (
        shortcutStore.dialogOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]') !== null
      ) {
        return;
      }

      // Suspension Rule 2: Focus is inside an input, textarea, or contentEditable element
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }

      // Suspension Rule 3: QWERTY piano is on and user pressed an unmodified piano note key
      const qwertyPlayEnabled = useThemeStore.getState().qwertyPlayEnabled;
      if (
        qwertyPlayEnabled &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.shiftKey &&
        QWERTY_KEY_CODE_SET.has(e.code)
      ) {
        return;
      }

      const binding = eventToBinding(e);
      if (!binding) return;

      const bindings = shortcutStore.bindings;
      let matchedAction: ShortcutActionId | null = null;
      for (const [actionId, b] of Object.entries(bindings)) {
        if (b === binding) {
          matchedAction = actionId as ShortcutActionId;
          break;
        }
      }

      if (!matchedAction) return;

      const viewMode = useViewStore.getState().viewMode;
      const isSongOnlyAction =
        matchedAction.startsWith("playback.") ||
        matchedAction.startsWith("tempo.") ||
        matchedAction.startsWith("loop.") ||
        matchedAction.startsWith("hands.") ||
        matchedAction === "practice.studyMode" ||
        matchedAction === "practice.melodyOnly";

      if (isSongOnlyAction && viewMode !== "song") {
        return;
      }

      if (matchedAction === "view.library" && viewMode === "home") {
        return;
      }

      if (matchedAction === "library.search" && viewMode !== "home") {
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const playback = usePlaybackStore.getState();
      const theme = useThemeStore.getState();

      switch (matchedAction) {
        case "playback.toggle": {
          if (playback.countInBeat !== null) {
            cancelCountIn();
            break;
          }
          const next = !playback.isPlaying;
          if (next) {
            await startPlaybackWithOptionalCountIn();
          } else {
            playback.setIsPlaying(false);
            playbackClock.syncFromRust(
              playback.displayTimeSec,
              false,
              playback.tempoScale
            );
            await audioPause();
          }
          break;
        }

        case "playback.restart": {
          cancelCountIn();
          playback.setDisplayTimeSec(0);
          playbackClock.seekLocal(0);
          await audioSeek(0);
          break;
        }

        case "playback.seekBack": {
          if (!e.repeat) {
            startScrub(-1, binding);
          }
          break;
        }

        case "playback.seekForward": {
          if (!e.repeat) {
            startScrub(1, binding);
          }
          break;
        }

        case "audio.volumeUp": {
          await adjustGlobalVolume(0.05, viewMode);
          break;
        }

        case "audio.volumeDown": {
          await adjustGlobalVolume(-0.05, viewMode);
          break;
        }

        case "tempo.down": {
          const nextScale = Math.max(
            0.25,
            Math.round((playback.tempoScale - 0.05) * 100) / 100
          );
          playback.setTempoScale(nextScale);
          playbackClock.syncFromRust(
            playback.displayTimeSec,
            playback.isPlaying,
            nextScale
          );
          break;
        }

        case "tempo.up": {
          const nextScale = Math.min(
            2.0,
            Math.round((playback.tempoScale + 0.05) * 100) / 100
          );
          playback.setTempoScale(nextScale);
          playbackClock.syncFromRust(
            playback.displayTimeSec,
            playback.isPlaying,
            nextScale
          );
          break;
        }

        case "loop.smart": {
          const now = playbackClock.getTime();
          const isSettingB =
            typeof playback.loopStartSec === "number" &&
            (playback.loopEndSec === null ||
              typeof playback.loopEndSec === "undefined");
          const hasLoop =
            typeof playback.loopStartSec === "number" &&
            typeof playback.loopEndSec === "number";

          if (!hasLoop && !isSettingB) {
            playback.setLoopPoints(now, null);
            playback.setLoopEnabled(false);
          } else if (isSettingB) {
            const start = Math.min(playback.loopStartSec!, now);
            const end = Math.max(playback.loopStartSec!, now);
            playback.setLoopPoints(start, end);
            playback.setLoopEnabled(true);
          } else if (hasLoop) {
            playback.toggleLoop();
          }
          break;
        }

        case "loop.clear": {
          playback.setLoopPoints(null, null);
          playback.setLoopEnabled(false);
          break;
        }

        case "loop.jumpToStart": {
          if (typeof playback.loopStartSec === "number") {
            const targetSec = Math.max(
              0,
              Math.min(playback.durationSec, playback.loopStartSec)
            );
            playback.setDisplayTimeSec(targetSec);
            playbackClock.seekLocal(targetSec);
            await audioSeek(targetSec);
          }
          break;
        }

        case "hands.toggleLeft": {
          playback.toggleLeftHand();
          break;
        }

        case "hands.toggleRight": {
          playback.toggleRightHand();
          break;
        }

        case "practice.studyMode": {
          playback.toggleStudyMode();
          break;
        }

        case "practice.melodyOnly": {
          if (playback.rightHandActive && !playback.leftHandActive) {
            playback.toggleMelodyOnly();
          }
          break;
        }

        case "midi.octaveDown": {
          if (theme.qwertyPlayEnabled) {
            const nextBase = theme.shiftQwertyOctave(-1);
            showQwertyOctaveToast(formatQwertyRange(nextBase));
          } else {
            useMidiStore.getState().shiftOctave(-1);
          }
          break;
        }

        case "midi.octaveUp": {
          if (theme.qwertyPlayEnabled) {
            const nextBase = theme.shiftQwertyOctave(1);
            showQwertyOctaveToast(formatQwertyRange(nextBase));
          } else {
            useMidiStore.getState().shiftOctave(1);
          }
          break;
        }

        case "view.library": {
          if (useRecordingStore.getState().status === "recording") {
            const take = useRecordingStore.getState().stopRecording(false);
            if (take) break;
          }
          const view = useViewStore.getState();
          await audioStopPreview().catch(() => {});
          if (view.viewMode !== "home") {
            if (playback.isPlaying) {
              playback.setIsPlaying(false);
              playbackClock.syncFromRust(
                playback.displayTimeSec,
                false,
                playback.tempoScale
              );
              await audioPause().catch(() => {});
            }
            view.setViewMode("home");
          }
          break;
        }

        case "view.freeplay": {
          const view = useViewStore.getState();
          await audioStopPreview().catch(() => {});
          if (view.viewMode !== "freeplay") {
            view.setViewMode("freeplay");
          } else {
            if (useRecordingStore.getState().status === "recording") {
              const take = useRecordingStore.getState().stopRecording(false);
              if (take) break;
            }
            view.setViewMode("home");
          }
          break;
        }

        case "view.focus": {
          if (viewMode !== "home") {
            theme.togglePerformanceMode();
          }
          break;
        }

        case "library.search": {
          window.dispatchEvent(new CustomEvent("aurelia:focus-library-search"));
          break;
        }

        case "app.shortcuts": {
          shortcutStore.setDialogOpen(true);
          break;
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (scrubDirection === 0 || !scrubBinding) return;
      const releasedBinding = eventToBinding(e);
      const baseKey = scrubBinding.split("+").pop();
      const releasedBase = releasedBinding?.split("+").pop();
      if (
        releasedBinding === scrubBinding ||
        (baseKey && releasedBase === baseKey)
      ) {
        stopScrub();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", stopScrub);
    return () => {
      stopScrub();
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", stopScrub);
    };
  }, []);
}
