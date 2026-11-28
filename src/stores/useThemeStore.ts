import { create } from "zustand";
import { THEME_PRESETS, type ThemePreset } from "@/themes/presets";
import { setAppSetting } from "@/services/tauriApi";
import { applyAppThemeColor } from "@/themes/themeColor";
import type { NoteNamingSystem } from "@/engine/pianoLayout";
import {
  QWERTY_DEFAULT_BASE_MIDI,
  clampQwertyBaseMidi,
} from "@/engine/qwertyLayout";
import {
  DEFAULT_STAGE_BACKDROP,
  type StageBackdropConfig,
  normalizeBackdropConfig,
} from "@/types/backdrop";

export { THEME_PRESETS, type ThemePreset, type NoteNamingSystem };

export type VfxPreset = "embers" | "sparks" | "smoke" | "off";

export interface AppearanceSettingsJson {
  presetId: string;
  rightHandColor: string;
  leftHandColor: string;
  particlesEnabled: boolean;
  vfxPreset?: VfxPreset;
  noteGlowEnabled?: boolean;
  bloomEnabled?: boolean;
  lookaheadSec: number;
  showKeyLabels: boolean;
  showNoteLabels?: boolean;
  noteNaming?: NoteNamingSystem;
  noteHighlightEnabled?: boolean;
  qwertyPlayEnabled?: boolean;
  qwertyBaseMidi?: number;
  previewStartMode?: "peak" | "start";
  previewAudioEnabled?: boolean;
  keyboardVignette?: boolean;
  stageGlowEnabled?: boolean;
  reactiveBackdropEnabled?: boolean;
  globalBackdrop?: StageBackdropConfig;
  showOctaveGuides?: boolean;
  showMeasureLines?: boolean;
}

interface ThemeState {
  presetId: string;
  bgColor: string;
  rightHandColor: string;
  leftHandColor: string;
  particlesEnabled: boolean;
  vfxPreset: VfxPreset;
  noteGlowEnabled: boolean;
  lookaheadSec: number;
  showKeyLabels: boolean;
  showNoteLabels: boolean;
  noteNaming: NoteNamingSystem;
  noteHighlightEnabled: boolean;
  performanceMode: boolean;
  qwertyPlayEnabled: boolean;
  qwertyBaseMidi: number;
  previewStartMode: "peak" | "start";
  previewAudioEnabled: boolean;
  keyboardVignette: boolean;
  stageGlowEnabled: boolean;
  reactiveBackdropEnabled: boolean;
  globalBackdrop: StageBackdropConfig;
  showOctaveGuides: boolean;
  showMeasureLines: boolean;

  setPreset: (presetId: string) => void;
  setRightHandColor: (color: string) => void;
  setLeftHandColor: (color: string) => void;
  setParticlesEnabled: (enabled: boolean) => void;
  setVfxPreset: (preset: VfxPreset) => void;
  setNoteGlowEnabled: (enabled: boolean) => void;
  setLookaheadSec: (seconds: number) => void;
  setShowKeyLabels: (show: boolean) => void;
  setShowNoteLabels: (show: boolean) => void;
  setNoteNaming: (noteNaming: NoteNamingSystem) => void;
  setNoteHighlightEnabled: (enabled: boolean) => void;
  setPerformanceMode: (perf: boolean) => void;
  togglePerformanceMode: () => void;
  setQwertyPlayEnabled: (enabled: boolean) => void;
  setQwertyBaseMidi: (baseMidi: number) => void;
  shiftQwertyOctave: (delta: -1 | 1) => number;
  setPreviewStartMode: (mode: "peak" | "start") => void;
  setPreviewAudioEnabled: (enabled: boolean) => void;
  setKeyboardVignette: (enabled: boolean) => void;
  setStageGlowEnabled: (enabled: boolean) => void;
  setReactiveBackdropEnabled: (enabled: boolean) => void;
  setGlobalBackdrop: (patch: Partial<StageBackdropConfig>) => void;
  setShowOctaveGuides: (show: boolean) => void;
  setShowMeasureLines: (show: boolean) => void;
  hydrateAppearance: (jsonStr: string) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persistAppearanceDebounced(state: ThemeState) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const data: AppearanceSettingsJson = {
        presetId: state.presetId,
        rightHandColor: state.rightHandColor,
        leftHandColor: state.leftHandColor,
        particlesEnabled: state.particlesEnabled,
        vfxPreset: state.vfxPreset,
        noteGlowEnabled: state.noteGlowEnabled,
        lookaheadSec: state.lookaheadSec,
        showKeyLabels: state.showKeyLabels,
        showNoteLabels: state.showNoteLabels,
        noteNaming: state.noteNaming,
        noteHighlightEnabled: state.noteHighlightEnabled,
        qwertyPlayEnabled: state.qwertyPlayEnabled,
        qwertyBaseMidi: state.qwertyBaseMidi,
        previewStartMode: state.previewStartMode,
        previewAudioEnabled: state.previewAudioEnabled,
        keyboardVignette: state.keyboardVignette,
        stageGlowEnabled: state.stageGlowEnabled,
        reactiveBackdropEnabled: state.reactiveBackdropEnabled,
        globalBackdrop: state.globalBackdrop,
        showOctaveGuides: state.showOctaveGuides,
        showMeasureLines: state.showMeasureLines,
      };
      await setAppSetting("appearance_v1", JSON.stringify(data));
    } catch (err) {
      console.warn("Failed to save appearance settings:", err);
    }
  }, 400);
}

