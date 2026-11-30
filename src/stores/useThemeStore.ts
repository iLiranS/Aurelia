import { create } from "zustand";
import { THEME_PRESETS, type ThemePreset } from "@/themes/presets";
import { setAppSetting, setSongGraphics } from "@/services/tauriApi";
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
import type { NoteStyleId } from "@/components/stage/noteShader";
import {
  DEFAULT_GRAPHICS_CONFIG,
  type GraphicsConfig,
  type VfxLayer,
  type VfxToggles,
  parseGraphicsConfig,
} from "@/types/graphics";
import { useLibraryStore } from "@/stores/useLibraryStore";
import type { SongSettings } from "@/types/midi";

export {
  THEME_PRESETS,
  type ThemePreset,
  type NoteNamingSystem,
  type NoteStyleId,
  type VfxLayer,
  type VfxToggles,
  type GraphicsConfig,
};

export type GraphicsConfigPatch = Partial<
  Omit<GraphicsConfig, "vfx" | "backdrop">
> & {
  vfx?: Partial<VfxToggles>;
  backdrop?: Partial<StageBackdropConfig>;
};

export interface AppearanceSettingsJson {
  presetId: string;
  rightHandColor: string;
  leftHandColor: string;
  particlesEnabled: boolean;
  vfx?: Partial<VfxToggles>;
  vfxPreset?: string;
  noteGlowEnabled?: boolean;
  noteStyle?: NoteStyleId;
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

interface EffectiveGraphicsFields {
  presetId: string;
  bgColor: string;
  rightHandColor: string;
  leftHandColor: string;
  particlesEnabled: boolean;
  vfx: VfxToggles;
  noteGlowEnabled: boolean;
  noteStyle: NoteStyleId;
  stageGlowEnabled: boolean;
  reactiveBackdropEnabled: boolean;
  backdrop: StageBackdropConfig;
}

interface ThemeState extends EffectiveGraphicsFields {
  globalGraphics: GraphicsConfig;
  pieceGraphics: GraphicsConfig | null;
  pieceContentHash: string | null;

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
  showOctaveGuides: boolean;
  showMeasureLines: boolean;

  updateGlobalGraphics: (patch: GraphicsConfigPatch) => void;
  enablePieceGraphics: () => void;
  setPieceGraphicsEnabled: (enabled: boolean) => void;
  updatePieceGraphics: (
    patch: GraphicsConfigPatch,
    options?: { debounce?: boolean }
  ) => void;
  clearPieceGraphics: () => void;
  syncPieceGraphicsContext: (
    contentHash: string | null,
    graphicsJson: string | null | undefined
  ) => void;
  flushPieceGraphicsSave: () => void;

  setPreset: (presetId: string) => void;
  setRightHandColor: (color: string) => void;
  setLeftHandColor: (color: string) => void;
  setParticlesEnabled: (enabled: boolean) => void;
  toggleVfxLayer: (layer: VfxLayer) => void;
  setNoteGlowEnabled: (enabled: boolean) => void;
  setNoteStyle: (style: NoteStyleId) => void;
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

function cloneGraphicsConfig(config: GraphicsConfig): GraphicsConfig {
  return {
    ...config,
    vfx: { ...config.vfx },
    backdrop: {
      ...config.backdrop,
      filters: { ...config.backdrop.filters },
    },
  };
}

function mergeGraphicsConfig(
  base: GraphicsConfig,
  patch: GraphicsConfigPatch
): GraphicsConfig {
  const nextVfx: VfxToggles = patch.vfx
    ? { ...base.vfx, ...patch.vfx }
    : { ...base.vfx };
  const nextBackdrop: StageBackdropConfig = patch.backdrop
    ? normalizeBackdropConfig({
        ...base.backdrop,
        ...patch.backdrop,
        filters: patch.backdrop.filters
          ? { ...base.backdrop.filters, ...patch.backdrop.filters }
          : { ...base.backdrop.filters },
      })
    : {
        ...base.backdrop,
        filters: { ...base.backdrop.filters },
      };

  return {
    ...base,
    ...patch,
    vfx: nextVfx,
    backdrop: nextBackdrop,
  };
}

function computeEffectiveFields(
  globalGraphics: GraphicsConfig,
  pieceGraphics: GraphicsConfig | null
): EffectiveGraphicsFields {
  const active = pieceGraphics?.enabled ? pieceGraphics : globalGraphics;
  const preset = THEME_PRESETS.find((p) => p.id === active.presetId);
  return {
    presetId: active.presetId,
    bgColor: preset?.bgColor ?? "#080a10",
    rightHandColor: active.rightHandColor,
    leftHandColor: active.leftHandColor,
    particlesEnabled: active.vfx.stars || active.vfx.sparks || active.vfx.rays,
    vfx: active.vfx,
    noteGlowEnabled: active.noteGlowEnabled,
    noteStyle: active.noteStyle,
    stageGlowEnabled: active.stageGlowEnabled,
    reactiveBackdropEnabled: active.reactiveBackdropEnabled,
    backdrop: active.backdrop,
  };
}

function syncActiveSongGraphicsInLibrary(hash: string, json: string | null) {
  const lib = useLibraryStore.getState();
  if (lib.activeSong?.contentHash === hash) {
    const base: SongSettings = lib.activeSongSettings ?? {
      contentHash: hash,
      trackHands: {},
      splitPointMidi: 60,
      useSplitPoint: false,
      tempoScale: 1.0,
      loopEnabled: false,
      loopStartSec: null,
      loopEndSec: null,
      transposeSemitones: 0,
    };
    lib.setActiveSong(lib.activeSong, {
      ...base,
      graphicsJson: json,
    });
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function persistAppearanceDebounced(state: ThemeState) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const g = state.globalGraphics;
      const data: AppearanceSettingsJson = {
        presetId: g.presetId,
        rightHandColor: g.rightHandColor,
        leftHandColor: g.leftHandColor,
        particlesEnabled: g.vfx.stars || g.vfx.sparks || g.vfx.rays,
        vfx: g.vfx,
        noteGlowEnabled: g.noteGlowEnabled,
        noteStyle: g.noteStyle,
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
        stageGlowEnabled: g.stageGlowEnabled,
        reactiveBackdropEnabled: g.reactiveBackdropEnabled,
        globalBackdrop: g.backdrop,
        showOctaveGuides: state.showOctaveGuides,
        showMeasureLines: state.showMeasureLines,
      };
      await setAppSetting("appearance_v1", JSON.stringify(data));
    } catch (err) {
      console.warn("Failed to save appearance settings:", err);
    }
  }, 400);
}

let pieceSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPieceSave: { hash: string; json: string } | null = null;

function cancelPendingPieceSave() {
  if (pieceSaveTimer) {
    clearTimeout(pieceSaveTimer);
    pieceSaveTimer = null;
  }
  pendingPieceSave = null;
}

const INITIAL_GLOBAL = cloneGraphicsConfig(DEFAULT_GRAPHICS_CONFIG);
const INITIAL_EFFECTIVE = computeEffectiveFields(INITIAL_GLOBAL, null);

export const useThemeStore = create<ThemeState>((set, get) => ({
  globalGraphics: INITIAL_GLOBAL,
  pieceGraphics: null,
  pieceContentHash: null,
  ...INITIAL_EFFECTIVE,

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
  showOctaveGuides: true,
  showMeasureLines: true,

  updateGlobalGraphics: (patch) => {
    const state = get();
    const nextGlobal = mergeGraphicsConfig(state.globalGraphics, patch);
    const effective = computeEffectiveFields(nextGlobal, state.pieceGraphics);
    applyAppThemeColor(effective.rightHandColor);
    set({
      globalGraphics: nextGlobal,
      ...effective,
    });
    persistAppearanceDebounced(get());
  },

  enablePieceGraphics: () => {
    const { pieceContentHash, pieceGraphics, globalGraphics } = get();
    if (!pieceContentHash || pieceGraphics !== null) return;

    cancelPendingPieceSave();
    const snapshot: GraphicsConfig = {
      ...cloneGraphicsConfig(globalGraphics),
      enabled: true,
    };
    const json = JSON.stringify(snapshot);
    const effective = computeEffectiveFields(globalGraphics, snapshot);
    applyAppThemeColor(effective.rightHandColor);

    set({
      pieceGraphics: snapshot,
      ...effective,
    });

    syncActiveSongGraphicsInLibrary(pieceContentHash, json);
    void setSongGraphics(pieceContentHash, json).catch((err) => {
      console.warn("Failed to save piece graphics:", err);
    });
  },

  setPieceGraphicsEnabled: (enabled) => {
    const { pieceContentHash, pieceGraphics, globalGraphics } = get();
    if (!pieceContentHash || !pieceGraphics || pieceGraphics.enabled === enabled) {
      return;
    }

    cancelPendingPieceSave();
    const next: GraphicsConfig = {
      ...cloneGraphicsConfig(pieceGraphics),
      enabled,
    };
    const json = JSON.stringify(next);
    const effective = computeEffectiveFields(globalGraphics, next);
    applyAppThemeColor(effective.rightHandColor);

    set({
      pieceGraphics: next,
      ...effective,
    });

    syncActiveSongGraphicsInLibrary(pieceContentHash, json);
    void setSongGraphics(pieceContentHash, json).catch((err) => {
      console.warn("Failed to update piece graphics state:", err);
    });
  },

  updatePieceGraphics: (patch, options) => {
    const { pieceContentHash, pieceGraphics, globalGraphics } = get();
    if (!pieceContentHash) return;

    const base = pieceGraphics ?? cloneGraphicsConfig(globalGraphics);
    const next: GraphicsConfig = {
      ...mergeGraphicsConfig(base, patch),
      enabled: true,
    };
    const json = JSON.stringify(next);
    const effective = computeEffectiveFields(globalGraphics, next);
    applyAppThemeColor(effective.rightHandColor);

    set({
      pieceGraphics: next,
      ...effective,
    });

    syncActiveSongGraphicsInLibrary(pieceContentHash, json);

    if (pieceSaveTimer) {
      clearTimeout(pieceSaveTimer);
      pieceSaveTimer = null;
    }

    if (options?.debounce) {
      const hash = pieceContentHash;
      pendingPieceSave = { hash, json };
      pieceSaveTimer = setTimeout(() => {
        pieceSaveTimer = null;
        pendingPieceSave = null;
        void setSongGraphics(hash, json).catch((err) => {
          console.warn("Failed to save piece graphics:", err);
        });
      }, 250);
    } else {
      pendingPieceSave = null;
      void setSongGraphics(pieceContentHash, json).catch((err) => {
        console.warn("Failed to save piece graphics:", err);
      });
    }
  },

  clearPieceGraphics: () => {
    const { pieceContentHash, globalGraphics } = get();
    cancelPendingPieceSave();

    const effective = computeEffectiveFields(globalGraphics, null);
    applyAppThemeColor(effective.rightHandColor);

    set({
      pieceGraphics: null,
      ...effective,
    });

    if (pieceContentHash) {
      syncActiveSongGraphicsInLibrary(pieceContentHash, null);
      void setSongGraphics(pieceContentHash, null).catch((err) => {
        console.warn("Failed to clear piece graphics:", err);
      });
    }
  },

  flushPieceGraphicsSave: () => {
    if (pieceSaveTimer) {
      clearTimeout(pieceSaveTimer);
      pieceSaveTimer = null;
    }
    const pending = pendingPieceSave;
    if (pending) {
      pendingPieceSave = null;
      void setSongGraphics(pending.hash, pending.json).catch((err) => {
        console.warn("Failed to flush piece graphics:", err);
      });
    }
  },

  syncPieceGraphicsContext: (contentHash, graphicsJson) => {
    const state = get();
    if (contentHash === state.pieceContentHash) {
      if (state.pieceGraphics === null && !graphicsJson) {
        return;
      }
      if (
        state.pieceGraphics !== null &&
        JSON.stringify(state.pieceGraphics) === graphicsJson
      ) {
        return;
      }
    } else {
      state.flushPieceGraphicsSave();
    }

    const nextPiece = contentHash
      ? parseGraphicsConfig(graphicsJson, state.globalGraphics)
      : null;
    const effective = computeEffectiveFields(state.globalGraphics, nextPiece);
    applyAppThemeColor(effective.rightHandColor);
    set({
      pieceContentHash: contentHash,
      pieceGraphics: nextPiece,
      ...effective,
    });
  },

  setPreset: (presetId) => {
    const found = THEME_PRESETS.find((p) => p.id === presetId);
    if (found) {
      get().updateGlobalGraphics({
        presetId,
        rightHandColor: found.rightHandColor,
        leftHandColor: found.leftHandColor,
      });
    } else {
      get().updateGlobalGraphics({ presetId });
    }
  },

  setRightHandColor: (rightHandColor) => {
    get().updateGlobalGraphics({ rightHandColor, presetId: "custom" });
  },

  setLeftHandColor: (leftHandColor) => {
    get().updateGlobalGraphics({ leftHandColor, presetId: "custom" });
  },

  setParticlesEnabled: (particlesEnabled) => {
    const prev = get().globalGraphics.vfx;
    const nextVfx: VfxToggles = particlesEnabled
      ? prev.stars || prev.sparks || prev.rays
        ? prev
        : { stars: true, sparks: true, rays: false }
      : { stars: false, sparks: false, rays: false };
    get().updateGlobalGraphics({ vfx: nextVfx });
  },

  toggleVfxLayer: (layer) => {
    const prev = get().globalGraphics.vfx;
    get().updateGlobalGraphics({
      vfx: { ...prev, [layer]: !prev[layer] },
    });
  },

  setNoteGlowEnabled: (noteGlowEnabled) => {
    get().updateGlobalGraphics({ noteGlowEnabled });
  },

  setNoteStyle: (noteStyle) => {
    get().updateGlobalGraphics({ noteStyle });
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
    get().updateGlobalGraphics({ stageGlowEnabled });
  },

  setReactiveBackdropEnabled: (reactiveBackdropEnabled) => {
    get().updateGlobalGraphics({ reactiveBackdropEnabled });
  },

  setGlobalBackdrop: (patch) => {
    get().updateGlobalGraphics({ backdrop: patch });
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
        const g = state.globalGraphics;
        const preset = parsed.presetId
          ? THEME_PRESETS.find((p) => p.id === parsed.presetId)
          : undefined;

        const nextRight =
          parsed.rightHandColor ?? preset?.rightHandColor ?? g.rightHandColor;
        const nextLeft =
          parsed.leftHandColor ?? preset?.leftHandColor ?? g.leftHandColor;

        let nextVfx: VfxToggles = g.vfx;
        if (parsed.vfx && typeof parsed.vfx === "object") {
          const rawVfx = parsed.vfx as Partial<VfxToggles> & {
            embers?: boolean;
            petals?: boolean;
          };
          nextVfx = {
            stars: Boolean(rawVfx.stars ?? rawVfx.petals ?? rawVfx.embers),
            sparks: Boolean(rawVfx.sparks),
            rays: Boolean(rawVfx.rays),
          };
        } else if (typeof parsed.vfxPreset === "string") {
          if (parsed.vfxPreset === "embers") {
            nextVfx = { stars: true, sparks: true, rays: false };
          } else if (parsed.vfxPreset === "sparks") {
            nextVfx = { stars: false, sparks: true, rays: false };
          } else if (
            parsed.vfxPreset === "smoke" ||
            parsed.vfxPreset === "mist"
          ) {
            nextVfx = { stars: true, sparks: false, rays: false };
          } else if (parsed.vfxPreset === "off") {
            nextVfx = { stars: false, sparks: false, rays: false };
          }
        } else if (parsed.particlesEnabled === false) {
          nextVfx = { stars: false, sparks: false, rays: false };
        }

        const nextGlobalBackdrop = parsed.globalBackdrop
          ? normalizeBackdropConfig(parsed.globalBackdrop)
          : parsed.stageGlowEnabled === false
            ? { ...DEFAULT_STAGE_BACKDROP, mode: "minimal" as const }
            : g.backdrop;

        const nextGlobal: GraphicsConfig = {
          enabled: true,
          presetId: parsed.presetId ?? g.presetId,
          rightHandColor: nextRight,
          leftHandColor: nextLeft,
          noteGlowEnabled:
            parsed.noteGlowEnabled ??
            parsed.bloomEnabled ??
            g.noteGlowEnabled,
          noteStyle:
            parsed.noteStyle === "classic" ||
            parsed.noteStyle === "ribbon" ||
            parsed.noteStyle === "glass" ||
            parsed.noteStyle === "comet"
              ? parsed.noteStyle
              : g.noteStyle,
          vfx: nextVfx,
          stageGlowEnabled: parsed.stageGlowEnabled ?? g.stageGlowEnabled,
          reactiveBackdropEnabled:
            parsed.reactiveBackdropEnabled ?? g.reactiveBackdropEnabled,
          backdrop: nextGlobalBackdrop,
        };

        const effective = computeEffectiveFields(
          nextGlobal,
          state.pieceGraphics
        );
        applyAppThemeColor(effective.rightHandColor);

        return {
          ...state,
          globalGraphics: nextGlobal,
          ...effective,
          lookaheadSec: parsed.lookaheadSec ?? state.lookaheadSec,
          showKeyLabels: parsed.showKeyLabels ?? state.showKeyLabels,
          showNoteLabels: parsed.showNoteLabels ?? state.showNoteLabels,
          noteNaming:
            parsed.noteNaming === "solfege" || parsed.noteNaming === "letter"
              ? parsed.noteNaming
              : state.noteNaming,
          noteHighlightEnabled:
            parsed.noteHighlightEnabled ?? state.noteHighlightEnabled,
          qwertyPlayEnabled:
            parsed.qwertyPlayEnabled ?? state.qwertyPlayEnabled,
          qwertyBaseMidi:
            typeof parsed.qwertyBaseMidi === "number"
              ? clampQwertyBaseMidi(parsed.qwertyBaseMidi)
              : state.qwertyBaseMidi,
          previewStartMode: parsed.previewStartMode ?? state.previewStartMode,
          previewAudioEnabled:
            parsed.previewAudioEnabled ?? state.previewAudioEnabled,
          keyboardVignette: parsed.keyboardVignette ?? state.keyboardVignette,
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
