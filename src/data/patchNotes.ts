import type { PatchNoteEntry } from '../types/studio';

export const PATCH_NOTES: PatchNoteEntry[] = [
  {
    version: '2.1.0',
    date: 'Jan 1, 2027',
    title: 'Copy Vocal Pitch Overhaul (BETA): Vibrato-Safe Continuity, Maximum Isolation & Expressive Export',
    summary:
      'Focused pure-DSP upgrade to Copy Vocal Pitch for 30-second song previews and full mixes: eliminated choppy splits on held and vibrato-rich notes, softened quiet-frame gates so sung tails ring out naturally, separated slow bends from vibrato for smoother Synthesizer V export, added Maximum Isolation mode with 22.05 kHz pitch tracking, and added isolated vocal A/B/C diagnostic playback.',
    changes: [
      'Fixed held and vibrato-rich notes splitting into short choppy segments by widening the rolling-median pitch anchor, adding graduated split confirmation and onset scoop absorption, and keeping natural vibrato intact inside a single unbroken note.',
      'Replaced single-threshold quiet gating with a dual-threshold vocal tail hold and relaxed post-isolation noise-floor and dereverb floors so natural phrase endings fade out smoothly without letting weak kick or guitar intro bleed creep in.',
      'Upgraded pitch contours with 3-tap smoothing, higher sample density, and clean separation between slow scoops/glides and measured vibrato depth and rate so Synthesizer V does not double-stack vibrato wobble or sound robotic.',
      'Added mid-phrase legato gap healing, rest-only zero-anchoring during pitch curve baking, a wider breath-insertion gap threshold, doubled expression-lane sampling density on short previews, and preserved Synthesizer V glottis transitions during export.',
      'Added pure-DSP Maximum Isolation mode with decay-aware multi-tap dereverberation, longer-horizon steady-chord attenuation for loud guitars and keys, 22.05 kHz pitch tracking, and a silence-dip guard so re-sung syllables stay cleanly separated.',
      'Added contour-preserving split and merge alignment plus diagnostic A/B/C audition (Original, Isolated Vocal, Removed Backing, Pitch Guide, and Vocal + Guide) with clarity and octave-jump overlays inside the Pitch Preview modal (BETA).',
    ],
  },
  {
    version: '2.0.0',
    date: 'Dec 22, 2026',
    title: 'Rebuilt pYIN + Viterbi Vocal Pitch Engine (BETA), Multi-Site Lyric Consensus & Full-Lyric Preservation',
    summary:
      'Major pure-DSP overhaul of Song Import and Copy Vocal Pitch: replaced greedy per-frame YIN with a multi-candidate pYIN + global Viterbi melody decoder with non-destructive dropout bridging, added parallel 5-site lyric consensus for accented vocals, removed all intro-skipping so every song starts at line 1 word 1, added a built-in waveform & pitch preview modal before apply, marked Song Import tools as BETA, and fixed the Windows x64 VST3 GitHub Actions build.',
    changes: [
      'Rebuilt the vocal pitch extractor from the ground up with stereo Mid/Side 240 Hz crossover isolation, percussive transient suppression, multi-candidate probabilistic YIN (10 ms hop), and global Viterbi HMM melody decoding (zero octave-flip lock and zero flat-line clamping).',
      'Added cached frame-level re-segmentation so adjusting Dropout Bridge (default 200 ms), Note Stability, Min Note Length, or Octave Shift updates sustained note blocks instantly without re-decoding audio.',
      'Added parallel 5-site lyric consensus (Genius, AZLyrics, LRCLIB, SongLyrics, lyrics.ovh) with Needleman-Wunsch line alignment, word-level majority voting, editorial tie-breaking, and a disputed-line source switcher to fix accented or regional mishearings while keeping LRCLIB timestamps intact.',
      'Removed all intro-skipping, lead-jump shifting, and lyric slicing so 100% of imported lyrics remain from line 1, word 1. Exact preview audio notes anchor onto the matched chorus window while surrounding verses and outro keep their exact LRC windows with melodic motif-adapted contours.',
      'Added a built-in Waveform & Pitch Preview modal (BETA) with high-DPI waveform + continuous Viterbi F0 trace + sustained note blocks, Web Audio A/B audition (Original / Pitch Guide / Both), live tuning sliders, and quick Merge, Split, Octave, and Delete edits before applying.',
      'Added clear BETA tags across Song Import, the pYIN Pitch Extractor, Copy Vocal Pitch, Match Lyrics & Pitch, and the Pitch Preview modal while development continues.',
      'Fixed the GitHub Actions Windows x64 VocaStudio.vst3 build by cloning Steinberg VST3 SDK v3.7.12 into a short temp directory with recursive submodules and retry, updating CMake SMTG flags (SMTG_ENABLE_VSTGUI_SUPPORT=OFF, SMTG_CREATE_MODULE_INFO=OFF, static CRT, /utf-8), syncing moduleinfo.json and version.h to 2.0.0, and using recursive bundle discovery.',
    ],
  },
  {
    version: '1.7.9',
    date: 'Dec 20, 2026',
    title: 'Windows Updater Handshake & Relaunch Fix',
    summary:
      'Fixed the "Updater handshake timed out" error when running Restart & Apply on Windows by fixing cmd.exe launch quoting, writing the startup handshake immediately on entry, replacing fragile config redirection with a safe .cmd config script, fixing relaunch path resolution, and adding a native ShellExecute fallback.',
    changes: [
      'Fixed cmd.exe /d /c start launch quoting (removed nested cmd.exe, /s quote stripping, and triple-quoted script path) so Windows reliably opens the visible VocaStudio Updater console window.',
      'Added Electron shell.openPath (native Windows ShellExecuteW) as the primary fallback before explorer.exe, plus exit-code logging for both launchers.',
      'Updated apply-update.cmd to write apply-update-started.flag and an early log entry immediately on line 3 using %~dp0 before reading config.',
      'Replaced the fragile set /p redirected config block with a safe call apply-update-config.cmd script (with DisableDelayedExpansion and %% escaping) so spaces, parentheses, &, !, and % in user folder paths are preserved cleanly.',
      'Fixed a Windows batch bug where VS_LAUNCH_EXE remained empty on patch updates (nested if ... else), and flattened multi-line parenthesized blocks in rollback, logging, and result writing.',
      'Bumped app, updater, and VST3 plugin versions to 1.7.9.',
    ],
  },
  {
    version: '1.7.8',
    date: 'Dec 20, 2026',
    title: 'Exact Vocal Pitch Copy, Stereo Vocal Isolation & LRC Preview Alignment',
    summary:
      'Rebuilt the song-preview vocal pitch import pipeline so blocks follow the real sung melody and stretched note lengths instead of flattening into a straight line or locking onto bass drones, and added deterministic LRC timestamp matching for 30-second song previews.',
    changes: [
      'Upgraded stereo vocal isolation with a steep 2nd-order Butterworth biquad crossover at 240 Hz, a stereo-only 185 Hz highpass vocal filter, and pre-attenuation formant gating (380–2800 Hz centered vocal energy vs. full-band 70–240 Hz bass) while keeping mono/acapella stems untouched.',
      'Fixed melody flattening in Copy Vocal Pitch by removing the 5-semitone median clamp during octave smoothing, tightening YIN sub-harmonic checks, adding 2-frame pitch hysteresis, and scoring candidate passes by melodic clarity, pitch diversity, and coverage instead of raw blip count.',
      'Preserved exact note lengths and vocal timing (skipping only the intro): removed the 4.5-beat tracker merge cap, the 6.0-beat placer cap, internal pause compaction, and voicebank max-note truncation when copying vocal pitch, and preserved real vibrato and melisma pitch curves.',
      'Added deterministic LRC-to-preview window matching (previewAligner) so 30-second chorus/hook previews match their exact mid-song LRC lines instead of mapping full-song line 1 onto the clip, aligning syllables strictly onto each line’s sung notes without flat tiling.',
      'Fixed Copy Vocal Pitch accidentally overlaying imported songs onto unrelated starter lyrics in the left rail when song LRC timestamps are available, locked YIN tracking BPM to the resolved song BPM, and added matched-window / max-hold readouts plus a flat-drone warning banner.',
      'Bumped app, updater, and VST3 plugin versions to 1.7.8.',
    ],
  },
  {
    version: '1.7.7',
    date: 'Dec 20, 2026',
    title: 'Pure-DSP Cleanup, VST3 GitHub Actions Build Fix & Stability Sweep',
    summary:
      'Removed all remaining AI and neural terminology from the active app and voicebank catalog (preserving Synthesizer V vocal modes and historical patch notes), fixed the C++/CMake errors breaking GitHub Actions VST3 builds, and resolved playback, plugin voice, loop-boundary, and typing bugs.',
    changes: [
      'Removed AI, neural, and legacy model references across UI copy, voicebank labels, synth parameter descriptions, tests, and config comments — keeping all Synthesizer V official vocal modes and historical patch notes intact.',
      'Renamed the OpenUTAU continuous-curve mode to Continuous Curves with automatic backward-compatible migration for existing .vsp files and saved browser arrangements.',
      'Fixed the native VocaStudio.vst3 C++ build on GitHub Actions by moving Steinberg SDK header includes out of the VocaStudio namespace to global scope, adding the missing cmake SDK submodule, calling smtg_enable_vst3_sdk(), adding explicit standard/SDK headers, adding Windows NOMINMAX/WIN32_LEAN_AND_MEAN guards, and restricting macOS bundle setup to macOS.',
      'Fixed VST3 runtime edge cases: overlapping same-pitch notes now release by noteId first, notes ending right on the loop boundary wrap their NoteOff cleanly to beat 0, and host bus/output pointers are null-guarded.',
      'Hardened audio transport playback with play-token guards in both the lookahead scheduler and animation loop to prevent duplicate scheduling during rapid stop/restart clicks.',
      'Added an explicit favicon link in index.html, replaced loose untyped responses in the shared song-link resolver with strict TypeScript interfaces, and bumped release/plugin version metadata to 1.7.7.',
    ],
  },
  {
    version: '1.7.6',
    date: 'Dec 19, 2026',
    title: 'Visible Windows Updater Helper, Startup Handshake & Update Log Diagnostics',
    summary:
      'Fixed Restart & Apply closing VocaStudio without updating or reopening by switching from hidden PowerShell to a visible, PowerShell-free Windows updater window with a startup handshake, rollback, and in-app log controls.',
    changes: [
      'Replaced the hidden PowerShell (.ps1) updater with a visible, PowerShell-free Windows batch helper (apply-update.cmd) that shows live 5-step progress, works even if PowerShell policies block .ps1 scripts, and avoids slow cold-start timeouts.',
      'Added a startup handshake check (apply-update-started.flag) with an Explorer fallback launcher: VocaStudio now verifies the updater window actually started before closing, so it stays open with an error message instead of silently exiting.',
      'Added exact PID waiting, Chromium/single-instance lock settle time, retry loops for antivirus locks, SHA-256 verification via Windows certutil (with byte-size fallback), automatic backup rollback, and unconditional VocaStudio.exe relaunch even after an error.',
      'Added built-in tar.exe extraction for full zip updates (with PowerShell Expand-Archive fallback) and cleared updater environment variables before relaunching.',
      'Added temporary ZIP preview folder detection to warn users who launch VocaStudio.exe straight from inside an unextracted archive.',
      'Added View Log, Open Log File, and Open Updates Folder controls directly inside the Desktop App & Updates panel.',
    ],
  },
  {
    version: '1.7.5',
    date: 'Dec 19, 2026',
    title: 'Exact BPM & Key Detection, Genius.com Lyrics, Vocal Melody Overhaul & Kevin (Synth V)',
    summary:
      'Fixed exact BPM matching across song links and audio tracking, eliminated straight-line short notes on Copy Vocal Pitch, added Genius.com lyrics extraction, overhauled monophonic vocal detection for full mixes, and added Kevin under Synthesizer V.',
    changes: [
      'Exact BPM & key resolution: added ReccoBeats audio-features lookup (via Spotify track ID or Deezer ISRC) because Deezer frequently returns bpm: 0, fixed missing BPM on search-query imports, added 1-decimal BPM precision across Song Import, Tempo input, and MIDI imports, and completed all 24 keys in the Key & Scale selector.',
      'Rebuilt the audio tempo & meter estimator with a 100 Hz dual-band onset flux envelope (kick/low + snare/high), 55–200 BPM harmonic comb autocorrelation, and parabolic peak interpolation to eliminate ±5–9 BPM lag-rounding errors.',
      'Added Genius.com lyrics extraction with a depth-tracking HTML parser that strips contributor banners and [Verse]/[Chorus] headers, supports direct Genius URLs and search queries (plus optional GENIUS_ACCESS_TOKEN on hosted servers), and falls back cleanly to LRCLIB and lyrics.ovh when Genius blocks datacenter IPs.',
      'Overhauled Copy Vocal Pitch & YIN monophonic vocal detection: added stereo Mid/Side center-channel vocal enhancement, widened vocal bandpass to 85–2400 Hz (82–1100 Hz vocal range), switched to classic unwindowed YIN with sub-harmonic octave checks and 3-pass adaptive thresholds, and replaced static mean splitting with rolling-median segmentation.',
      'Fixed straight-line / uniform short note lengths when copying vocal pitch by capping held-note subdivisions, preserving real varied note durations, and cycling full extracted melodic phrases when lyrics exceed the detected note count.',
      'Added Kevin (Dreamtonics) as a targeted voicebank under Synthesizer V (C3–C5, English ARPAbet, Belt/Clear/Soft/Solid/Mellow modes).',
      'Fixed stale resolved BPM overriding newly loaded local audio files and added Spotify direct track-ID extraction to recover from Odesli 401 errors.',
    ],
  },
  {
    version: '1.7.4',
    date: 'Dec 19, 2026',
    title: 'Windows Desktop Auto-Updater Apply & Portable .exe Fixes',
    summary:
      'Fixed the desktop app closing without applying updates or relaunching after clicking Restart & Apply, and added proper single-file Portable .exe self-update support.',
    changes: [
      'Fixed Windows PowerShell updater launch reliability: switched to the full System32 PowerShell path, hidden detached execution with spawn/error checks, and a JSON config file passed via environment variable to eliminate path-quoting issues.',
      'Added subprocess shutdown detection and retry loops when replacing app.asar (or full zip files) so lingering Chromium/GPU handles or antivirus scans no longer abort the swap.',
      'Added Unblock-File, WorkingDirectory relaunching, explorer.exe fallback relaunch, post-swap SHA-256 verification, and persistent update logs (apply-update.log / apply-update-result.json) surfaced in the Desktop App panel.',
      'Added single-file Portable .exe detection and self-update support (VocaStudio-Portable-*.exe via GitHub Releases) instead of trying to patch the ephemeral %TEMP% extraction folder.',
      'Added an in-app Applying & Restarting state and a confirmation banner showing the version you updated from.',
    ],
  },
  {
    version: '1.7.3',
    date: 'Dec 19, 2026',
    title: 'Native VST3 Plugin Bridge & FL Bridge Renamed to VST3',
    summary:
      'Replaced the FL Studio localhost HTTP server with a Steinberg VST 3.7+ compatible C++17 plugin (VocaStudio.vst3) and standard .vstpreset export for FL Studio, Synthesizer V (in VST3 hosts), and other DAWs.',
    changes: [
      'Renamed the FL Bridge navigation tab, Desktop App shortcuts, and File menu entry to VST3.',
      'Removed the embedded Electron localhost server (127.0.0.1 HTTP host) and Fruity HTML NoteBook launcher so VocaStudio opens zero network ports.',
      'Added a full C++17 Steinberg VST3 plugin project (vst3-plugin/) featuring host transport sync, sample-accurate MIDI Note Out with loop-wrap safety, live MIDI pass-through, 11 automatable parameters, and a toggleable vocal-guide preview synth.',
      'Added Steinberg .vstpreset binary export using the exact VSP1 state chunk format shared with VocaStudio.vst3, allowing instant arrangement loading inside FL Studio and DAWs paired with Synthesizer V.',
      'Updated the VST3 panel and GitHub Releases workflow to build and publish VocaStudio-VST3-Windows-x64.zip alongside the downloadable C++17 VST3 Source Kit.',
      'Kept the FL Studio 21.1+ Piano Roll .pyscript exporter available as an optional zero-plugin helper inside the VST3 panel.',
    ],
  },
  {
    version: '1.7.2',
    date: 'Dec 19, 2026',
    title: 'Synth V Audio & Phoneme Fixes, Copy Vocal Pitch Overhaul, Auto BPM/Meter & Cross-Export Fixes',
    summary:
      'Fixed Synth V audio spikes and silent notes, rebuilt YIN vocal pitch tracking for clean undistorted copying, added automatic BPM & time signature detection on song/MIDI imports, and resolved cross-engine export curve bugs.',
    changes: [
      'Fixed random audio spikes in Synthesizer V (.svp) exports: scaled tension and breathiness from percentages (-100..100) to Synth V\'s native -1..1 range, clamped loudness/pitch/tone curves, switched automation lanes to linear interpolation to stop spline overshoot, fixed vibrato depth/modulation fields (dF0Vbr / dF0VbrMod), and trimmed overlapping same-track notes.',
      'Fixed silent Synth V notes missing phonemes: Japanese notes now export valid Romaji phonemes instead of blank strings, English notes fall back cleanly if a phoneme is invalid, common pop words (yeah, woah, gonna, wanna, gotta, kinda, ooh, aah, okay) were added to the lexicon, and editing a note lyric in the Inspector automatically refreshes its phoneme.',
      'Overhauled Copy Vocal Pitch (YIN DSP tracker): upgraded to a 2-stage vocal bandpass (130–1050 Hz) with Hann windowing and adaptive noise gating, tightened clarity and octave-jump smoothing, capped pitch bends to ±65 cents, reset bent contours on subdivided syllables, and prevented stacked/overlapping notes.',
      'Added automatic BPM & time signature (4/4, 3/4, 6/8) detection and application across Song Import (Deezer track BPM + full-band onset/meter analysis) and Standard MIDI (.mid) imports.',
      'Fixed uncaught cross-export bugs: removed a 100× tension/breathiness overflow in OpenUTAU (.ustx) exports, fixed neutral-zero mapping for bipolar Synth V/OpenUTAU curves in Vocaloid 5–7 (.vpr) exports, prevented note overlaps in .vpr exports, and restored package version alignment for the Windows auto-updater and GitHub Releases.',
      'Added the in-app Windows Desktop Auto-Updater (Published Web URL + GitHub Releases, ~1 MB app.asar patch with full zip fallback, SHA-256 verification, and rollback swap) plus GitHub Actions release packaging.',
    ],
  },
  {
    version: '1.7.1',
    date: 'Dec 18, 2026',
    title: 'In-App Windows Zip Builder, FL Studio Local Host, Song Spacing Fixes & Patch Notes Modal',
    summary:
      'Fixed the Windows .zip download packaging, replaced the dead FL Studio localhost URL with a working opt-in loopback host, tightened imported song lyric note spacing, and moved Patch Notes into a centered modal.',
    changes: [
      'Fixed empty/corrupted Windows Desktop .zip downloads with Windows-native archive metadata, explicit directory entries, HTTP Range (206/416) streaming, and an 8 MiB chunked downloader with retries and ZIP integrity verification.',
      'Fixed FL Studio localhost & Bridge: added an opt-in loopback-only (127.0.0.1) Local Host toggle in the Windows Desktop app (zero open ports by default), editable URL controls, cloud-preview auth warnings, clipboard fallback, and sanitized .pyscript / Fruity HTML launcher exports with an optional append mode.',
      'Fixed imported song lyrics spacing: stripped enhanced LRC word timestamps (<mm:ss.xx>), honored [offset:ms] tags, skipped non-lyric markers, capped stretched line durations across instrumental breaks, compacted excessive inter-line gaps, prevented stale MIDI guides from overriding LRC lyrics, and preserved LRC sync across synth/voicebank switches.',
      'Fixed audio playback startup timing on suspended AudioContext, reset the Transport bar playhead when playback ends naturally, aligned automation lane vertical drag padding, canceled late drag frames on pointer-up, cleared stale local Song Import overrides on new lookups, and closed dangling MIDI notes at end-of-track.',
      'Moved Patch Notes into a centered modal dialog opened from the header updates icon (and the Help → Patch Notes desktop menu item) with Escape-key and backdrop closing.',
    ],
  },
  {
    version: '1.7.0',
    date: 'Dec 17, 2026',
    title: 'Windows Desktop (.exe) Architecture, Native Dialogs & .vsp Projects',
    summary:
      'Restructured VocaStudio into a unified Electron + Web codebase ready to compile into a portable Windows .exe and NSIS installer with zero local port or server overhead.',
    changes: [
      'Replaced the packaged server requirement with an isolated Electron Main + Preload IPC bridge: Song Link resolution and audio stream fetching execute natively in desktop mode while falling back to web API routes in browsers.',
      'Added native Windows Open and Save File Explorer dialogs across all synthesizer exports (.svp, .ustx, .vpr, .vsqx, .mid, .midi, .pyscript), MIDI guide imports, and local audio/.lrc loading.',
      'Introduced portable VocaStudio Project (.vsp) files with File menu integration, Ctrl+O / Ctrl+S / Ctrl+Shift+S shortcuts, and Windows .vsp file association support.',
      'Configured relative Vite asset bundling (base: "./"), esbuild main/preload CJS compilation, and electron-builder Windows portable + NSIS installer targets.',
    ],
  },
  {
    version: '1.6.0',
    date: 'Dec 17, 2026',
    title: 'Zero-AI Harmonic Prosody, Canvas Overhaul & Multi-Provider Song Import',
    summary:
      'Removed all cloud AI dependencies, rebuilt the Piano Roll & Web Audio engine for ultra-low-spec devices, and introduced the multi-provider Song Import tab with deterministic YIN DSP vocal pitch copying.',
    changes: [
      'Added Song Import tab: resolve song URLs or Artist–Title queries across Spotify, Apple Music, YouTube, SoundCloud, Bandcamp, Deezer, Tidal, Audiomack, Vimeo, Archive.org, Genius, LRCLIB, or direct audio/.lrc links (plus local audio & .lrc upload).',
      'Built an in-browser YIN F0 Vocal Pitch Tracker with 8–11kHz vocal bandpass filtering, octave-jump median smoothing, micro-contour & vibrato extraction, and automatic BPM estimation to copy real vocal melodies onto any lyric set.',
      'Rebuilt the Piano Roll & Automation Lane onto viewport-culled HTML5 <canvas> layers with a decoupled rAF playhead, E2–E6 range expansion, and a 180ms lookahead Web Audio scheduler + Eco Mode.',
      'Upgraded deterministic phrasing to the VocaStudio Harmonic Prosody & Contour algorithm and fixed numeric input clamping, SynthV NaN curve safety, and VSQx/OpenUTAU edge cases.',
    ],
  },
  {
    version: '1.5.3',
    date: 'Dec 3, 2026',
    title: 'OpenUTAU .ustx Import Fix & Synthesizer V Audible JP Export',
    summary:
      'Fixed OpenUTAU .ustx deserialization errors on import and resolved silent audio when exporting Japanese arrangements to Synthesizer V (.svp).',
    changes: [
      'Fixed Synthesizer V (.svp) voicing curve default from 0 (muted) to 1.0 (fully voiced), restored genuine SynthV database metadata on cross-exports, and normalized Japanese notes to Hiragana with clean G2P/languageOverride handling.',
      'Fixed OpenUTAU (.ustx) YAML schema compatibility: replaced legacy note_expressions with phoneme_expressions + phoneme_overrides, emitted explicit [] for empty curves/notes/wave_parts so YamlDotNet never reads nulls, and removed deprecated root timing keys.',
      'Switched default exported .ustx track setup to OpenUtau.Core.DefaultPhonemizer + CLASSIC renderer with cross-engine lane curve mapping (pitd, tenc, brec, genc, dyn) and Kanji-to-Kana adaptation so projects open error-free before assigning local voicebanks.',
    ],
  },
  {
    version: '1.5.2',
    date: 'Dec 1, 2026',
    title: 'Piapro Studio Locked VSQx Phonemes & Full Yamaha EN X-SAMPA',
    summary:
      'Fixed English pronunciation loss in Piapro Studio by locking exported .vsqx phoneme tags (<p lock="1">) and expanding Yamaha English X-SAMPA centering diphthongs and rhotics.',
    changes: [
      'Added lock="1" on every <p> phoneme tag in exported .vsqx files so Piapro Studio and VOCALOID4 preserve exported pronunciations verbatim instead of stripping or overwriting split syllables.',
      'Collapsed English vowel+R sequences into authentic Yamaha EN X-SAMPA centering diphthongs (e.g. "there" -> D e@, "here" -> h I@, "more" -> m O@, "your" -> j U@, "star" -> s t Q@) and mapped short open vowels to Q.',
      'Removed invalid ARPAbet fallback leakage ("ax" -> "@") and enforced strict post-conversion validation against the official Yamaha EN/JP X-SAMPA inventory.',
      'Cross-synthesizer .vsqx exports from SynthV, OpenUTAU, or Vocaloid 5–7 automatically translate notes into valid locked Yamaha X-SAMPA before writing XML.',
    ],
  },
  {
    version: '1.5.1',
    date: 'Dec 1, 2026',
    title: 'Engine-Exact Vocal Phonetic Parser & Voicebank Block Splitting',
    summary:
      'Adapted syllable/mora block splitting and phonetic transcription directly to each targeted synthesizer and voicebank so Piapro Studio, Vocaloid, Synthesizer V, and OpenUTAU pronounce every lyric cleanly offline.',
    changes: [
      'Added full Yamaha X-SAMPA phonetic encoding for Piapro Studio and Vocaloid 4–7 (EN & JP), preserving braces and X-SAMPA symbols cleanly in exported .vsqx and .vpr files.',
      'Japanese-only voicebanks (Hatsune Miku V4X, Kagamine Rin, v flower V4, Defoko, Momone Momo, Adachi Rei, Kasane Teto UTAU, Mai, Haruka, Kaori, Ken) automatically transliterate and split English lyrics into pronounceable Japanese Hiragana mora blocks.',
      'English-capable Piapro/Vocaloid voicebanks simplify heavy multi-consonant codas cleanly for diphone compatibility and enforce minimum duration floors.',
      'Added SynthV ARPAbet/Romaji formatting, OpenUTAU contextual VCV alias chaining (- さ, a く), Defoko 1.5-beat sample length limits, and lossless round-trip adaptation when switching engines or voicebanks.',
    ],
  },
  {
    version: '1.5.0',
    date: 'Dec 1, 2026',
    title: 'Instant Deterministic Vocal Placement & MIDI Melody Engine',
    summary:
      'Replaced cloud AI generation with a 100% instant, zero-latency deterministic vocal block placement and curve synthesis engine featuring contour presets and Standard MIDI guide import.',
    changes: [
      'Replaced all Gemini AI calls with instant local syllable/mora segmentation (English vowel-cluster splitting + Japanese Hiragana/Katakana/Romaji mora parsing) with zero network latency or quota limits.',
      'Added Vocal Placement Rules: 5 scale-locked Melodic Contours (Arch Phrase, Ascending Chorus, Stepwise Lyrical, Syncopated Pop Hook, Steady/Talk-Sing), 4 Rhythmic Densities, and configurable Auto-Breath markers.',
      'Added in-browser .mid / .midi melody import: snaps 100% of tokenized syllables directly onto imported MIDI guide pitches and timing while adapting pitch range to the active Target Voicebank.',
      'Instant Recalibrate now drives all cross-synthesizer and voicebank parameter translations cleanly offline.',
    ],
  },
  {
    version: '1.4.3',
    date: 'Dec 1, 2026',
    title: 'Flash Lite Primary Routing, Single-Pass Phrasing & Instant Calibration',
    summary:
      'Prioritized fast Flash Lite routing with quota cooldown protection, expanded single-pass lyric coverage to 16 lines, and made synthesizer/voicebank recalibration instantaneous with optional AI polish.',
    changes: [
      'Switched default phrasing generation to Flash Lite (minimal thinking) with fast 1-retry failover and automatic 429 quota cooldown so requests no longer stall retrying an exhausted model.',
      'Expanded single-pass arrangement to 16 lines / 160 tokens per request, cutting API calls and latency significantly on full verses and choruses.',
      'Added Instant Recalibrate: switching Target Synthesizers or Voicebanks immediately translates automation curves, folds out-of-range notes, and updates official voicebank settings locally in <20ms.',
      'Kept optional AI Polish Curves in the Tuning panel for on-demand cloud refinement of syllable phrasing nuances.',
    ],
  },
  {
    version: '1.4.2',
    date: 'Dec 1, 2026',
    title: 'Dynamic Target Voicebanks, Resilient Retry & Flash Lite Fallback',
    summary:
      'Added engine-synced Target Voicebank selection driven by official vocal parameters, automatic exponential-backoff retries with Flash Lite fallback on 503 demand spikes, and one-click retry recovery.',
    changes: [
      'Added a dynamic Target Voicebank selector synced to each synthesizer (SOLARIA, Kasane Teto, Eleanor Forte, Defoko, Momone Momo, Adachi Rei, Amy/Chris/Kaori/Ken, Haruka/Sarah/Akito/Allen, v flower V4, Hatsune Miku V4X, Megurine Luka V4X, and more).',
      'Generation and Piano Roll range indicators now enforce each voicebank’s official vocal pitch range, tempo sweet spot, and signature parameter traits (Vocal Modes, EVEC, GWL, flags).',
      'Added exponential-backoff retry and automatic fallback handling whenever cloud endpoints experienced 503 high-demand spikes.',
      'Optimized multi-section arrangement to balanced 8-line chunks to maintain full-song continuity.',
      'Replaced raw upstream JSON errors with readable studio alerts featuring a one-click Retry button.',
    ],
  },
  {
    version: '1.4.1',
    date: 'Nov 30, 2026',
    title: 'Classic Piano Keys, VSQx/VPR Fixes, MIDI Export & Full-Song Chunking',
    summary:
      'Styled the piano roll with classic labeled white/black keys, fixed .vsqx/.vpr imports for Vocaloid 4/6 & Piapro Studio, added .mid/.midi exports, and enabled full-song lyric arrangement past bar 17.',
    changes: [
      'Styled Piano Roll keys with classic ivory white and piano-black colors, full note labels (C3–C6) on every key, and expanded visible range to MIDI 48–84.',
      'Rebuilt .vsqx (strict Yamaha VSQ4 schema with vVoiceTable, mixer, sPlug, pStyle, singer, valid single-letter CC codes) and hardened .vpr for Vocaloid 4/5/6/7 and Piapro Studio.',
      'Added automatic multi-chunk lyric arrangement so 100% of imported verses, choruses, and bridges arrange seamlessly end-to-end.',
      'Added Standard MIDI (.mid) and Clean MIDI (.midi) directly in the cross-format export grid with Note-Off collision protection and Time Signature meta-events.',
      'Widened timeline zoom-out (down to 24 px/beat) and added progressive Web Audio node cleanup with 3/4 and 6/8 metronome support.',
    ],
  },
  {
    version: '1.4.0',
    date: 'Nov 30, 2026',
    title: 'VocaStudio Rebrand, 7-Synth Support & Windows Shortcuts',
    summary:
      'Expanded preset compatibility to 7 vocal synthesizers, added universal cross-format exports, and introduced full Windows DAW keyboard shortcuts with 50-step Undo/Redo.',
    changes: [
      'Rebranded to VocaStudio with the installed version displayed cleanly in the top studio bar.',
      'Added OpenUTAU (.ustx YAML) with DiffSinger AI, Classic VCV, and English ARPAsing modes.',
      'Added Vocaloid 5 (Attack/Release, Exciter, Air, Character) and Vocaloid 7 (Next-Gen Neural AI) presets.',
      'Unlocked cross-synthesizer exports (.svp, .ustx, .vpr, .vsqx, .mid, .pyscript) regardless of active preset.',
      'Added Windows keyboard shortcuts: Ctrl+Z Undo, Ctrl+Y / Ctrl+Shift+Z Redo, Space Play/Pause, Delete, Arrow pitch/beat nudge, Ctrl+D Duplicate, and Ctrl+S Save.',
    ],
  },
  {
    version: '1.3.0',
    date: 'Nov 30, 2026',
    title: 'FL Studio Piano Roll Script & Native Bridge',
    summary:
      'Added direct FL Studio 21.1+ Piano Roll Python script (.pyscript) generation and Fruity HTML NoteBook launcher support.',
    changes: [
      'Exports flpianoroll scripts with exact PPQ tick calculation, consonant pre-attack offsets, and color-coded breath markers.',
      'Added the FL Bridge drawer for docking inside FL Studio via Fruity HTML NoteBook.',
      'Added a compact Patch Notes tab in the right studio panel for quick release tracking.',
    ],
  },
  {
    version: '1.2.0',
    date: 'Nov 24, 2026',
    title: 'Engine-Specific Parameter & Tuning Engine',
    summary:
      'Separated tuning intelligence into distinct parameter models for Synthesizer V, Vocaloid 6, Vocaloid 4, and Piapro Studio.',
    changes: [
      'Synthesizer V: Pitch Deviation, Loudness, Tension, Breathiness, Tone Shift, and Mouth Opening.',
      'Vocaloid 6: VOCALOID:AI Direction, Air, Formant, Character, DYN, and PIT lanes.',
      'Vocaloid 4 & Piapro Studio: DYN, PIT, VEL, BRE, CLE/GWL, OPE, and per-note EVEC tags.',
    ],
  },
  {
    version: '1.1.0',
    date: 'Nov 18, 2026',
    title: 'Bilingual EN/JP Phrasing & Web Audio Audition',
    summary:
      'Introduced English syllable + Japanese mora segmentation and real-time formant-filtered pitch-curve playback.',
    changes: [
      'Automatic breath pause insertion ("br") and consonant anticipation timing (-15ms to -45ms).',
      'Live SVG pitch curve overlay with scoop, overshoot, glissando, and vibrato shapes.',
      'Built-in Web Audio dual-oscillator vocal formant preview with quarter-beat metronome.',
    ],
  },
];

export const APP_VERSION = PATCH_NOTES[0].version;