export const useThemeStore = create<ThemeState>((set, get) => ({
  presetId: "midnight-opal",
  bgColor: "#080a10",
  rightHandColor: "#7dd3fc",
  leftHandColor: "#a78bfa",
  particlesEnabled: true,
  vfxPreset: "embers",
  noteGlowEnabled: true,
  lookaheadSec: 3.0,
  showKeyLabels: true,
  showNoteLabels: false,
  noteNaming: "letter",
  noteHighlightEnabled: true,
  performanceMode: false,
  qwertyPlayEnabled: false,
  qwertyBaseMidi: QWERTY_DEFAULT_BASE_MIDI,
  previewStartMode: "peak",
  previewAudioEnabled: true,
  keyboardVignette: true,
  stageGlowEnabled: true,
  reactiveBackdropEnabled: true,
  globalBackdrop: { ...DEFAULT_STAGE_BACKDROP },
  showOctaveGuides: true,
  showMeasureLines: true,

  setPreset: (presetId) => {
    const found = THEME_PRESETS.find((p) => p.id === presetId);
    if (found) {
      applyAppThemeColor(found.rightHandColor);
      set({
        presetId,
        bgColor: found.bgColor,
        rightHandColor: found.rightHandColor,
        leftHandColor: found.leftHandColor,
      });
    } else {
      set({ presetId });
    }
    persistAppearanceDebounced(get());
  },

  setRightHandColor: (rightHandColor) => {
    applyAppThemeColor(rightHandColor);
    set({ rightHandColor, presetId: "custom" });
    persistAppearanceDebounced(get());
  },

  setLeftHandColor: (leftHandColor) => {
    set({ leftHandColor, presetId: "custom" });
    persistAppearanceDebounced(get());
  },

  setParticlesEnabled: (particlesEnabled) => {
    const vfxPreset: VfxPreset = particlesEnabled
      ? get().vfxPreset === "sparks"
        ? "sparks"
        : "embers"
      : "off";
    set({ particlesEnabled, vfxPreset });
    persistAppearanceDebounced(get());
  },

  setVfxPreset: (vfxPreset) => {
    const particlesEnabled = vfxPreset === "embers" || vfxPreset === "sparks";
    set({ vfxPreset, particlesEnabled });
    persistAppearanceDebounced(get());
  },

  setNoteGlowEnabled: (noteGlowEnabled) => {
    set({ noteGlowEnabled });
    persistAppearanceDebounced(get());
  },

  setLookaheadSec: (lookaheadSec) => {
    set({ lookaheadSec });
    persistAppearanceDebounced(get());
  },

  setShowKeyLabels: (showKeyLabels) => {
    set({ showKeyLabels });
    persistAppearanceDebounced(get());
  },

  setShowNoteLabels: (showNoteLabels) => {
    set({ showNoteLabels });
    persistAppearanceDebounced(get());
  },

  setNoteNaming: (noteNaming) => {
    set({ noteNaming });
    persistAppearanceDebounced(get());
  },

  setNoteHighlightEnabled: (noteHighlightEnabled) => {
    set({ noteHighlightEnabled });
    persistAppearanceDebounced(get());
  },

  setPerformanceMode: (performanceMode) => set({ performanceMode }),
  togglePerformanceMode: () =>
    set((state) => ({ performanceMode: !state.performanceMode })),

  setQwertyPlayEnabled: (qwertyPlayEnabled) => {
    set({ qwertyPlayEnabled });
    persistAppearanceDebounced(get());
  },

  setQwertyBaseMidi: (baseMidi) => {
    const clamped = clampQwertyBaseMidi(baseMidi);
    set({ qwertyBaseMidi: clamped });
    persistAppearanceDebounced(get());
  },

  shiftQwertyOctave: (delta) => {
    const current = get().qwertyBaseMidi;
    const next = clampQwertyBaseMidi(current + delta * 12);
    if (next !== current) {
      set({ qwertyBaseMidi: next });
      persistAppearanceDebounced(get());
    }
    return next;
  },

  setPreviewStartMode: (previewStartMode) => {
    set({ previewStartMode });
    persistAppearanceDebounced(get());
  },

  setPreviewAudioEnabled: (previewAudioEnabled) => {
    set({ previewAudioEnabled });
    persistAppearanceDebounced(get());
  },

  setKeyboardVignette: (keyboardVignette) => {
    set({ keyboardVignette });
    persistAppearanceDebounced(get());
  },

  setStageGlowEnabled: (stageGlowEnabled) => {
    set({ stageGlowEnabled });
    persistAppearanceDebounced(get());
  },

  setReactiveBackdropEnabled: (reactiveBackdropEnabled) => {
    set({ reactiveBackdropEnabled });
    persistAppearanceDebounced(get());
  },

  setGlobalBackdrop: (patch) => {
    const next = normalizeBackdropConfig({ ...get().globalBackdrop, ...patch });
    set({ globalBackdrop: next });
    persistAppearanceDebounced(get());
  },

  setShowOctaveGuides: (showOctaveGuides) => {
    set({ showOctaveGuides });
    persistAppearanceDebounced(get());
  },

  setShowMeasureLines: (showMeasureLines) => {
    set({ showMeasureLines });
    persistAppearanceDebounced(get());
  },

  hydrateAppearance: (jsonStr: string) => {
    try {
      const parsed = JSON.parse(jsonStr) as Partial<AppearanceSettingsJson>;
      set((state) => {
        const preset = parsed.presetId
          ? THEME_PRESETS.find((p) => p.id === parsed.presetId)
          : undefined;

        const nextRight =
          parsed.rightHandColor ?? preset?.rightHandColor ?? state.rightHandColor;
        applyAppThemeColor(nextRight);

        const rawPreset = parsed.vfxPreset as string | undefined;
        const nextVfxPreset: VfxPreset =
          rawPreset === "embers" ||
          rawPreset === "sparks" ||
          rawPreset === "smoke" ||
          rawPreset === "off"
            ? rawPreset
            : rawPreset === "mist"
              ? "smoke"
              : parsed.particlesEnabled === false
                ? "off"
                : state.vfxPreset;

        const nextParticlesEnabled =
          nextVfxPreset === "embers" || nextVfxPreset === "sparks";

        const nextGlobalBackdrop = parsed.globalBackdrop
          ? normalizeBackdropConfig(parsed.globalBackdrop)
          : parsed.stageGlowEnabled === false
            ? { ...DEFAULT_STAGE_BACKDROP, mode: "minimal" as const }
            : state.globalBackdrop;

        return {
          ...state,
          presetId: parsed.presetId ?? state.presetId,
          bgColor: preset?.bgColor ?? state.bgColor,
          rightHandColor: nextRight,
          leftHandColor:
            parsed.leftHandColor ?? preset?.leftHandColor ?? state.leftHandColor,
          particlesEnabled: nextParticlesEnabled,
          vfxPreset: nextVfxPreset,
          noteGlowEnabled:
            parsed.noteGlowEnabled ?? parsed.bloomEnabled ?? state.noteGlowEnabled,
          lookaheadSec: parsed.lookaheadSec ?? state.lookaheadSec,
          showKeyLabels: parsed.showKeyLabels ?? state.showKeyLabels,
          showNoteLabels: parsed.showNoteLabels ?? state.showNoteLabels,
          noteNaming:
            parsed.noteNaming === "solfege" || parsed.noteNaming === "letter"
              ? parsed.noteNaming
              : state.noteNaming,
          noteHighlightEnabled:
            parsed.noteHighlightEnabled ?? state.noteHighlightEnabled,
          qwertyPlayEnabled: parsed.qwertyPlayEnabled ?? state.qwertyPlayEnabled,
          qwertyBaseMidi:
            typeof parsed.qwertyBaseMidi === "number"
              ? clampQwertyBaseMidi(parsed.qwertyBaseMidi)
              : state.qwertyBaseMidi,
          previewStartMode: parsed.previewStartMode ?? state.previewStartMode,
          previewAudioEnabled:
            parsed.previewAudioEnabled ?? state.previewAudioEnabled,
          keyboardVignette: parsed.keyboardVignette ?? state.keyboardVignette,
          stageGlowEnabled: parsed.stageGlowEnabled ?? state.stageGlowEnabled,
          reactiveBackdropEnabled:
            parsed.reactiveBackdropEnabled ?? state.reactiveBackdropEnabled,
          globalBackdrop: nextGlobalBackdrop,
          showOctaveGuides: parsed.showOctaveGuides ?? state.showOctaveGuides,
          showMeasureLines: parsed.showMeasureLines ?? state.showMeasureLines,
        };
      });
    } catch (err) {
      console.warn("Failed to parse appearance settings JSON:", err);
    }
  },
}));

// Apply initial default theme color immediately on module load
applyAppThemeColor("#f5c26b");

