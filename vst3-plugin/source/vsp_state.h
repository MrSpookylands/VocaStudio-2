#pragma once

#include <cstdint>
#include <string>
#include <vector>

namespace VocaStudio {

struct VspNote {
  std::string lyric;
  std::string phoneme;
  std::string language = "en";
  double startBeat = 0.0;
  double durationBeats = 0.5;
  int midiPitch = 60;
  int velocity = 96;
  bool isBreath = false;
  double vibratoDepthCents = 20.0;
  double vibratoRateHz = 5.5;
  double vibratoOnsetRatio = 0.4;
};

struct VspLanePoint {
  double beat = 0.0;
  double value = 0.0;
};

struct VspLane {
  std::string paramKey;
  std::vector<VspLanePoint> points;
};

struct VspParams {
  bool previewAudioEnabled = true;
  double masterGain = 0.65;
  double transposeSemitones = 0.0;
  double tension = 0.0;
  double breathiness = 0.0;
  double mouthOpening = 0.0;
  double vibratoDepth = 100.0;
  bool tempoSync = true;
  double internalBpm = 120.0;
  bool loopArrangement = true;
  int loopBars = 4;
};

struct VspArrangement {
  std::string title = "Empty Arrangement";
  double bpm = 120.0;
  std::string timeSignature = "4/4";
  std::string musicalKey = "C Major";
  std::string engine = "synthesizer-v";
  std::string voicebankName;
  std::vector<VspNote> notes;
  std::vector<VspLane> lanes;
  VspParams params;

  double totalBeats() const;
  double beatsPerBar() const;
  double loopLengthBeats() const;
};

// Serializes / deserializes the VSP1 binary state chunk stored in VST3 Comp state.
std::vector<uint8_t> serializeVspStateChunk(const VspArrangement& arrangement);
bool deserializeVspStateChunk(const uint8_t* data, size_t size,
                              VspArrangement& out, std::string* error = nullptr);

// Parses raw UTF-8 JSON (either vocastudio-vst3-state OR full .vsp envelope).
bool parseVspArrangementJson(const std::string& json,
                             VspArrangement& out, std::string* error = nullptr);
std::string serializeVspArrangementJson(const VspArrangement& arrangement);

// Parses & writes Steinberg .vstpreset binary files for offline verification and preset loading.
bool parseVstPresetBytes(const uint8_t* data, size_t size,
                         VspArrangement& out, std::string* error = nullptr);
std::vector<uint8_t> buildVstPresetBytes(const VspArrangement& arrangement);

// Deterministic MIDI note scheduler for real-time audio blocks.
struct ScheduledMidiEvent {
  int32_t sampleOffset = 0;
  bool isNoteOn = false;
  int16_t pitch = 60;
  float velocity = 0.8f; // 0.0..1.0
  int32_t noteId = -1;
};

std::vector<ScheduledMidiEvent> collectBlockMidiEvents(
    const VspArrangement& arrangement,
    double startBeat,
    double endBeat,
    int32_t numSamples,
    int transposeSemitones,
    bool loopEnabled,
    double loopLengthBeats);

} // namespace VocaStudio
