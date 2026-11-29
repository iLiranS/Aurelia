import releaseNotesRaw from "./releaseNotes.json";

export interface ReleaseNoteEntry {
  version: string;
  date: string;
  summary?: string;
  highlights: string[];
}

export interface ParsedReleaseSection {
  heading?: string;
  paragraphs: string[];
  items: string[];
}

export const RELEASE_NOTES: ReleaseNoteEntry[] = releaseNotesRaw;

function normalizeVersion(version: string): string {
  return version.trim().replace(/^v/i, "");
}

function parseSemverTuple(version: string): [number, number, number] {
  const cleaned = normalizeVersion(version).split("-")[0] ?? "";
  const parts = cleaned.split(".").map((part) => {
    const n = Number.parseInt(part, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

/**
 * Compares two semver strings (ignoring optional leading "v").
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const [aMaj, aMin, aPatch] = parseSemverTuple(a);
  const [bMaj, bMin, bPatch] = parseSemverTuple(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPatch !== bPatch) return aPatch > bPatch ? 1 : -1;
  return 0;
}

/**
 * Returns the bundled release note entry for the given version, or null if missing.
 */
export function getReleaseNote(version: string): ReleaseNoteEntry | null {
  const target = normalizeVersion(version);
  if (!target) return null;
  return (
    RELEASE_NOTES.find((entry) => normalizeVersion(entry.version) === target) ??
    null
  );
}

/**
 * Lightweight parser for plain-text or Markdown release bodies from Tauri's update manifest.
 */
export function parseUpdateBody(body: string | null): ParsedReleaseSection[] {
  if (!body) return [];
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const sections: ParsedReleaseSection[] = [];
  let current: ParsedReleaseSection = { paragraphs: [], items: [] };

  const pushCurrent = () => {
    if (
      current.heading ||
      current.paragraphs.length > 0 ||
      current.items.length > 0
    ) {
      sections.push(current);
    }
    current = { paragraphs: [], items: [] };
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      pushCurrent();
      current = { heading: headingMatch[1].trim(), paragraphs: [], items: [] };
      continue;
    }

    const bulletMatch = line.match(/^[-*•]\s+(.+)$/);
    if (bulletMatch) {
      current.items.push(bulletMatch[1].trim());
      continue;
    }

    current.paragraphs.push(line);
  }

  pushCurrent();
  return sections;
}
