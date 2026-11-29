<div align="center">
  <img src="./src-tauri/icons/128x128.png" alt="Aurelia Icon" width="96" height="96" />
  <h1>Aurelia</h1>
  <p>
    <strong>A fast, native desktop MIDI piano visualizer and practice studio.</strong><br />
    Built with Tauri 2, Rust, React, and Three.js.
  </p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-2.0-24C8DB?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Rust-Audio%20%26%20MIDI-DEA584?style=flat-square&logo=rust&logoColor=black" alt="Rust" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 19" />
    <img src="https://img.shields.io/badge/Three.js-WebGL-000000?style=flat-square&logo=threedotjs&logoColor=white" alt="Three.js" />
  </p>

  <br />

  <img src="./assets/preview.webp" alt="Aurelia 3D Piano Waterfall Preview" width="100%" />
</div>

<br />

## ✨ Features

- **3D Stage & Custom Backdrops:** 60fps instanced waterfall and 88-key piano with selective bloom, hit particles, measure lines, customizable themes, **custom background images & shaders** (with Ink filter & VFX layer controls), and **Scientific or Solfège (Do Re Mi)** note labels.
- **Native Rust Audio Engine:** Low-latency SoundFont synthesis (`cpal` + `rustysynth`) with bundled `SalamanderGrandPiano-V3-Lite.sf2`, custom `.sf2` import, split song/keyboard volume controls, and offline **WAV / MP3** export.
- **Study & Practice Tools:** **Wait-for-Input** mode with chord grouping, **Melody-Only** practice (with optional harmony muting), hand separation, tempo scaling (`0.25x–2.0x`), transposition, A–B loops, and count-in.
- **Hardware, Mouse & QWERTY Input:** Plug-and-play USB MIDI (`midir`) with sustain (`CC64`), range dimming for `25–88` key controllers, and a **QWERTY piano layout** with keycap hints and octave shifting.
- **Library, Online Search & Studio:** Folder-watched SQLite library with hover previews, **Online MIDI Search**, **Free Play** with metronome and live recording, rebindable shortcuts (`⌘/`), and **in-app auto-updates** with release notes.

---

## 🚀 Getting Started

**Prerequisites:** Node.js 18+ and Rust (`rustup` / `cargo`).

```bash
npm install
npm run tauri dev
```

### Checks & Production Build

```bash
npx tsc --noEmit
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npm run tauri build
```

---

## 📄 License & Attributions

Licensed under the [GNU General Public License v3.0](./LICENSE). See [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) for open-source library and SoundFont attributions.
