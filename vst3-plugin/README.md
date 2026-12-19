# VocaStudio VST3 Plugin (`VocaStudio.vst3`)

Zero-localhost **VST3 Instrument & MIDI Bridge** plugin for **FL Studio**, **Synthesizer V** (paired in any VST3 host or via `.vstpreset`/`.svp`), **Reaper**, **Cubase**, **Ableton Live**, and any VST 3.7+ compatible DAW.

## Plugin Identifiers

- **Processor Class ID (FUID):** `564F434153545544494F50524F433031`
- **Controller Class ID (FUID):** `564F434153545544494F4354524C3031`
- **Category:** `Instrument|Synth`
- **State Format:** `VSP1` binary chunk inside standard Steinberg `.vstpreset` (`Comp` chunk) and DAW project state (`getState` / `setState`).

## Capabilities

- **Zero Localhost Ports:** Replaces the old local HTTP server completely. No firewall prompts, no port conflicts, and no ASIO locks.
- **Host Transport Sync:** Follows DAW play/stop, BPM, and playhead seeks (`ProcessContext::projectTimeMusic`).
- **Sample-Accurate MIDI Output:** Emits `kNoteOnEvent` / `kNoteOffEvent` on the VST3 Event Out bus with loop-wrap safety and live pass-through of incoming MIDI.
- **Optional Guide Audio Synth:** Built-in polyphonic vocal-guide preview synth (toggleable with the **Preview Audio** parameter so you can silence it when routing MIDI directly into Synthesizer V or another instrument).
- **Automatable Parameters:** Preview Audio, Master Gain, Transpose (-24..+24 st), Tension, Breathiness, Mouth Opening, Vibrato Depth, Host Tempo Sync, Internal BPM, Loop Arrangement, Loop Bars.

## Installing on Windows

1. Extract `VocaStudio-VST3-Windows-x64.zip`.
2. Copy the **`VocaStudio.vst3`** folder into:
   `C:\Program Files\Common Files\VST3\`
3. Open **FL Studio** → `Options → Manage Plugins → Find installed plugins`.
4. Load **VocaStudio** in your Channel Rack or Patcher, then load a `.vstpreset` exported from the **VST3** tab in VocaStudio.
5. For **Synthesizer V Studio**: route **VocaStudio.vst3**'s MIDI Out to **Synthesizer V Studio Plugin** inside your DAW (Patcher/Track routing), or export `.svp` directly when editing standalone in Synthesizer V Studio.

## Building From Source

Requires CMake 3.20+ and a C++17 compiler (Visual Studio 2022 on Windows, Xcode on macOS, or GCC/Clang on Linux).

```powershell
# Windows (PowerShell)
.\build-vst3.ps1
```

```bash
# macOS / Linux
chmod +x build-vst3.sh
./build-vst3.sh
```

The standalone C++ state codec and scheduler tests can be run directly without the SDK:

```bash
g++ -std=c++17 -O2 -Isource source/vsp_state.cpp tests/test_vsp_state.cpp -o test_vsp_state
./test_vsp_state
```
