# Aurelia Project Rules

## Release & Versioning Checklist

Before cutting a new release (or tagging `vX.Y.Z` for `.github/workflows/release.yml`):

1. **Bump versions in sync:**
   - `package.json` -> `"version"`
   - `src-tauri/Cargo.toml` -> `version`
   - `src-tauri/tauri.conf.json` already references `"../package.json"` (verify it stays in sync).
   - Optional: update `FALLBACK_APP_VERSION` in `src/stores/useUpdateStore.ts` for non-Tauri browser dev mode.
2. **Update release notes (`src/data/releaseNotes.json`):**
   - Replace the entry with the new version (`version`, `date`, `summary`, `highlights[]`).
   - Keep only the current release entry—older versions are not needed in the bundle.
   - CI (`.github/workflows/release.yml`) reads `src/data/releaseNotes.json` for `releaseBody` and will fail if the bumped version is missing or has empty `highlights`.
