import type { PitchPoint, TimeSignature, VibratoConfig } from '../types/studio';

export interface ExtractedPitchNote {
  startBeat: number;
  durationBeats: number;
  midiPitch: number;
  velocity: number;
  pitchPoints: PitchPoint[];
  vibrato: VibratoConfig;
  confidence: number;
}

export interface PitchTrackingResult {
  notes: ExtractedPitchNote[];
  detectedBpm: number;
  detectedTimeSignature: TimeSignature;
  minMidi: number;
  maxMidi: number;
  analyzedSec: number;
}

export interface PitchTrackingOptions {
  targetBpm?: number;
  autoDetectBpm?: boolean;
  minVocalHz?: number;
  maxVocalHz?: number;
  minNoteDurationSec?: number;
  snapScaleKey?: string | null;
  lowSpecFast?: boolean;
  onProgress?: (pct: number) => void;
}

const TARGET_ANALYSIS_SR = 11025;

const KEY_ROOT_OFFSETS: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
};

function quantizeMidiToScale(midi: number, musicalKey: string): number {
  const [rootStr = 'C', modeStr = 'Major'] = musicalKey.split(/\s+/);
  const rootPc = KEY_ROOT_OFFSETS[rootStr] ?? 0;
  const intervals = modeStr.toLowerCase().includes('minor')
    ? [0, 2, 3, 5, 7, 8, 10]
    : [0, 2, 4, 5, 7, 9, 11];

  const rounded = Math.round(midi);
  let best = rounded;
  let bestDist = Infinity;
  for (let delta = -2; delta <= 2; delta++) {
    const cand = rounded + delta;
    const rel = (((cand - rootPc) % 12) + 12) % 12;
    if (intervals.includes(rel)) {
      const dist = Math.abs(cand - midi);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
  }
  return best;
}

function yieldFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function downsampleMono(
  input: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  if (srcRate <= dstRate + 100) return input;
  const ratio = srcRate / dstRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    const count = Math.max(1, end - start);
    for (let j = start; j < end; j++) {
      sum += input[j];
    }
    out[i] = sum / count;
  }
  return out;
}

/**
 * Cascaded 2-stage vocal bandpass (130 Hz–1050 Hz, ~12 dB/oct) to attenuate
 * kick/sub-bass bleed and hi-hat/snare hiss that distort YIN tracking on full mixes.
 */
function applyVocalBandpassInPlace(samples: Float32Array, sr: number): void {
  const dt = 1 / sr;
  const hpFreq = 130;
  const hpRc = 1 / (2 * Math.PI * hpFreq);
  const hpAlpha = hpRc / (hpRc + dt);

  for (let pass = 0; pass < 2; pass++) {
    let prevX = 0;
    let prevY = 0;
    for (let i = 0; i < samples.length; i++) {
      const x = samples[i];
      const y = hpAlpha * (prevY + x - prevX);
      prevX = x;
      prevY = y;
      samples[i] = y;
    }
  }

  const lpFreq = 1050;
  const lpRc = 1 / (2 * Math.PI * lpFreq);
  const lpAlpha = dt / (lpRc + dt);
  for (let pass = 0; pass < 2; pass++) {
    let lpPrev = 0;
    for (let i = 0; i < samples.length; i++) {
      lpPrev = lpPrev + lpAlpha * (samples[i] - lpPrev);
      samples[i] = lpPrev;
    }
  }
}

function buildHannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  const denom = Math.max(1, size - 1);
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
  }
  return win;
}

function computeFullBandRmsEnvelope(
  mono: Float32Array,
  frameSize: number,
  hopSize: number
): Float32Array {
  const frameCount = Math.max(0, Math.floor((mono.length - frameSize) / hopSize));
  const rms = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    let energy = 0;
    for (let i = 0; i < frameSize; i++) {
      const s = mono[start + i];
      energy += s * s;
    }
    rms[f] = Math.sqrt(energy / frameSize);
  }
  return rms;
}

