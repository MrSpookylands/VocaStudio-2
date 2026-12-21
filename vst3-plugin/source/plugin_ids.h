#pragma once

#include <cstdint>

#ifdef VOCASTUDIO_WITH_VST3_SDK
#include "pluginterfaces/base/funknown.h"
#endif

namespace VocaStudio {

// Must match shared/vst3Constants.ts byte-for-byte.
// Processor: "VOCASTUDIOPROC01"
constexpr const char* kProcessorClassIdHex = "564F434153545544494F50524F433031";
// Controller: "VOCASTUDIOCTRL01"
constexpr const char* kControllerClassIdHex = "564F434153545544494F4354524C3031";

constexpr uint32_t kVspStateMagic = 0x31505356; // 'VSP1' little-endian
constexpr uint32_t kVspStateVersion = 1;
constexpr uint32_t kMaxVspJsonBytes = 8 * 1024 * 1024; // 8 MB safety cap

enum ParamIds : uint32_t {
  kParamPreviewAudio = 100,   // 0..1 toggle (default 1 = on)
  kParamMasterGain = 101,     // 0..1 linear gain (default 0.65)
  kParamTranspose = 102,      // 0..1 -> -24..+24 semitones (default 0.5)
  kParamTension = 103,        // 0..1 -> -100..+100 % (default 0.5)
  kParamBreathiness = 104,    // 0..1 -> -100..+100 % (default 0.5)
  kParamMouthOpening = 105,   // 0..1 -> -100..+100 % (default 0.5)
  kParamVibratoDepth = 106,   // 0..1 -> 0..200 % scale (default 0.5 = 100%)
  kParamTempoSync = 107,      // 0..1 toggle (default 1 = host BPM)
  kParamInternalBpm = 108,    // 0..1 -> 40..240 BPM (default 0.4 = 120 BPM)
  kParamLoopEnabled = 109,    // 0..1 toggle (default 1 = loop)
  kParamLoopBars = 110,       // 0..1 -> 1..64 bars (default ~4 bars)
};

constexpr double kMinBpm = 40.0;
constexpr double kMaxBpm = 240.0;
constexpr double kMinBars = 1.0;
constexpr double kMaxBars = 64.0;

#ifdef VOCASTUDIO_WITH_VST3_SDK
inline const Steinberg::FUID kVocaStudioProcessorUID(
    0x564F4341, 0x53545544, 0x494F5052, 0x4F433031);
inline const Steinberg::FUID kVocaStudioControllerUID(
    0x564F4341, 0x53545544, 0x494F4354, 0x524C3031);
#endif

} // namespace VocaStudio
