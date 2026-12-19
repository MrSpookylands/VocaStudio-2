# VocaStudio

VocaStudio is a deterministic vocal synthesizer phrasing, tuning, and lyric-timing studio built for both the browser and a standalone Windows desktop app (`VocaStudio.exe`).

## Full Capabilities

- **Multi-Engine Vocal Synthesis Exports**:
  - **Synthesizer V** (`.svp`) with voicing curves, language overrides, ARPAbet/Romaji support.
  - **OpenUTAU** (`.ustx`) with contextual VCV alias chaining, curve mapping (`pitd`, `tenc`, `brec`, `genc`, `dyn`), and YamlDotNet-safe schema output.
  - **VOCALOID 5–7** (`.vpr`) and **VOCALOID4 / Piapro Studio** (`.vsqx`) with locked Yamaha EN/JP X-SAMPA phonemes (`<p lock="1">`).
  - **Standard MIDI** (`.mid` with lyrics & pitch bends, or clean `.midi`).
- **VST3 Plugin Integration (`VocaStudio.vst3`)**:
  - Replaces the previous localhost bridge with a zero-port Steinberg VST 3.7+ C++17 plugin (`vst3-plugin/`) for **FL Studio**, **Synthesizer V** (paired inside a VST3 host), and other DAWs.
  - Export standard **`.vstpreset`** files containing the full melody, lyrics metadata, tempo, vibrato, and expression lanes (`VSP1` state chunk).
  - Optional sanitized **Piano Roll `.pyscript`** helper for direct FL Studio 21.1+ note injection.
- **Song Import & DSP Vocal Pitch Tracking**:
  - Resolve song links or Artist–Title lookups across Spotify, Apple Music, YouTube, SoundCloud, Bandcamp, Deezer, Tidal, Audiomack, Vimeo, Archive.org, Genius, LRCLIB, or direct audio/`.lrc` URLs (plus local audio and `.lrc` upload).
  - Enhanced LRC parser that strips word-level timestamps, honors `[offset:ms]`, skips non-lyric markers, and keeps inter-line pacing natural.
  - Built-in **YIN F0 Vocal Pitch Tracker** with bandpass filtering, octave-jump smoothing, vibrato/micro-contour extraction, and BPM estimation.
- **Performance & Project Files**:
  - Viewport-culled HTML5 `<canvas>` Piano Roll and Automation Lane with decoupled `requestAnimationFrame` playhead, 180ms lookahead Web Audio scheduler, and Eco Mode.
  - Native Windows Open/Save dialogs and portable **`.vsp`** project files (`Ctrl+O`, `Ctrl+S`, `Ctrl+Shift+S`).
- **In-App Windows Desktop Auto-Updater**:
  - Checks both the **Published Web URL** and **GitHub Releases** (`owner/repo`).
  - Silent background check on launch (configurable in **Desktop App → Update Sources**), click-to-download and restart-to-apply flow, no forced overwrites.
  - Downloads a small **`app.asar` patch** when the Electron runtime matches, with automatic fallback to the full **`VocaStudio-Windows-x64.zip`** package.
  - Verifies HTTPS-only download URLs (with `localhost` exception for local testing), checks SHA-256 checksums, creates a `.bak` backup, and rolls back automatically on failure.

## GitHub Release Downloads

Every tagged release (`v*`) publishes all artifacts on the GitHub Releases page:

| Artifact | Purpose |
| --- | --- |
| `VocaStudio-Windows-x64.zip` | Ready-to-run Windows folder (extract and double-click `VocaStudio.exe`). Supports fast in-app `app.asar` patch updates. |
| `VocaStudio-Portable-<version>.exe` | Single-file portable Windows executable. |
| `VocaStudio-Setup-<version>.exe` | Windows installer with Start Menu/Desktop shortcuts and `.vsp` file association. |
| `VocaStudio-VST3-Windows-x64.zip` | Compiled `VocaStudio.vst3` plugin bundle for FL Studio, Synthesizer V (in VST3 hosts), and DAWs. |
| `VocaStudio-VST3-Source.zip` | Complete C++17 VST3 plugin source kit (CMake + Steinberg VST3 SDK v3.7.12). |
| `app.asar` | Small app-only patch asset consumed by the in-app auto-updater when the Electron runtime matches. |
| `update-manifest.json` | Version, Electron runtime version, release notes, sizes, and SHA-256 hashes for both update tracks. |
| `SHA256SUMS.txt` | Checksums for verifying every downloaded release file. |

## Publishing a New GitHub Release

1. Update `"version"` in `package.json` and add the matching entry at the top of `src/data/patchNotes.ts`.
2. Commit and push to GitHub.
3. Push a matching version tag:
   ```bash
   git tag v1.7.1
   git push origin v1.7.1
   ```
4. GitHub Actions (`.github/workflows/release.yml`) automatically builds all Windows artifacts on `windows-latest`, generates `update-manifest.json` and `SHA256SUMS.txt`, and publishes them to the GitHub Release page.

You can also trigger the workflow manually from the **Actions** tab (**Release Windows Desktop → Run workflow**).

## Local Development

```bash
# Install dependencies (Bun or npm)
bun install

# Start web app + API server on http://localhost:3000
npm run dev

# Build web bundle and Electron main/preload bundles
npm run build:desktop

# Run the Electron desktop shell in development
npm run dev:electron

# Type-check
npm run lint
```

To build release metadata from an already-unpacked Windows folder:

```bash
node scripts/prepare-github-release.mjs
```

Optional environment variables when building Electron releases:

- `VOCASTUDIO_GITHUB_REPO` — Default `owner/repo` baked into the desktop updater.
- `VOCASTUDIO_DEFAULT_WEB_URL` — Default published web URL baked into the desktop updater.