function estimateYinFramePitch(
  frame: Float32Array,
  sr: number,
  tauMin: number,
  tauMax: number,
  diffBuf: Float32Array,
  cmndBuf: Float32Array,
  rmsFloor: number,
  threshold = 0.14
): { hz: number; clarity: number; rms: number } {
  const halfLen = Math.min(tauMax + 2, Math.floor(frame.length / 2));
  let energy = 0;
  for (let i = 0; i < frame.length; i++) {
    energy += frame[i] * frame[i];
  }
  const rms = Math.sqrt(energy / frame.length);
  if (rms < rmsFloor) {
    return { hz: 0, clarity: 0, rms };
  }

  diffBuf.fill(0);
  for (let tau = 1; tau < halfLen; tau++) {
    let sum = 0;
    const limit = frame.length - tau;
    for (let j = 0; j < limit; j++) {
      const d = frame[j] - frame[j + tau];
      sum += d * d;
    }
    diffBuf[tau] = sum;
  }

  cmndBuf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau < halfLen; tau++) {
    runningSum += diffBuf[tau];
    cmndBuf[tau] = runningSum > 0 ? (diffBuf[tau] * tau) / runningSum : 1;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau < halfLen - 1; tau++) {
    if (cmndBuf[tau] < threshold) {
      while (tau + 1 < halfLen - 1 && cmndBuf[tau + 1] < cmndBuf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    let minVal = 1;
    let minTau = -1;
    for (let tau = tauMin; tau < halfLen - 1; tau++) {
      if (cmndBuf[tau] < minVal) {
        minVal = cmndBuf[tau];
        minTau = tau;
      }
    }
    if (minVal <= 0.24 && minTau > 0) {
      bestTau = minTau;
    } else {
      return { hz: 0, clarity: Math.max(0, 1 - minVal), rms };
    }
  }

  let betterTau = bestTau;
  if (bestTau > 1 && bestTau + 1 < halfLen) {
    const s0 = cmndBuf[bestTau - 1];
    const s1 = cmndBuf[bestTau];
    const s2 = cmndBuf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) <= 1) {
        betterTau = bestTau + shift;
      }
    }
  }

  const hz = betterTau > 0 ? sr / betterTau : 0;
  const clarity = Math.max(0, Math.min(1, 1 - cmndBuf[bestTau]));
  return { hz, clarity, rms };
}

function normalizedAutocorrAtLag(signal: Float32Array, lag: number): number {
  const rounded = Math.round(lag);
  if (rounded <= 0 || rounded >= signal.length - 4) return 0;
  let score = 0;
  let energyA = 0;
  let energyB = 0;
  const len = signal.length - rounded;
  for (let i = 0; i < len; i++) {
    const a = signal[i];
    const b = signal[i + rounded];
    score += a * b;
    energyA += a * a;
    energyB += b * b;
  }
  const denom = Math.sqrt(energyA * energyB);
  return denom > 1e-9 ? score / denom : 0;
}

