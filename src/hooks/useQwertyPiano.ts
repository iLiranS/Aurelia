import { useEffect, useRef } from "react";
import { useThemeStore } from "@/stores/useThemeStore";
import { usePlaybackStore } from "@/stores/usePlaybackStore";
import { useViewStore } from "@/stores/useViewStore";
import { useShortcutStore } from "@/stores/useShortcutStore";
import { activeNotes } from "@/engine/activeNotes";
import { getQwertyMidiForCode } from "@/engine/qwertyLayout";
import {
  audioLiveNoteOn,
  audioLiveNoteOff,
  audioLiveAllNotesOff,
} from "@/services/tauriApi";

export function useQwertyPiano(): void {
  const qwertyPlayEnabled = useThemeStore((s) => s.qwertyPlayEnabled);
  const activeKeysRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    if (!qwertyPlayEnabled) {
      // If toggled off while keys are held down, release everything
      if (activeKeysRef.current.size > 0) {
        for (const midi of activeKeysRef.current.values()) {
          activeNotes.clearLiveNote(midi);
        }
        activeKeysRef.current.clear();
        audioLiveAllNotesOff();
      }
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;

      // Suspend while a modal dialog (e.g. Shortcut Manager or confirmation modal) is open
      if (
        useShortcutStore.getState().dialogOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]') !== null
      ) {
        return;
      }

      // Don't intercept typing in form controls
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

      const midi = getQwertyMidiForCode(
        e.code,
        useThemeStore.getState().qwertyBaseMidi
      );
      if (midi === null) return;

      if (activeKeysRef.current.has(e.code)) return;

      e.preventDefault();
      activeKeysRef.current.set(e.code, midi);

      const splitPointMidi =
        useViewStore.getState().viewMode === "freeplay"
          ? 60
          : usePlaybackStore.getState().splitPointMidi;
      const hand: 1 | 2 = midi >= splitPointMidi ? 1 : 2;
      const velocity = 95;

      activeNotes.setLiveNote(midi, hand, velocity / 127);
      audioLiveNoteOn(midi, velocity);
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      const midi = activeKeysRef.current.get(e.code);
      if (midi === undefined) return;

      e.preventDefault();
      activeKeysRef.current.delete(e.code);

      activeNotes.clearLiveNote(midi);
      audioLiveNoteOff(midi);
    };

    const handleBlur = () => {
      if (activeKeysRef.current.size > 0) {
        for (const midi of activeKeysRef.current.values()) {
          activeNotes.clearLiveNote(midi);
        }
        activeKeysRef.current.clear();
        audioLiveAllNotesOff();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);

      if (activeKeysRef.current.size > 0) {
        for (const midi of activeKeysRef.current.values()) {
          activeNotes.clearLiveNote(midi);
        }
        activeKeysRef.current.clear();
        audioLiveAllNotesOff();
      }
    };
  }, [qwertyPlayEnabled]);
}
