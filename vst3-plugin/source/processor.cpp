#include "processor.h"
#include "plugin_ids.h"

#include "base/source/fstreamer.h"
#include "pluginterfaces/base/ibstream.h"
#include "pluginterfaces/vst/ivstevents.h"
#include "pluginterfaces/vst/ivstparameterchanges.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <vector>

namespace VocaStudio {

namespace {

constexpr double kTwoPi = 6.28318530717958647692;

inline double normToLinear(double n, double lo, double hi) {
  return lo + std::max(0.0, std::min(1.0, n)) * (hi - lo);
}

inline double midiToFreq(double midiNote) {
  return 440.0 * std::pow(2.0, (midiNote - 69.0) / 12.0);
}

} // namespace

VocaStudioProcessor::VocaStudioProcessor() {
  setControllerClass(kVocaStudioControllerUID);
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::initialize(
    Steinberg::FUnknown* context) {
  auto result = AudioEffect::initialize(context);
  if (result != Steinberg::kResultOk) return result;

  addEventInput(STR16("MIDI In"), 1);
  addEventOutput(STR16("MIDI Out"), 1);
  addAudioOutput(STR16("Stereo Out"), Steinberg::Vst::SpeakerArr::kStereo);

  return Steinberg::kResultOk;
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::terminate() {
  return AudioEffect::terminate();
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::setActive(Steinberg::TBool state) {
  if (!state) {
    for (auto& v : voices_) {
      v.active = false;
      v.env = 0.0;
    }
    wasPlaying_ = false;
    lastHostBeat_ = -1.0;
  }
  return AudioEffect::setActive(state);
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::setupProcessing(
    Steinberg::Vst::ProcessSetup& newSetup) {
  sampleRate_ = newSetup.sampleRate > 8000.0 ? newSetup.sampleRate : 44100.0;
  return AudioEffect::setupProcessing(newSetup);
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::canProcessSampleSize(
    Steinberg::int32 symbolicSampleSize) {
  if (symbolicSampleSize == Steinberg::Vst::kSample32) {
    return Steinberg::kResultTrue;
  }
  return Steinberg::kResultFalse;
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::setBusArrangements(
    Steinberg::Vst::SpeakerArrangement* inputs, Steinberg::int32 numIns,
    Steinberg::Vst::SpeakerArrangement* outputs, Steinberg::int32 numOuts) {
  if (numIns == 0 && numOuts == 1 && outputs &&
      outputs[0] == Steinberg::Vst::SpeakerArr::kStereo) {
    return AudioEffect::setBusArrangements(inputs, numIns, outputs, numOuts);
  }
  return Steinberg::kResultFalse;
}

void VocaStudioProcessor::handleParameterChanges(
    Steinberg::Vst::IParameterChanges* changes) {
  if (!changes) return;
  const Steinberg::int32 count = changes->getParameterCount();
  for (Steinberg::int32 i = 0; i < count; ++i) {
    auto* queue = changes->getParameterData(i);
    if (!queue) continue;
    const Steinberg::int32 numPoints = queue->getPointCount();
    if (numPoints <= 0) continue;
    Steinberg::int32 sampleOffset = 0;
    Steinberg::Vst::ParamValue value = 0.0;
    if (queue->getPoint(numPoints - 1, sampleOffset, value) != Steinberg::kResultOk) {
      continue;
    }
    switch (queue->getParameterId()) {
      case kParamPreviewAudio: previewAudioEnabled_ = value >= 0.5; break;
      case kParamMasterGain: masterGain_ = std::max(0.0, std::min(1.0, value)); break;
      case kParamTranspose: transposeSemitones_ = std::round(normToLinear(value, -24.0, 24.0)); break;
      case kParamTension: tension_ = normToLinear(value, -100.0, 100.0); break;
      case kParamBreathiness: breathiness_ = normToLinear(value, -100.0, 100.0); break;
      case kParamMouthOpening: mouthOpening_ = normToLinear(value, -100.0, 100.0); break;
      case kParamVibratoDepth: vibratoDepth_ = normToLinear(value, 0.0, 200.0); break;
      case kParamTempoSync: tempoSync_ = value >= 0.5; break;
      case kParamInternalBpm: internalBpm_ = normToLinear(value, kMinBpm, kMaxBpm); break;
      case kParamLoopEnabled: loopEnabled_ = value >= 0.5; break;
      case kParamLoopBars: loopBars_ = static_cast<int>(std::round(normToLinear(value, kMinBars, kMaxBars))); break;
      default: break;
    }
  }
}

void VocaStudioProcessor::flushVoices(Steinberg::Vst::IEventList* outEvents,
                                      int32_t sampleOffset) {
  for (auto& v : voices_) {
    if (!v.active) continue;
    if (outEvents) {
      Steinberg::Vst::Event ev{};
      ev.busIndex = 0;
      ev.sampleOffset = sampleOffset;
      ev.type = Steinberg::Vst::Event::kNoteOffEvent;
      ev.noteOff.channel = 0;
      ev.noteOff.pitch = v.midiPitch;
      ev.noteOff.velocity = 0.0f;
      ev.noteOff.noteId = v.noteId;
      ev.noteOff.tuning = 0.0f;
      outEvents->addEvent(ev);
    }
    v.active = false;
  }
}

void VocaStudioProcessor::renderAudio(float* outL, float* outR, int32_t numSamples) {
  if (!outL || !outR) return;
  if (!previewAudioEnabled_ || masterGain_ <= 0.0001) {
    std::memset(outL, 0, sizeof(float) * static_cast<size_t>(numSamples));
    std::memset(outR, 0, sizeof(float) * static_cast<size_t>(numSamples));
    return;
  }

  const double attackCoeff = 1.0 - std::exp(-1.0 / (0.012 * sampleRate_));
  const double releaseCoeff = 1.0 - std::exp(-1.0 / (0.045 * sampleRate_));
  const double harmonic2 = 0.16 + std::max(0.0, mouthOpening_) * 0.002;
  const double harmonic3 = 0.08 + std::max(0.0, tension_) * 0.0018;
  const double breathScale = std::max(0.0, breathiness_) * 0.0006;
  const double vibScale = vibratoDepth_ / 100.0;

  for (int32_t s = 0; s < numSamples; ++s) {
    double mix = 0.0;
    for (auto& v : voices_) {
      const double target = v.active ? static_cast<double>(v.velocity) : 0.0;
      v.env += (target - v.env) * (v.active ? attackCoeff : releaseCoeff);
      if (v.env < 0.0002 && !v.active) {
        v.env = 0.0;
        continue;
      }
      const double vibCents =
          v.vibratoDepthCents * vibScale * std::sin(v.vibPhase);
      const double freq = midiToFreq(static_cast<double>(v.midiPitch) + vibCents / 100.0);
      v.phase += (kTwoPi * freq) / sampleRate_;
      if (v.phase >= kTwoPi) v.phase -= kTwoPi;
      v.vibPhase += (kTwoPi * v.vibratoRateHz) / sampleRate_;
      if (v.vibPhase >= kTwoPi) v.vibPhase -= kTwoPi;

      double sig = std::sin(v.phase)
          + harmonic2 * std::sin(2.0 * v.phase)
          + harmonic3 * std::sin(3.0 * v.phase);
      if (breathScale > 0.0) {
        // Lightweight deterministic pseudo-breath shimmer without heap/RNG locks
        const double shimmer = std::sin(v.phase * 17.3 + v.vibPhase * 5.1);
        sig += shimmer * breathScale;
      }
      mix += sig * v.env * 0.22;
    }
    const float sample = static_cast<float>(
        std::max(-0.98, std::min(0.98, mix * masterGain_)));
    outL[s] = sample;
    outR[s] = sample;
  }
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::process(
    Steinberg::Vst::ProcessData& data) {
  handleParameterChanges(data.inputParameterChanges);

  auto* outEvents = data.outputEvents;

  // Forward incoming live MIDI straight through to MIDI Out so chained synths remain playable
  if (data.inputEvents && outEvents) {
    const Steinberg::int32 inCount = data.inputEvents->getEventCount();
    for (Steinberg::int32 i = 0; i < inCount; ++i) {
      Steinberg::Vst::Event ev{};
      if (data.inputEvents->getEvent(i, ev) == Steinberg::kResultOk) {
        outEvents->addEvent(ev);
      }
    }
  }

  double hostBpm = internalBpm_;
  bool isPlaying = false;
  double startBeat = internalBeat_;

  if (data.processContext) {
    if (tempoSync_ && (data.processContext->state & Steinberg::Vst::ProcessContext::kTempoValid)) {
      if (data.processContext->tempo >= kMinBpm && data.processContext->tempo <= kMaxBpm) {
        hostBpm = data.processContext->tempo;
      }
    }
    isPlaying = (data.processContext->state & Steinberg::Vst::ProcessContext::kPlaying) != 0;
    if (data.processContext->state & Steinberg::Vst::ProcessContext::kProjectTimeMusicValid) {
      startBeat = std::max(0.0, data.processContext->projectTimeMusic);
      if (lastHostBeat_ >= 0.0 && std::fabs(startBeat - lastHostBeat_) > 0.5) {
        // User jumped playhead / looped in host: flush stale voices cleanly
        flushVoices(outEvents, 0);
      }
    }
  }

  const double beatsPerSample = (hostBpm / 60.0) / sampleRate_;
  const double endBeat = startBeat + beatsPerSample * static_cast<double>(data.numSamples);

  if (wasPlaying_ && !isPlaying) {
    flushVoices(outEvents, 0);
    lastHostBeat_ = -1.0;
  }

  if (isPlaying && data.numSamples > 0) {
    std::vector<ScheduledMidiEvent> scheduled;
    {
      std::lock_guard<std::mutex> lock(stateMutex_);
      const double loopBeats = std::max(
          arrangement_.loopLengthBeats(),
          static_cast<double>(loopBars_) * arrangement_.beatsPerBar());
      scheduled = collectBlockMidiEvents(
          arrangement_,
          startBeat,
          endBeat,
          data.numSamples,
          static_cast<int>(std::round(transposeSemitones_)),
          loopEnabled_,
          loopBeats);
    }

    for (const auto& ev : scheduled) {
      if (outEvents) {
        Steinberg::Vst::Event outEv{};
        outEv.busIndex = 0;
        outEv.sampleOffset = ev.sampleOffset;
        if (ev.isNoteOn) {
          outEv.type = Steinberg::Vst::Event::kNoteOnEvent;
          outEv.noteOn.channel = 0;
          outEv.noteOn.pitch = ev.pitch;
          outEv.noteOn.velocity = ev.velocity;
          outEv.noteOn.noteId = ev.noteId;
          outEv.noteOn.tuning = 0.0f;
          outEv.noteOn.length = 0;
        } else {
          outEv.type = Steinberg::Vst::Event::kNoteOffEvent;
          outEv.noteOff.channel = 0;
          outEv.noteOff.pitch = ev.pitch;
          outEv.noteOff.velocity = 0.0f;
          outEv.noteOff.noteId = ev.noteId;
          outEv.noteOff.tuning = 0.0f;
        }
        outEvents->addEvent(outEv);
      }

      if (ev.isNoteOn) {
        VoiceState* slot = &voices_[0];
        for (auto& v : voices_) {
          if (!v.active) { slot = &v; break; }
          if (v.env < slot->env) slot = &v;
        }
        slot->active = true;
        slot->noteId = ev.noteId;
        slot->midiPitch = ev.pitch;
        slot->velocity = ev.velocity;
        slot->phase = 0.0;
        slot->vibPhase = 0.0;
      } else {
        for (auto& v : voices_) {
          if (!v.active) continue;
          const bool match = (ev.noteId >= 0 && v.noteId >= 0)
              ? (v.noteId == ev.noteId)
              : (v.midiPitch == ev.pitch);
          if (match) {
            v.active = false;
          }
        }
      }
    }

    internalBeat_ = endBeat;
    lastHostBeat_ = endBeat;
  }

  wasPlaying_ = isPlaying;

  if (data.numOutputs > 0 && data.outputs && data.outputs[0].channelBuffers32 &&
      data.outputs[0].numChannels >= 2) {
    float* outL = data.outputs[0].channelBuffers32[0];
    float* outR = data.outputs[0].channelBuffers32[1];
    renderAudio(outL, outR, data.numSamples);
    data.outputs[0].silenceFlags = (previewAudioEnabled_ && masterGain_ > 0.0001) ? 0 : 0x3;
  }

  return Steinberg::kResultOk;
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::setState(
    Steinberg::IBStream* state) {
  if (!state) return Steinberg::kResultFalse;

  // Read up to kMaxVspJsonBytes + header safely
  std::vector<uint8_t> bytes;
  bytes.reserve(4096);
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

  {
    std::lock_guard<std::mutex> lock(stateMutex_);
    arrangement_ = std::move(loaded);
    previewAudioEnabled_ = arrangement_.params.previewAudioEnabled;
    masterGain_ = arrangement_.params.masterGain;
    transposeSemitones_ = arrangement_.params.transposeSemitones;
    tension_ = arrangement_.params.tension;
    breathiness_ = arrangement_.params.breathiness;
    mouthOpening_ = arrangement_.params.mouthOpening;
    vibratoDepth_ = arrangement_.params.vibratoDepth;
    tempoSync_ = arrangement_.params.tempoSync;
    internalBpm_ = arrangement_.params.internalBpm;
    loopEnabled_ = arrangement_.params.loopArrangement;
    loopBars_ = arrangement_.params.loopBars;
  }

  return Steinberg::kResultOk;
}

Steinberg::tresult PLUGIN_API VocaStudioProcessor::getState(
    Steinberg::IBStream* state) {
  if (!state) return Steinberg::kResultFalse;

  std::vector<uint8_t> payload;
  {
    std::lock_guard<std::mutex> lock(stateMutex_);
    arrangement_.params.previewAudioEnabled = previewAudioEnabled_;
    arrangement_.params.masterGain = masterGain_;
    arrangement_.params.transposeSemitones = transposeSemitones_;
    arrangement_.params.tension = tension_;
    arrangement_.params.breathiness = breathiness_;
    arrangement_.params.mouthOpening = mouthOpening_;
    arrangement_.params.vibratoDepth = vibratoDepth_;
    arrangement_.params.tempoSync = tempoSync_;
    arrangement_.params.internalBpm = internalBpm_;
    arrangement_.params.loopArrangement = loopEnabled_;
    arrangement_.params.loopBars = loopBars_;
    payload = serializeVspStateChunk(arrangement_);
  }

  Steinberg::int32 numWritten = 0;
  return state->write(
      payload.data(),
      static_cast<Steinberg::int32>(payload.size()),
      &numWritten);
}

} // namespace VocaStudio