function estimateTempoAndMeterFromEnvelope(
  rmsSeries: Float32Array,
  frameRateHz: number
): { bpm: number; timeSignature: TimeSignature } {
  if (rmsSeries.length < 48) {
    return { bpm: 120, timeSignature: '4/4' };
  }

  // Positive log-compressed energy flux emphasizes drum/note onsets evenly
  const flux = new Float32Array(rmsSeries.length);
  for (let i = 1; i < rmsSeries.length; i++) {
    const curr = Math.log1p(rmsSeries[i] * 25);
    const prev = Math.log1p(rmsSeries[i - 1] * 25);
    flux[i] = Math.max(0, curr - prev);
  }

  // Remove DC bias so autocorrelation distinguishes periodic accents clearly
  let meanFlux = 0;
  for (let i = 0; i < flux.length; i++) meanFlux += flux[i];
  meanFlux /= flux.length;
  for (let i = 0; i < flux.length; i++) {
    flux[i] = Math.max(0, flux[i] - meanFlux * 0.5);
  }

  const minLag = Math.max(4, Math.floor((60 / 172) * frameRateHz));
  const maxLag = Math.min(flux.length - 8, Math.ceil((60 / 68) * frameRateHz));
  let bestLag = Math.round((60 / 120) * frameRateHz);
  let bestWeighted = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const candBpm = (60 * frameRateHz) / lag;
    // Gentle Gaussian octave prior centered around 118 BPM to avoid half/double-time locks
    const logDist = Math.log2(candBpm / 118);
    const prior = Math.exp(-(logDist * logDist) / 0.55);
    const corr = normalizedAutocorrAtLag(flux, lag);
    // Include 2x beat lag reinforcement for stronger true-tempo peaks
    const corr2x = lag * 2 < flux.length - 4 ? normalizedAutocorrAtLag(flux, lag * 2) : 0;
    const weighted = (corr * 0.72 + corr2x * 0.28) * prior;
    if (weighted > bestWeighted) {
      bestWeighted = weighted;
      bestLag = lag;
    }
  }

  let bpm = Math.round((60 * frameRateHz) / Math.max(1, bestLag));
  bpm = Math.max(65, Math.min(180, bpm));

  // Estimate meter conservatively from bar-level onset periodicity
  const beatLag = (60 / bpm) * frameRateHz;
  let timeSignature: TimeSignature = '4/4';
  if (flux.length >= beatLag * 10) {
    const s3 = normalizedAutocorrAtLag(flux, beatLag * 3);
    const s4 = normalizedAutocorrAtLag(flux, beatLag * 4);
    const s6 = normalizedAutocorrAtLag(flux, beatLag * 6);
    const subTriplet = normalizedAutocorrAtLag(flux, (beatLag * 2) / 3);
    const subDuple = normalizedAutocorrAtLag(flux, beatLag / 2);

    if (subTriplet > subDuple * 1.18 && s6 > s4 * 1.06) {
      timeSignature = '6/8';
    } else if (s3 > s4 * 1.18 && s3 > 0.14) {
      timeSignature = '3/4';
    }
  }

  return { bpm, timeSignature };
}

function smoothOctaveJumps(midiFrames: Float32Array): void {
  const n = midiFrames.length;
  const copy = new Float32Array(midiFrames);
  const win: number[] = [];

  for (let i = 0; i < n; i++) {
    if (copy[i] <= 0) continue;
    win.length = 0;
    for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) {
      if (copy[k] > 0) win.push(copy[k]);
    }
    if (win.length >= 3) {
      win.sort((a, b) => a - b);
      const med = win[Math.floor(win.length / 2)];
      if (Math.abs(copy[i] - med - 12) < 2.2) {
        midiFrames[i] = copy[i] - 12;
      } else if (Math.abs(copy[i] - med + 12) < 2.2) {
        midiFrames[i] = copy[i] + 12;
      } else if (Math.abs(copy[i] - med - 19) < 2.0) {
        midiFrames[i] = copy[i] - 19;
      } else if (Math.abs(copy[i] - med) > 4.0) {
        midiFrames[i] = med;
      }
    } else if (win.length === 1) {
      // Drop completely isolated 1-frame pitch glitches
      midiFrames[i] = 0;
    }
  }

  // Light 3-point moving average across adjacent voiced frames to remove jitter
  const smoothed = new Float32Array(midiFrames);
  for (let i = 1; i < n - 1; i++) {
    if (midiFrames[i] > 0 && midiFrames[i - 1] > 0 && midiFrames[i + 1] > 0) {
      if (
        Math.abs(midiFrames[i - 1] - midiFrames[i]) < 2.0 &&
        Math.abs(midiFrames[i + 1] - midiFrames[i]) < 2.0
      ) {
        smoothed[i] = midiFrames[i - 1] * 0.25 + midiFrames[i] * 0.5 + midiFrames[i + 1] * 0.25;
      }
    }
  }
  midiFrames.set(smoothed);
}

