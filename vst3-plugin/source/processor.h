#pragma once

#include "public.sdk/source/vst/vstaudioeffect.h"
#include "vsp_state.h"

#include <cstdint>
#include <mutex>

namespace VocaStudio {

class VocaStudioProcessor : public Steinberg::Vst::AudioEffect {
 public:
  VocaStudioProcessor();
  ~VocaStudioProcessor() override = default;

  static Steinberg::FUnknown* createInstance(void*) {
    return static_cast<Steinberg::Vst::IAudioProcessor*>(new VocaStudioProcessor());
  }

  Steinberg::tresult PLUGIN_API initialize(Steinberg::FUnknown* context) override;
  Steinberg::tresult PLUGIN_API terminate() override;
  Steinberg::tresult PLUGIN_API setActive(Steinberg::TBool state) override;
  Steinberg::tresult PLUGIN_API setupProcessing(
      Steinberg::Vst::ProcessSetup& newSetup) override;
  Steinberg::tresult PLUGIN_API setBusArrangements(
      Steinberg::Vst::SpeakerArrangement* inputs, Steinberg::int32 numIns,
      Steinberg::Vst::SpeakerArrangement* outputs, Steinberg::int32 numOuts) override;
  Steinberg::tresult PLUGIN_API process(Steinberg::Vst::ProcessData& data) override;
  Steinberg::tresult PLUGIN_API setState(Steinberg::IBStream* state) override;
  Steinberg::tresult PLUGIN_API getState(Steinberg::IBStream* state) override;
  Steinberg::tresult PLUGIN_API canProcessSampleSize(Steinberg::int32 symbolicSampleSize) override;
  Steinberg::uint32 PLUGIN_API getTailSamples() override { return 0; }

 private:
  struct VoiceState {
    bool active = false;
    int32_t noteId = -1;
    int16_t midiPitch = 60;
    float velocity = 0.0f;
    double phase = 0.0;
    double vibPhase = 0.0;
    double env = 0.0;
    double vibratoDepthCents = 20.0;
    double vibratoRateHz = 5.5;
  };

  void handleParameterChanges(Steinberg::Vst::IParameterChanges* changes);
  void flushVoices(Steinberg::Vst::IEventList* outEvents, int32_t sampleOffset);
  void renderAudio(float* outL, float* outR, int32_t numSamples);

  std::mutex stateMutex_;
  VspArrangement arrangement_;

  double sampleRate_ = 44100.0;
  double internalBeat_ = 0.0;
  double lastHostBeat_ = -1.0;
  bool wasPlaying_ = false;

  // Live automatable parameters
  bool previewAudioEnabled_ = true;
  double masterGain_ = 0.65;
  double transposeSemitones_ = 0.0;
  double tension_ = 0.0;
  double breathiness_ = 0.0;
  double mouthOpening_ = 0.0;
  double vibratoDepth_ = 100.0;
  bool tempoSync_ = true;
  double internalBpm_ = 120.0;
  bool loopEnabled_ = true;
  int loopBars_ = 4;

  static constexpr int kMaxVoices = 8;
  VoiceState voices_[kMaxVoices];
};

} // namespace VocaStudio
