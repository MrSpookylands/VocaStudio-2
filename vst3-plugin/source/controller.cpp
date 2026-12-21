#include "controller.h"
#include "plugin_ids.h"
#include "vsp_state.h"

#include "pluginterfaces/base/ibstream.h"

#include <algorithm>
#include <cstdint>
#include <vector>

namespace VocaStudio {

namespace {

inline double toNorm(double val, double lo, double hi) {
  return std::max(0.0, std::min(1.0, (val - lo) / (hi - lo)));
}

} // namespace

Steinberg::tresult PLUGIN_API VocaStudioController::initialize(
    Steinberg::FUnknown* context) {
  auto result = EditController::initialize(context);
  if (result != Steinberg::kResultOk) return result;

  parameters.addParameter(
      STR16("Preview Audio"), nullptr, 1, 1.0,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamPreviewAudio);
  parameters.addParameter(
      STR16("Master Gain"), STR16("%"), 0, 0.65,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamMasterGain);
  parameters.addParameter(
      STR16("Transpose"), STR16("st"), 48, 0.5,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamTranspose);
  parameters.addParameter(
      STR16("Tension"), STR16("%"), 0, 0.5,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamTension);
  parameters.addParameter(
      STR16("Breathiness"), STR16("%"), 0, 0.5,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamBreathiness);
  parameters.addParameter(
      STR16("Mouth Opening"), STR16("%"), 0, 0.5,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamMouthOpening);
  parameters.addParameter(
      STR16("Vibrato Depth"), STR16("%"), 0, 0.5,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamVibratoDepth);
  parameters.addParameter(
      STR16("Host Tempo Sync"), nullptr, 1, 1.0,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamTempoSync);
  parameters.addParameter(
      STR16("Internal BPM"), STR16("BPM"), 0, toNorm(120.0, kMinBpm, kMaxBpm),
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamInternalBpm);
  parameters.addParameter(
      STR16("Loop Arrangement"), nullptr, 1, 1.0,
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamLoopEnabled);
  parameters.addParameter(
      STR16("Loop Bars"), STR16("bars"), 63, toNorm(4.0, kMinBars, kMaxBars),
      Steinberg::Vst::ParameterInfo::kCanAutomate, kParamLoopBars);

  return Steinberg::kResultOk;
}

Steinberg::tresult PLUGIN_API VocaStudioController::setComponentState(
    Steinberg::IBStream* state) {
  if (!state) return Steinberg::kResultFalse;

  std::vector<uint8_t> bytes;
  uint8_t chunk[4096];
  Steinberg::int32 numRead = 0;
  constexpr size_t kMaxTotal = kMaxVspJsonBytes + 1024;
  while (state->read(chunk, sizeof(chunk), &numRead) == Steinberg::kResultOk && numRead > 0) {
    if (bytes.size() + static_cast<size_t>(numRead) > kMaxTotal) {
      return Steinberg::kResultFalse;
    }
    bytes.insert(bytes.end(), chunk, chunk + numRead);
  }
  if (bytes.empty()) return Steinberg::kResultOk;

  VspArrangement loaded;
  if (!deserializeVspStateChunk(bytes.data(), bytes.size(), loaded)) {
    return Steinberg::kResultFalse;
  }

  setParamNormalized(kParamPreviewAudio, loaded.params.previewAudioEnabled ? 1.0 : 0.0);
  setParamNormalized(kParamMasterGain, loaded.params.masterGain);
  setParamNormalized(kParamTranspose, toNorm(loaded.params.transposeSemitones, -24.0, 24.0));
  setParamNormalized(kParamTension, toNorm(loaded.params.tension, -100.0, 100.0));
  setParamNormalized(kParamBreathiness, toNorm(loaded.params.breathiness, -100.0, 100.0));
  setParamNormalized(kParamMouthOpening, toNorm(loaded.params.mouthOpening, -100.0, 100.0));
  setParamNormalized(kParamVibratoDepth, toNorm(loaded.params.vibratoDepth, 0.0, 200.0));
  setParamNormalized(kParamTempoSync, loaded.params.tempoSync ? 1.0 : 0.0);
  setParamNormalized(kParamInternalBpm, toNorm(loaded.params.internalBpm, kMinBpm, kMaxBpm));
  setParamNormalized(kParamLoopEnabled, loaded.params.loopArrangement ? 1.0 : 0.0);
  setParamNormalized(kParamLoopBars, toNorm(loaded.params.loopBars, kMinBars, kMaxBars));

  return Steinberg::kResultOk;
}

} // namespace VocaStudio
