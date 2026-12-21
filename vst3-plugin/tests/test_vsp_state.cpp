#include "../source/plugin_ids.h"
#include "../source/vsp_state.h"

#include <cassert>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

using namespace VocaStudio;

int main(int argc, char** argv) {
  // 1. Round-trip VSP1 state chunk & .vstpreset binary container
  VspArrangement orig;
  orig.title = "Nightline \"Demo\"";
  orig.bpm = 132.5;
  orig.timeSignature = "4/4";
  orig.musicalKey = "F# Minor";
  orig.engine = "synthesizer-v";
  orig.voicebankName = "Solaria";
  orig.notes = {
      {"hel", "hh eh l", "en", 0.0, 0.5, 64, 108, false, 24.0, 5.6, 0.35},
      {"lo", "ow", "en", 0.5, 1.0, 67, 100, false, 30.0, 5.8, 0.4},
      {"br", "br", "en", 1.5, 0.25, 67, 60, true, 0.0, 5.5, 0.4},
      {"a", "a", "jp", 3.75, 0.5, 69, 112, false, 18.0, 5.2, 0.5},
  };
  orig.lanes = {
      {"tension", {{0.0, 12.0}, {2.0, -5.0}}},
  };
  orig.params.previewAudioEnabled = true;
  orig.params.masterGain = 0.72;
  orig.params.transposeSemitones = 2.0;
  orig.params.loopBars = 1;

  auto presetBytes = buildVstPresetBytes(orig);
  assert(presetBytes.size() > 64);
  assert(std::memcmp(presetBytes.data(), "VST3", 4) == 0);
  assert(std::memcmp(presetBytes.data() + 8, kProcessorClassIdHex, 32) == 0);

  VspArrangement decoded;
  std::string err;
  bool ok = parseVstPresetBytes(presetBytes.data(), presetBytes.size(), decoded, &err);
  if (!ok) {
    std::cerr << "FAIL parseVstPresetBytes: " << err << "\n";
    return 1;
  }
  assert(decoded.title == orig.title);
  assert(decoded.bpm == orig.bpm);
  assert(decoded.notes.size() == 4);
  assert(decoded.notes[2].isBreath == true);
  assert(decoded.lanes.size() == 1 && decoded.lanes[0].points.size() == 2);
  assert(decoded.params.transposeSemitones == 2.0);

  // 2. Reject wrong Class ID & truncated buffers safely
  auto badId = presetBytes;
  badId[10] = 'X';
  assert(!parseVstPresetBytes(badId.data(), badId.size(), decoded, &err));
  assert(!parseVstPresetBytes(presetBytes.data(), 20, decoded, &err));

  // 3. Unwrap full .vsp envelope format
  const std::string vspEnv = R"({"format":"vocastudio-project","version":1,"project":{"title":"Envelope Song","bpm":140,"timeSignature":"3/4","notes":[{"lyric":"la","phoneme":"l aa","language":"en","startBeat":0,"durationBeats":1,"midiPitch":60,"velocity":90,"isBreath":false,"vibrato":{"depthCents":15,"rateHz":5.0,"onsetRatio":0.5}}]}})";
  assert(parseVspArrangementJson(vspEnv, decoded, &err));
  assert(decoded.title == "Envelope Song");
  assert(decoded.beatsPerBar() == 3.0);
  assert(decoded.notes.size() == 1 && decoded.notes[0].vibratoDepthCents == 15.0);

  // 4. Verify sample-accurate MIDI event scheduler + wrap-around loop + transpose + breath skipping
  auto events = collectBlockMidiEvents(orig, 3.5, 4.5, 1000, 2, true, 4.0);
  bool sawNoteOn375 = false;
  bool sawNoteOnWrap0 = false;
  bool sawNoteOffWrap = false;
  for (const auto& ev : events) {
    assert(ev.sampleOffset >= 0 && ev.sampleOffset < 1000);
    if (ev.isNoteOn && ev.pitch == 71 && ev.sampleOffset == 250) sawNoteOn375 = true;
    if (ev.isNoteOn && ev.pitch == 66 && ev.sampleOffset == 500) sawNoteOnWrap0 = true;
    if (!ev.isNoteOn && ev.pitch == 71 && ev.sampleOffset == 750) sawNoteOffWrap = true;
  }
  assert(sawNoteOn375);
  assert(sawNoteOnWrap0);
  assert(sawNoteOffWrap);

  // 4b. Verify exact loop-boundary NoteOff wrap (start 3.0 + dur 1.0 == loop 4.0)
  VspArrangement boundaryArr;
  boundaryArr.bpm = 120.0;
  boundaryArr.notes = {
      {"end", "eh n d", "en", 3.0, 1.0, 62, 100, false, 0.0, 5.5, 0.5},
  };
  auto boundaryEvents = collectBlockMidiEvents(boundaryArr, 3.5, 4.5, 1000, 0, true, 4.0);
  bool sawBoundaryOff = false;
  for (const auto& ev : boundaryEvents) {
    if (!ev.isNoteOn && ev.pitch == 62 && ev.sampleOffset == 500) {
      sawBoundaryOff = true;
    }
  }
  assert(sawBoundaryOff);

  // 4b. Verify exact loop-boundary NoteOff wrap (start 3.0 + dur 1.0 == loop 4.0)
  VspArrangement boundaryArr;
  boundaryArr.bpm = 120.0;
  boundaryArr.notes = {
      {"end", "eh n d", "en", 3.0, 1.0, 62, 100, false, 0.0, 5.5, 0.5},
  };
  auto boundaryEvents = collectBlockMidiEvents(boundaryArr, 3.5, 4.5, 1000, 0, true, 4.0);
  bool sawBoundaryOff = false;
  for (const auto& ev : boundaryEvents) {
    if (!ev.isNoteOn && ev.pitch == 62 && ev.sampleOffset == 500) {
      sawBoundaryOff = true;
    }
  }
  assert(sawBoundaryOff);

  // 5. Optional cross-language check: pass a TS-exported .vstpreset file path as argv[1]
  if (argc >= 2) {
    std::ifstream ifs(argv[1], std::ios::binary);
    if (!ifs) {
      std::cerr << "FAIL open preset file: " << argv[1] << "\n";
      return 1;
    }
    std::vector<uint8_t> tsBytes(
        (std::istreambuf_iterator<char>(ifs)),
        std::istreambuf_iterator<char>());
    VspArrangement tsLoaded;
    if (!parseVstPresetBytes(tsBytes.data(), tsBytes.size(), tsLoaded, &err)) {
      std::cerr << "FAIL TS->C++ .vstpreset parse: " << err << "\n";
      return 1;
    }
    std::cout << "TS_TO_CPP_VSTPRESET_OK title=\"" << tsLoaded.title
              << "\" bpm=" << tsLoaded.bpm
              << " notes=" << tsLoaded.notes.size()
              << " lanes=" << tsLoaded.lanes.size() << "\n";
  }

  std::cout << "VST3_CPP_UNIT_TESTS_PASSED presetBytes=" << presetBytes.size()
            << " midiEvents=" << events.size() << "\n";
  return 0;
}