function smoothArray(values: number[]): number[] {
  if (values.length <= 2) return values;
  const out = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    const a = values[Math.max(0, i - 1)];
    const b = values[i];
    const c = values[Math.min(values.length - 1, i + 1)];
    out[i] = a * 0.25 + b * 0.5 + c * 0.25;
  }
  return out;
}

export async function extractVocalPitchFromPcm(
  rawSamples: Float32Array,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  const {
    targetBpm,
    autoDetectBpm = true,
    minVocalHz = 120, // B2 — rejects kick/bass bleed on full mixes
    maxVocalHz = 900, // A5
    minNoteDurationSec = 0.14,
    snapScaleKey = null,
    lowSpecFast = false,
    onProgress,
  } = options;

  const targetSr = lowSpecFast ? 8000 : TARGET_ANALYSIS_SR;
  const mono = downsampleMono(rawSamples, sampleRate, targetSr);
  const effectiveSr = sampleRate <= targetSr + 100 ? sampleRate : targetSr;

  const frameSize = lowSpecFast ? 384 : 512;
  const hopSize = lowSpecFast ? 256 : 220;
  const frameRateHz = effectiveSr / hopSize;
  const hopSec = hopSize / effectiveSr;

  // Estimate BPM & meter from the FULL-BAND envelope (before vocal bandpass removes drums)
  const fullBandRms = computeFullBandRmsEnvelope(mono, frameSize, hopSize);
  const tempoAndMeter = estimateTempoAndMeterFromEnvelope(fullBandRms, frameRateHz);
  const detectedBpm = autoDetectBpm
    ? tempoAndMeter.bpm
    : targetBpm || tempoAndMeter.bpm;
  const detectedTimeSignature: TimeSignature = tempoAndMeter.timeSignature;

  // Vocal bandpass copy for clean F0 pitch tracking
  const filtered = new Float32Array(mono);
  applyVocalBandpassInPlace(filtered, effectiveSr);

  const tauMin = Math.max(4, Math.floor(effectiveSr / maxVocalHz));
  const tauMax = Math.min(Math.floor(frameSize / 2) - 2, Math.ceil(effectiveSr / minVocalHz));
  const frameCount = Math.max(0, Math.floor((filtered.length - frameSize) / hopSize));

  // Compute adaptive RMS floor from filtered vocal energy so noise never becomes notes
  const filteredRms = computeFullBandRmsEnvelope(filtered, frameSize, hopSize);
  const sortedRms = Array.from(filteredRms).sort((a, b) => a - b);
  const p90Rms = sortedRms.length > 0 ? sortedRms[Math.floor(sortedRms.length * 0.9)] : 0.05;
  const rmsFloor = Math.max(0.01, Math.min(0.08, p90Rms * 0.22));

  const midiFrames = new Float32Array(frameCount);
  const rmsFrames = new Float32Array(frameCount);
  const clarityFrames = new Float32Array(frameCount);

  const hann = buildHannWindow(frameSize);
  const frameSlice = new Float32Array(frameSize);
  const diffBuf = new Float32Array(Math.floor(frameSize / 2) + 4);
  const cmndBuf = new Float32Array(Math.floor(frameSize / 2) + 4);

  const chunkYieldInterval = lowSpecFast ? 90 : 140;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    for (let i = 0; i < frameSize; i++) {
      frameSlice[i] = filtered[start + i] * hann[i];
    }
    const est = estimateYinFramePitch(
      frameSlice,
      effectiveSr,
      tauMin,
      tauMax,
      diffBuf,
      cmndBuf,
      rmsFloor * 0.65 // Hann window reduces RMS by ~0.61x
    );
    rmsFrames[f] = est.rms;
    clarityFrames[f] = est.clarity;
    midiFrames[f] =
      est.hz >= minVocalHz && est.hz <= maxVocalHz && est.clarity >= 0.72
        ? 69 + 12 * Math.log2(est.hz / 440)
        : 0;

    if (f > 0 && f % chunkYieldInterval === 0) {
      onProgress?.(Math.min(85, Math.round((f / frameCount) * 85)));
      await yieldFrame();
    }
  }

  smoothOctaveJumps(midiFrames);

  // Fill 1–2 frame unvoiced gaps if neighboring voiced frames agree tightly
  for (let i = 1; i < frameCount - 2; i++) {
    if (midiFrames[i] === 0 && midiFrames[i - 1] > 0) {
      if (midiFrames[i + 1] > 0 && Math.abs(midiFrames[i - 1] - midiFrames[i + 1]) < 0.7) {
        midiFrames[i] = (midiFrames[i - 1] + midiFrames[i + 1]) * 0.5;
      } else if (
        midiFrames[i + 1] === 0 &&
        midiFrames[i + 2] > 0 &&
        Math.abs(midiFrames[i - 1] - midiFrames[i + 2]) < 0.7
      ) {
        midiFrames[i] = midiFrames[i - 1];
        midiFrames[i + 1] = midiFrames[i + 2];
      }
    }
  }

  interface Segment {
    startFrame: number;
    endFrame: number;
    pitches: number[];
    rmsSum: number;
    claritySum: number;
  }

  const segments: Segment[] = [];
  let active: Segment | null = null;

  for (let i = 0; i < frameCount; i++) {
    const m = midiFrames[i];
    if (m <= 0) {
      if (active) {
        segments.push(active);
        active = null;
      }
      continue;
    }

    if (!active) {
      active = {
        startFrame: i,
        endFrame: i,
        pitches: [m],
        rmsSum: rmsFrames[i],
        claritySum: clarityFrames[i],
      };
    } else {
      const runningRef =
        active.pitches.reduce((acc, v) => acc + v, 0) / active.pitches.length;
      const semitoneDiff = Math.abs(m - runningRef);
      if (semitoneDiff <= 0.72) {
        active.endFrame = i;
        active.pitches.push(m);
        active.rmsSum += rmsFrames[i];
        active.claritySum += clarityFrames[i];
      } else {
        segments.push(active);
        active = {
          startFrame: i,
          endFrame: i,
          pitches: [m],
          rmsSum: rmsFrames[i],
          claritySum: clarityFrames[i],
        };
      }
    }
  }
  if (active) segments.push(active);

  const beatsPerSec = Math.max(40, detectedBpm) / 60;
  const notes: ExtractedPitchNote[] = [];
  let minMidi = 127;
  let maxMidi = 0;

  for (const seg of segments) {
    const durSec = (seg.endFrame - seg.startFrame + 1) * hopSec;
    const avgClarity = seg.claritySum / seg.pitches.length;
    if (durSec < minNoteDurationSec || seg.pitches.length < 4 || avgClarity < 0.74) {
      continue;
    }

    const sortedPitches = [...seg.pitches].sort((a, b) => a - b);
    const medianMidiFloat = sortedPitches[Math.floor(sortedPitches.length / 2)];
    const quantizedMidi = snapScaleKey
      ? quantizeMidiToScale(medianMidiFloat, snapScaleKey)
      : Math.round(medianMidiFloat);
    const clampedMidi = Math.max(45, Math.min(86, quantizedMidi));

    const quantizedStart = Number(
      (Math.round(seg.startFrame * hopSec * beatsPerSec * 8) / 8).toFixed(3)
    );
    const rawDurBeats = durSec * beatsPerSec;
    const durationBeats = Number(
      Math.max(0.25, Math.round(rawDurBeats * 8) / 8).toFixed(3)
    );

    // Prevent zero-length / same-beat stacked notes that distort audio & Synth V
    let startBeat = quantizedStart;
    const prev = notes[notes.length - 1];
    if (prev) {
      if (startBeat <= prev.startBeat + 0.08) {
        // Merge very close colliding onset into the higher-confidence note instead of stacking
        if (avgClarity > prev.confidence && seg.pitches.length >= 6) {
          prev.midiPitch = clampedMidi;
          prev.confidence = Number(avgClarity.toFixed(2));
          prev.durationBeats = Number(
            Math.max(prev.durationBeats, durationBeats).toFixed(3)
          );
          minMidi = Math.min(minMidi, clampedMidi);
          maxMidi = Math.max(maxMidi, clampedMidi);
        }
        continue;
      }
      if (prev.startBeat + prev.durationBeats > startBeat) {
        prev.durationBeats = Number(
          Math.max(0.16, startBeat - prev.startBeat).toFixed(3)
        );
      }
    }

    minMidi = Math.min(minMidi, clampedMidi);
    maxMidi = Math.max(maxMidi, clampedMidi);

    // Smooth pitch contour and clamp to musical bounds so noisy mixes never cause warble/distortion
    const smoothPitches = smoothArray(smoothArray(seg.pitches));
    const sampleRatios = [0, 0.25, 0.5, 0.75, 1];
    const pitchPoints: PitchPoint[] = sampleRatios.map((r) => {
      const idx = Math.min(
        smoothPitches.length - 1,
        Math.max(0, Math.round(r * (smoothPitches.length - 1)))
      );
      const rawCents = (smoothPitches[idx] - clampedMidi) * 100;
      const cents = Math.round(Math.max(-65, Math.min(65, rawCents)));
      return { offsetRatio: r, cents };
    });

    // Conservative vibrato estimation on sustained, clean notes only
    let vibrato: VibratoConfig = { depthCents: 0, rateHz: 5.4, onsetRatio: 0.65 };
    if (durSec >= 0.55 && smoothPitches.length >= 18 && avgClarity >= 0.8) {
      const tailStart = Math.floor(smoothPitches.length * 0.45);
      const tail = smoothPitches.slice(tailStart);
      const tailMean = tail.reduce((a, b) => a + b, 0) / tail.length;
      const residuals = tail.map((p) => (p - tailMean) * 100);
      let maxAbs = 0;
      let zeroCrossings = 0;
      for (let k = 0; k < residuals.length; k++) {
        maxAbs = Math.max(maxAbs, Math.abs(residuals[k]));
        if (
          k > 0 &&
          ((residuals[k - 1] < 0 && residuals[k] >= 0) ||
            (residuals[k - 1] > 0 && residuals[k] <= 0))
        ) {
          zeroCrossings++;
        }
      }
      const tailDurSec = tail.length * hopSec;
      const estRateHz = zeroCrossings / 2 / Math.max(0.18, tailDurSec);
      if (maxAbs >= 16 && maxAbs <= 65 && estRateHz >= 3.8 && estRateHz <= 7.2) {
        vibrato = {
          depthCents: Math.min(42, Math.round(maxAbs * 0.62)),
          rateHz: Number(estRateHz.toFixed(1)),
          onsetRatio: 0.5,
        };
      }
    }

    const avgRms = seg.rmsSum / seg.pitches.length;
    const velocity = Math.max(66, Math.min(112, Math.round(68 + avgRms * 140)));
    const confidence = Number(avgClarity.toFixed(2));

    notes.push({
      startBeat,
      durationBeats,
      midiPitch: clampedMidi,
      velocity,
      pitchPoints,
      vibrato,
      confidence,
    });
  }

  onProgress?.(100);

  return {
    notes,
    detectedBpm,
    detectedTimeSignature,
    minMidi: notes.length > 0 ? minMidi : 60,
    maxMidi: notes.length > 0 ? maxMidi : 72,
    analyzedSec: Number((filtered.length / effectiveSr).toFixed(2)),
  };
}

export async function decodeAndTrackAudioBufferSource(
  source: ArrayBuffer,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(source.slice(0));
    const len = decoded.length;
    const channels = decoded.numberOfChannels;
    const mono = new Float32Array(len);
    for (let ch = 0; ch < channels; ch++) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        mono[i] += chData[i] / channels;
      }
    }
    return await extractVocalPitchFromPcm(mono, decoded.sampleRate, options);
  } finally {
    void ctx.close().catch(() => {});
  }
}
