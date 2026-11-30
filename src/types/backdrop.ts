export type BackdropMode = "preset" | "image" | "minimal";

export type BackdropPresetId = "aurora" | "liquid-silk" | "starfield";

export type StackableFilterId =
  | "frosted"
  | "ink"
  | "duotone"
  | "halftone"
  | "prism"
  | "crt";

export type ImageFilters = Record<StackableFilterId, number>;

export interface StageBackdropConfig {
  mode: BackdropMode;
  presetId: BackdropPresetId;
  imageFile: string | null;
  filters: ImageFilters;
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

export const DEFAULT_IMAGE_FILTERS: ImageFilters = {
  frosted: 0,
  ink: 0,
  duotone: 0,
  halftone: 0,
  prism: 0,
  crt: 0,
};

export const DEFAULT_STAGE_BACKDROP: StageBackdropConfig = {
  mode: "preset",
  presetId: "aurora",
  imageFile: null,
  filters: { ...DEFAULT_IMAGE_FILTERS },
  dim: 0.55,
};

const VALID_MODES = new Set<BackdropMode>(["preset", "image", "minimal"]);
const VALID_PRESETS = new Set<BackdropPresetId>([
  "aurora",
  "liquid-silk",
  "starfield",
]);

export function clampBackdropDim(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_STAGE_BACKDROP.dim;
  return Math.max(0.2, Math.min(0.85, raw));
}

export function clampFilterAmount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  const clamped = Math.max(0, Math.min(1, raw));
  const rounded = Math.round(clamped * 100) / 100;
  return rounded < 0.01 ? 0 : rounded;
}

export function normalizeImageFilters(
  raw: Partial<ImageFilters> | null | undefined
): ImageFilters {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_IMAGE_FILTERS };
  }
  return {
    frosted: clampFilterAmount(raw.frosted),
    ink: clampFilterAmount(raw.ink),
    duotone: clampFilterAmount(raw.duotone),
    halftone: clampFilterAmount(raw.halftone),
    prism: clampFilterAmount(raw.prism),
    crt: clampFilterAmount(raw.crt),
  };
}

export function normalizeBackdropConfig(
  raw: Partial<StageBackdropConfig> | null | undefined
): StageBackdropConfig {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_STAGE_BACKDROP,
      filters: { ...DEFAULT_IMAGE_FILTERS },
    };
  }

  const mode =
    raw.mode && VALID_MODES.has(raw.mode)
      ? raw.mode
      : DEFAULT_STAGE_BACKDROP.mode;
  const presetId =
    raw.presetId && VALID_PRESETS.has(raw.presetId)
      ? raw.presetId
      : DEFAULT_STAGE_BACKDROP.presetId;
  const imageFile =
    typeof raw.imageFile === "string" && raw.imageFile.trim().length > 0
      ? raw.imageFile.trim()
      : null;
  const filters = normalizeImageFilters(raw.filters);
  const dim =
    typeof raw.dim === "number"
      ? clampBackdropDim(raw.dim)
      : DEFAULT_STAGE_BACKDROP.dim;

  return { mode, presetId, imageFile, filters, dim };
}
