import type { NoteStyleId } from "@/components/stage/noteShader";
import {
  DEFAULT_STAGE_BACKDROP,
  normalizeBackdropConfig,
  type StageBackdropConfig,
} from "@/types/backdrop";

export type VfxLayer = "stars" | "sparks" | "rays";

export interface VfxToggles {
  stars: boolean;
  sparks: boolean;
  rays: boolean;
}

export interface GraphicsConfig {
  enabled: boolean;
  presetId: string;
  rightHandColor: string;
  leftHandColor: string;
  noteStyle: NoteStyleId;
  noteGlowEnabled: boolean;
  vfx: VfxToggles;
  stageGlowEnabled: boolean;
  reactiveBackdropEnabled: boolean;
  backdrop: StageBackdropConfig;
}

export const DEFAULT_GRAPHICS_CONFIG: GraphicsConfig = {
  enabled: true,
  presetId: "midnight-opal",
  rightHandColor: "#7dd3fc",
  leftHandColor: "#a78bfa",
  noteStyle: "classic",
  noteGlowEnabled: true,
  vfx: { stars: true, sparks: true, rays: false },
  stageGlowEnabled: true,
  reactiveBackdropEnabled: true,
  backdrop: { ...DEFAULT_STAGE_BACKDROP },
};

const VALID_NOTE_STYLES = new Set<NoteStyleId>([
  "classic",
  "ribbon",
  "glass",
  "comet",
]);

function nonEmptyString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

export function normalizeGraphicsConfig(
  raw: Partial<GraphicsConfig> | null | undefined,
  fallback: GraphicsConfig = DEFAULT_GRAPHICS_CONFIG
): GraphicsConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...fallback,
      vfx: { ...fallback.vfx },
      backdrop: {
        ...fallback.backdrop,
        filters: { ...fallback.backdrop.filters },
      },
    };
  }

  const rawVfx =
    raw.vfx && typeof raw.vfx === "object" && !Array.isArray(raw.vfx)
      ? raw.vfx
      : null;

  const rawBackdrop =
    raw.backdrop && typeof raw.backdrop === "object" && !Array.isArray(raw.backdrop)
      ? { ...fallback.backdrop, ...raw.backdrop }
      : fallback.backdrop;

  return {
    enabled:
      typeof raw.enabled === "boolean" ? raw.enabled : fallback.enabled,
    presetId: nonEmptyString(raw.presetId, fallback.presetId),
    rightHandColor: nonEmptyString(raw.rightHandColor, fallback.rightHandColor),
    leftHandColor: nonEmptyString(raw.leftHandColor, fallback.leftHandColor),
    noteStyle:
      raw.noteStyle && VALID_NOTE_STYLES.has(raw.noteStyle)
        ? raw.noteStyle
        : fallback.noteStyle,
    noteGlowEnabled:
      typeof raw.noteGlowEnabled === "boolean"
        ? raw.noteGlowEnabled
        : fallback.noteGlowEnabled,
    vfx: {
      stars:
        typeof rawVfx?.stars === "boolean" ? rawVfx.stars : fallback.vfx.stars,
      sparks:
        typeof rawVfx?.sparks === "boolean"
          ? rawVfx.sparks
          : fallback.vfx.sparks,
      rays:
        typeof rawVfx?.rays === "boolean" ? rawVfx.rays : fallback.vfx.rays,
    },
    stageGlowEnabled:
      typeof raw.stageGlowEnabled === "boolean"
        ? raw.stageGlowEnabled
        : fallback.stageGlowEnabled,
    reactiveBackdropEnabled:
      typeof raw.reactiveBackdropEnabled === "boolean"
        ? raw.reactiveBackdropEnabled
        : fallback.reactiveBackdropEnabled,
    backdrop: normalizeBackdropConfig(rawBackdrop),
  };
}

export function parseGraphicsConfig(
  json: string | null | undefined,
  fallback: GraphicsConfig = DEFAULT_GRAPHICS_CONFIG
): GraphicsConfig | null {
  if (!json || typeof json !== "string") return null;
  try {
    const parsed = JSON.parse(json) as Partial<GraphicsConfig>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !parsed.backdrop ||
      typeof parsed.backdrop !== "object" ||
      Array.isArray(parsed.backdrop)
    ) {
      return null;
    }
    return normalizeGraphicsConfig(parsed, fallback);
  } catch {
    return null;
  }
}
