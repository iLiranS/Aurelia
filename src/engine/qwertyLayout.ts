export interface QwertyKeySpec {
  code: string;
  label: string;
  semitoneOffset: number;
  row: "lower" | "upper";
}

export const QWERTY_MIN_BASE_MIDI = 24; // C1 (span C1..G3)
export const QWERTY_MAX_BASE_MIDI = 72; // C5 (span C5..G7, 72 + 31 = 103 <= 108)
export const QWERTY_DEFAULT_BASE_MIDI = 48; // C3 (span C3..G5)
export const QWERTY_SPAN_SEMITONES = 31; // 32 keys inclusive (0..31)

export const QWERTY_KEY_SPECS: readonly QwertyKeySpec[] = [
  // Lower row: 1 full octave (offsets 0..11, default C3–B3)
  { code: "KeyZ", label: "Z", semitoneOffset: 0, row: "lower" },
  { code: "KeyS", label: "S", semitoneOffset: 1, row: "lower" },
  { code: "KeyX", label: "X", semitoneOffset: 2, row: "lower" },
  { code: "KeyD", label: "D", semitoneOffset: 3, row: "lower" },
  { code: "KeyC", label: "C", semitoneOffset: 4, row: "lower" },
  { code: "KeyV", label: "V", semitoneOffset: 5, row: "lower" },
  { code: "KeyG", label: "G", semitoneOffset: 6, row: "lower" },
  { code: "KeyB", label: "B", semitoneOffset: 7, row: "lower" },
  { code: "KeyH", label: "H", semitoneOffset: 8, row: "lower" },
  { code: "KeyN", label: "N", semitoneOffset: 9, row: "lower" },
  { code: "KeyJ", label: "J", semitoneOffset: 10, row: "lower" },
  { code: "KeyM", label: "M", semitoneOffset: 11, row: "lower" },

  // Upper row: 1 octave + fifth (offsets 12..31, default C4–G5)
  // Physical gaps at 4 (E-F), 8 (B-C), and - (E-F) match piano black-key geometry
  { code: "KeyQ", label: "Q", semitoneOffset: 12, row: "upper" },
  { code: "Digit2", label: "2", semitoneOffset: 13, row: "upper" },
  { code: "KeyW", label: "W", semitoneOffset: 14, row: "upper" },
  { code: "Digit3", label: "3", semitoneOffset: 15, row: "upper" },
  { code: "KeyE", label: "E", semitoneOffset: 16, row: "upper" },
  { code: "KeyR", label: "R", semitoneOffset: 17, row: "upper" },
  { code: "Digit5", label: "5", semitoneOffset: 18, row: "upper" },
  { code: "KeyT", label: "T", semitoneOffset: 19, row: "upper" },
  { code: "Digit6", label: "6", semitoneOffset: 20, row: "upper" },
  { code: "KeyY", label: "Y", semitoneOffset: 21, row: "upper" },
  { code: "Digit7", label: "7", semitoneOffset: 22, row: "upper" },
  { code: "KeyU", label: "U", semitoneOffset: 23, row: "upper" },
  { code: "KeyI", label: "I", semitoneOffset: 24, row: "upper" },
  { code: "Digit9", label: "9", semitoneOffset: 25, row: "upper" },
  { code: "KeyO", label: "O", semitoneOffset: 26, row: "upper" },
  { code: "Digit0", label: "0", semitoneOffset: 27, row: "upper" },
  { code: "KeyP", label: "P", semitoneOffset: 28, row: "upper" },
  { code: "BracketLeft", label: "[", semitoneOffset: 29, row: "upper" },
  { code: "Equal", label: "=", semitoneOffset: 30, row: "upper" },
  { code: "BracketRight", label: "]", semitoneOffset: 31, row: "upper" },
];

export const QWERTY_KEY_CODE_SET: ReadonlySet<string> = new Set(
  QWERTY_KEY_SPECS.map((spec) => spec.code)
);

const CODE_TO_OFFSET = new Map<string, number>();
const OFFSET_TO_LABEL: (string | null)[] = Array.from(
  { length: QWERTY_SPAN_SEMITONES + 1 },
  () => null
);

for (const spec of QWERTY_KEY_SPECS) {
  CODE_TO_OFFSET.set(spec.code, spec.semitoneOffset);
  OFFSET_TO_LABEL[spec.semitoneOffset] = spec.label;
}

/**
 * Snaps a raw MIDI number to the nearest octave C in [QWERTY_MIN_BASE_MIDI, QWERTY_MAX_BASE_MIDI].
 */
export function clampQwertyBaseMidi(raw: number): number {
  if (!Number.isFinite(raw)) return QWERTY_DEFAULT_BASE_MIDI;
  const snapped = Math.round(raw / 12) * 12;
  return Math.max(QWERTY_MIN_BASE_MIDI, Math.min(QWERTY_MAX_BASE_MIDI, snapped));
}

/**
 * Resolves a KeyboardEvent.code to a MIDI note in [21..108] relative to baseMidi.
 */
export function getQwertyMidiForCode(
  code: string,
  baseMidi: number
): number | null {
  const offset = CODE_TO_OFFSET.get(code);
  if (offset === undefined) return null;
  const midi = baseMidi + offset;
  if (midi < 21 || midi > 108) return null;
  return midi;
}

/**
 * O(1) lookup returning the QWERTY keycap label for a MIDI note, or null if outside the active span.
 */
export function getQwertyLabelForMidi(
  midi: number,
  baseMidi: number
): string | null {
  const offset = midi - baseMidi;
  if (offset < 0 || offset > QWERTY_SPAN_SEMITONES) return null;
  return OFFSET_TO_LABEL[offset] ?? null;
}

/**
 * Formats the active 32-key QWERTY range (e.g. "C3 – G5").
 */
export function formatQwertyRange(baseMidi: number): string {
  const clamped = clampQwertyBaseMidi(baseMidi);
  const baseOct = Math.floor(clamped / 12) - 1;
  const topOct = Math.floor((clamped + QWERTY_SPAN_SEMITONES) / 12) - 1;
  return `C${baseOct} – G${topOct}`;
}
