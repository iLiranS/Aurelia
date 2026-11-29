export type BackdropMode = "preset" | "image" | "minimal";

export type BackdropPresetId = "aurora" | "liquid-silk" | "starfield";

export type ImageFilterId =
  | "clean"
  | "frosted"
  | "ink"
  | "duotone"
  | "halftone"
  | "prism";

export interface StageBackdropConfig {
  mode: BackdropMode;
  presetId: BackdropPresetId;
  imageFile: string | null;
  filter: ImageFilterId;
  filterStrength: number;
  dim: number;
}

export interface BackgroundImageInfo {
  filename: string;
  path: string;
  thumbPath: string | null;
  thumbFailed: boolean;
  sizeBytes: number;
  modifiedMs: number;
}

export const DEFAULT_STAGE_BACKDROP: StageBackdropConfig = {
  mode: "preset",
  presetId: "aurora",
  imageFile: null,
  filter: "clean",
  filterStrength: 0.75,
  dim: 0.55,
};

const VALID_MODES = new Set<BackdropMode>(["preset", "image", "minimal"]);
const VALID_PRESETS = new Set<BackdropPresetId>([
  "aurora",
  "liquid-silk",
  "starfield",
]);
const VALID_FILTERS = new Set<ImageFilterId>([
  "clean",
  "frosted",
  "ink",
  "duotone",
  "halftone",
  "prism",
]);

const LEGACY_FILTER_MIGRATION: Record<string, ImageFilterId> = {
  reeded: "ink",
  dream: "ink",
  "night-film": "duotone",
  "crt-split": "prism",
};

export function clampBackdropDim(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STAGE_BACKDROP.dim;
  return Math.max(0.2, Math.min(0.85, raw));
}

export function clampFilterStrength(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STAGE_BACKDROP.filterStrength;
  return Math.max(0.15, Math.min(1.0, raw));
}

export function normalizeBackdropConfig(
  raw: Partial<StageBackdropConfig> | null | undefined
): StageBackdropConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_STAGE_BACKDROP };
  }

  const mode =
    raw.mode && VALID_MODES.has(raw.mode)
      ? raw.mode
      : DEFAULT_STAGE_BACKDROP.mode;
  const presetId =
    raw.presetId && VALID_PRESETS.has(raw.presetId)
      ? raw.presetId
      : DEFAULT_STAGE_BACKDROP.presetId;
  const rawFilter = raw.filter as string | undefined;
  const filter: ImageFilterId =
    rawFilter && VALID_FILTERS.has(rawFilter as ImageFilterId)
      ? (rawFilter as ImageFilterId)
      : rawFilter && rawFilter in LEGACY_FILTER_MIGRATION
      ? LEGACY_FILTER_MIGRATION[rawFilter]
      : DEFAULT_STAGE_BACKDROP.filter;
  const imageFile =
    typeof raw.imageFile === "string" && raw.imageFile.trim().length > 0
      ? raw.imageFile.trim()
      : null;
  const filterStrength =
    typeof raw.filterStrength === "number"
      ? clampFilterStrength(raw.filterStrength)
      : DEFAULT_STAGE_BACKDROP.filterStrength;
  const dim =
    typeof raw.dim === "number"
      ? clampBackdropDim(raw.dim)
      : DEFAULT_STAGE_BACKDROP.dim;

  return { mode, presetId, imageFile, filter, filterStrength, dim };
}

export function parseBackdropConfig(
  json: string | null | undefined
): StageBackdropConfig | null {
  if (!json || typeof json !== "string") return null;
  try {
    const parsed = JSON.parse(json) as Partial<StageBackdropConfig>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return normalizeBackdropConfig(parsed);
  } catch {
    return null;
  }
}
