import type { PitchPoint, TimeSignature, VibratoConfig } from '../types/studio';
import type { VocalIsolationEngine, VocalIsolationMeta } from './vocalSeparator';
import { runVocalIsolationInWorker } from './vocalSeparatorRunner';

export interface ExtractedPitchNote {
  startBeat: number;
  durationBeats: number;
  startSec?: number;
  durationSec?: number;
  midiPitch: number;
  velocity: number;
  pitchPoints: PitchPoint[];
  vibrato: VibratoConfig;
  confidence: number;
}

export interface PitchSegmentationTuning {
  /** Bridges short consonant/vibrato dropouts into sustained notes (0–320 ms). */
  dropoutBridgeMs: number;
  /** Note stability / split resistance (0 = responsive splits, 100 = smoother sustained holds). */
  stability: number;
  /** Minimum kept note length in ms (40–250 ms). */
  minNoteMs: number;
  /** Whole-track octave shift (-12, 0, or +12 semitones). */
  octaveShift: -12 | 0 | 12;
  /** Optional musical key scale snap (e.g. "C Major"). */
  snapScaleKey?: string | null;
}

export const DEFAULT_PITCH_TUNING: PitchSegmentationTuning = {
  dropoutBridgeMs: 200,
  stability: 58,
  minNoteMs: 85,
  octaveShift: 0,
  snapScaleKey: null,
};

export interface PitchDiagnostics {
  avgConfidence: number;
  voicedRatio: number;
  jumpFlagCount: number;
  vibratoNoteCount: number;
  bleedRisk: 'low' | 'moderate' | 'high';
}

export interface CachedPitchAnalysis {
  analyzedSec: number;
  hopSec: number;
  frameCount: number;
  /** Downsampled isolated vocal waveform envelope peaks in [0..1] for fast canvas rendering. */
  waveformPeaks: Float32Array;
  /** Downsampled original mix waveform envelope peaks in [0..1] for before/after ghost overlay. */
  rawWaveformPeaks?: Float32Array;
  /** Continuous Viterbi-decoded MIDI pitch trace (0 = unvoiced). */
  midiTrace: Float32Array;
  /** Per-frame voiced probability [0..1]. */
  voicedProb: Float32Array;
  /** Per-frame normalized vocal-band RMS [0..1]. */
  vocalRms: Float32Array;
  /** Per-frame harmonic confidence [0..1]. */
  confidence: Float32Array;
  /** Per-frame diagnostic marker (1 = sudden octave/leap ambiguity, 2 = low-clarity bleed). */
  octaveJumpFlags?: Uint8Array;
  detectedBpm: number;
  detectedTimeSignature: TimeSignature;
  isStereoMix: boolean;
  /** Optional original AudioBuffer slice for A/B preview audition. */
  sourceSampleRate?: number;
}

export interface PitchTrackingResult {
  notes: ExtractedPitchNote[];
  detectedBpm: number;
  detectedTimeSignature: TimeSignature;
  minMidi: number;
  maxMidi: number;
  analyzedSec: number;
  vocalStartSec?: number;
  vocalEndSec?: number;
  longestNoteBeats?: number;
  isStereoMix?: boolean;
  isFlatDrone?: boolean;
  diagnostics?: PitchDiagnostics;
  analysis?: CachedPitchAnalysis;
  tuning?: PitchSegmentationTuning;
  isolationMeta?: VocalIsolationMeta;
  isolatedVocalPcm?: Float32Array;
  isolatedVocalSampleRate?: number;
  removedBackingPcm?: Float32Array;
}

export interface PitchTrackingOptions {
  targetBpm?: number;
  autoDetectBpm?: boolean;
  minVocalHz?: number;
  maxVocalHz?: number;
  minNoteDurationSec?: number;
  snapScaleKey?: string | null;
  lowSpecFast?: boolean;
  tuning?: Partial<PitchSegmentationTuning>;
  /** Controls built-in vocal separation stage before pYIN tracking. */
  isolationEngine?: VocalIsolationEngine;
  /** 0 (gentle) to 100 (aggressive background cut). Default: 68. */
  isolationStrength?: number;
  /** Optional pre-separated vocal stem (e.g. from local Desktop Demucs / audio-separator). */
  preIsolatedStem?: {
    samples: Float32Array;
    sampleRate: number;
    meta: VocalIsolationMeta;
  };
  /** When true, skip stereo Mid/Side & heavy pre-filtering because input is already isolated. */
  skipPreFilter?: boolean;
  /** Allows instant cancellation of background isolation & pitch analysis. */
  abortSignal?: AbortSignal;
  onStage?: (stage: string, pct: number) => void;
  onProgress?: (pct: number) => void;
}

// Full 22.05 kHz analysis matches the vocal separator rate and doubles lag resolution
// on high chorus notes (preventing coarse >1-semitone quantization errors at C5–G5).
const TARGET_ANALYSIS_SR = 22050;
const MIDI_MIN_STATE = 36; // C2 (~65 Hz)
const MIDI_MAX_STATE = 88; // E6 (~1318 Hz)
const NUM_PITCH_STATES = MIDI_MAX_STATE - MIDI_MIN_STATE + 1;
const UNVOICED_STATE = NUM_PITCH_STATES;
const TOTAL_STATES = NUM_PITCH_STATES + 1;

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
  if (srcRate <= dstRate + 100) return new Float32Array(input);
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

function buildWaveformPeaks(samples: Float32Array, targetBuckets = 1600): Float32Array {
  const len = samples.length;
  if (len === 0) return new Float32Array(0);
  const buckets = Math.max(64, Math.min(targetBuckets, len));
  const peaks = new Float32Array(buckets);
  const step = len / buckets;
  let globalMax = 1e-6;
  for (let b = 0; b < buckets; b++) {
    const i0 = Math.floor(b * step);
    const i1 = Math.min(len, Math.max(i0 + 1, Math.floor((b + 1) * step)));
    let maxAbs = 0;
    for (let i = i0; i < i1; i++) {
      const a = Math.abs(samples[i]);
      if (a > maxAbs) maxAbs = a;
    }
    peaks[b] = maxAbs;
    if (maxAbs > globalMax) globalMax = maxAbs;
  }
  const inv = 1 / globalMax;
  for (let b = 0; b < buckets; b++) {
    peaks[b] = Math.min(1, peaks[b] * inv);
  }
  return peaks;
}

function applyBiquadInPlace(
  samples: Float32Array,
  b0: number,
  b1: number,
  b2: number,
  a1: number,
  a2: number
): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x0 = samples[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    samples[i] = y0;
  }
}

function applyBiquadLowpassInPlace(
  samples: Float32Array,
  sr: number,
  cutoffHz: number,
  passes = 1
): void {
  const clamped = Math.max(20, Math.min(sr * 0.45, cutoffHz));
  const w0 = (2 * Math.PI * clamped) / sr;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = ((1 - cosw) * 0.5) / a0;
  const b1 = (1 - cosw) / a0;
  const b2 = b0;
  const a1 = (-2 * cosw) / a0;
  const a2 = (1 - alpha) / a0;
  for (let p = 0; p < passes; p++) {
    applyBiquadInPlace(samples, b0, b1, b2, a1, a2);
  }
}

function applyBiquadHighpassInPlace(
  samples: Float32Array,
  sr: number,
  cutoffHz: number,
  passes = 1
): void {
  const clamped = Math.max(20, Math.min(sr * 0.45, cutoffHz));
  const w0 = (2 * Math.PI * clamped) / sr;
  const cosw = Math.cos(w0);
  const sinw = Math.sin(w0);
  const alpha = sinw / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = ((1 + cosw) * 0.5) / a0;
  const b1 = -(1 + cosw) / a0;
  const b2 = b0;
  const a1 = (-2 * cosw) / a0;
  const a2 = (1 - alpha) / a0;
  for (let p = 0; p < passes; p++) {
    applyBiquadInPlace(samples, b0, b1, b2, a1, a2);
  }
}

/**
 * Two-band Mid/Side center vocal enhancement for stereo commercial mixes & 30s previews:
 * - Steep 2nd-order Butterworth crossover at 240 Hz isolates kick/bass from lead vocal.
 * - Attenuates wide stereo guitars, synth pads, and reverb tails while keeping center vocals intact.
 * - Leaves mono / acapella stems completely untouched.
 */
function buildCenterEnhancedVocalMono(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): { vocalMono: Float32Array; fullBandMono: Float32Array; isStereoMix: boolean } {
  const len = Math.min(left.length, right.length);
  const mid = new Float32Array(len);
  const side = new Float32Array(len);
  let midEnergySum = 0;
  let sideEnergySum = 0;

  for (let i = 0; i < len; i++) {
    const m = (left[i] + right[i]) * 0.5;
    const s = (left[i] - right[i]) * 0.5;
    mid[i] = m;
    side[i] = s;
    midEnergySum += m * m;
    sideEnergySum += s * s;
  }

  const midRms = Math.sqrt(midEnergySum / Math.max(1, len));
  const sideRms = Math.sqrt(sideEnergySum / Math.max(1, len));

  if (sideRms < midRms * 0.08 || midRms < 1e-6) {
    return { vocalMono: new Float32Array(mid), fullBandMono: mid, isStereoMix: false };
  }

  const midVocal = new Float32Array(mid);
  applyBiquadHighpassInPlace(midVocal, sampleRate, 240, 2);
  const midLow = new Float32Array(mid);
  applyBiquadLowpassInPlace(midLow, sampleRate, 240, 2);

  const sideVocal = new Float32Array(side);
  applyBiquadHighpassInPlace(sideVocal, sampleRate, 240, 2);

  const blockSize = Math.max(64, Math.floor(sampleRate * 0.025));
  const out = new Float32Array(len);
  let prevVocalGain = 1;
  let prevLowGain = 0.06;

  for (let start = 0; start < len; start += blockSize) {
    const end = Math.min(len, start + blockSize);
    let mvE = 0;
    let svE = 0;
    let mlE = 0;
    for (let i = start; i < end; i++) {
      mvE += midVocal[i] * midVocal[i];
      svE += sideVocal[i] * sideVocal[i];
      mlE += midLow[i] * midLow[i];
    }
    const count = Math.max(1, end - start);
    const mvR = Math.sqrt(mvE / count);
    const svR = Math.sqrt(svE / count);
    const mlR = Math.sqrt(mlE / count);

    const vocalRatio = mvR / Math.max(1e-6, mvR + svR * 1.48);
    const targetVocalGain = Math.max(0.05, Math.min(1.0, Math.pow(vocalRatio, 1.35) * 1.7));
    const vocalVsBass = mvR / Math.max(1e-6, mvR + mlR * 1.35);
    const targetLowGain = Math.max(0.0, Math.min(0.11, vocalVsBass * 0.14));

    for (let i = start; i < end; i++) {
      const alpha = (i - start) / count;
      const vGain = prevVocalGain + (targetVocalGain - prevVocalGain) * alpha;
      const lGain = prevLowGain + (targetLowGain - prevLowGain) * alpha;
      out[i] = midVocal[i] * vGain + midLow[i] * lGain;
    }
    prevVocalGain = targetVocalGain;
    prevLowGain = targetLowGain;
  }

  return { vocalMono: out, fullBandMono: mid, isStereoMix: true };
}

/**
 * Pure-DSP Harmonic/Percussive Transient Suppressor:
 * Dampens crisp drum/snare/hi-hat transients (short sharp energy spikes vs sustained vocal floor)
 * without smearing sustained vocal harmonics, giving pYIN much cleaner periodicity on real mixes.
 */
function suppressPercussiveTransientsInPlace(samples: Float32Array, sr: number): void {
  const shortWin = Math.max(32, Math.floor(sr * 0.008)); // 8ms burst detector
  const blockCount = Math.ceil(samples.length / shortWin);
  if (blockCount < 8) return;

  const rmsArr = new Float32Array(blockCount);
  for (let b = 0; b < blockCount; b++) {
    const s0 = b * shortWin;
    const s1 = Math.min(samples.length, s0 + shortWin);
    let e = 0;
    for (let i = s0; i < s1; i++) e += samples[i] * samples[i];
    rmsArr[b] = Math.sqrt(e / Math.max(1, s1 - s0));
  }

  // Smooth harmonic floor using local 7-block median approximation (~56ms)
  const tmp = new Float32Array(7);
  let prevGain = 1;
  for (let b = 0; b < blockCount; b++) {
    let k = 0;
    for (let d = -3; d <= 3; d++) {
      const idx = Math.max(0, Math.min(blockCount - 1, b + d));
      tmp[k++] = rmsArr[idx];
    }
    // Partial insertion sort for exact median of 7
    for (let i = 1; i < 7; i++) {
      const v = tmp[i];
      let j = i - 1;
      while (j >= 0 && tmp[j] > v) {
        tmp[j + 1] = tmp[j];
        j--;
      }
      tmp[j + 1] = v;
    }
    const harmFloor = tmp[3];
    const currRms = rmsArr[b];
    // If energy jumps > 2.3x above the sustained local median, gently attenuate the transient spike
    let targetGain = 1.0;
    if (currRms > 1e-4 && harmFloor > 1e-5 && currRms > harmFloor * 2.3) {
      targetGain = Math.max(0.32, Math.min(1.0, (harmFloor * 2.1) / currRms));
    }

    const s0 = b * shortWin;
    const s1 = Math.min(samples.length, s0 + shortWin);
    const len = Math.max(1, s1 - s0);
    for (let i = s0; i < s1; i++) {
      const alpha = (i - s0) / len;
      samples[i] *= prevGain + (targetGain - prevGain) * alpha;
    }
    prevGain = targetGain;
  }
}

function applyVocalBandpassInPlace(
  samples: Float32Array,
  sr: number,
  isStereoMix: boolean
): void {
  applyBiquadHighpassInPlace(samples, sr, isStereoMix ? 185 : 90, 2);
  applyBiquadLowpassInPlace(samples, sr, 3000, 2);
}

function computeVocalFormantRatios(
  fullBandMono: Float32Array,
  vocalTargetMono: Float32Array,
  sr: number,
  frameSize: number,
  hopSize: number
): Float32Array {
  const low = new Float32Array(fullBandMono);
  applyBiquadHighpassInPlace(low, sr, 70, 1);
  applyBiquadLowpassInPlace(low, sr, 240, 2);

  const formant = new Float32Array(vocalTargetMono);
  applyBiquadHighpassInPlace(formant, sr, 380, 2);
  applyBiquadLowpassInPlace(formant, sr, 2800, 2);

  const frameCount = Math.max(0, Math.floor((vocalTargetMono.length - frameSize) / hopSize));
  const ratios = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    let eLow = 0;
    let eForm = 0;
    for (let i = 0; i < frameSize; i++) {
      const l = low[start + i];
      const v = formant[start + i];
      eLow += l * l;
      eForm += v * v;
    }
    const rLow = Math.sqrt(eLow / frameSize);
    const rForm = Math.sqrt(eForm / frameSize);
    ratios[f] = rForm / Math.max(1e-6, rForm + rLow);
  }
  return ratios;
}

function computeRmsEnvelope(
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

function computeDualBandOnsetFlux(
  mono: Float32Array,
  sr: number
): { flux: Float32Array; frameRateHz: number } {
  const hopSize = Math.max(32, Math.round(sr * 0.01));
  const frameSize = Math.max(hopSize * 2, Math.round(sr * 0.025));
  const frameRateHz = sr / hopSize;
  const frameCount = Math.max(0, Math.floor((mono.length - frameSize) / hopSize));
  if (frameCount < 32) {
    return { flux: new Float32Array(0), frameRateHz };
  }

  const dt = 1 / sr;
  const lpRc = 1 / (2 * Math.PI * 250);
  const lpAlpha = dt / (lpRc + dt);
  const lowBand = new Float32Array(mono.length);
  const highBand = new Float32Array(mono.length);
  let lp = 0;
  for (let i = 0; i < mono.length; i++) {
    lp = lp + lpAlpha * (mono[i] - lp);
    lowBand[i] = lp;
    highBand[i] = mono[i] - lp;
  }

  const flux = new Float32Array(frameCount);
  let prevLow = 0;
  let prevHigh = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    let eLow = 0;
    let eHigh = 0;
    for (let i = 0; i < frameSize; i++) {
      const l = lowBand[start + i];
      const h = highBand[start + i];
      eLow += l * l;
      eHigh += h * h;
    }
    const cLow = Math.log1p(Math.sqrt(eLow / frameSize) * 40);
    const cHigh = Math.log1p(Math.sqrt(eHigh / frameSize) * 40);
    if (f > 0) {
      const dLow = Math.max(0, cLow - prevLow);
      const dHigh = Math.max(0, cHigh - prevHigh);
      flux[f] = dLow * 1.15 + dHigh * 0.9;
    }
    prevLow = cLow;
    prevHigh = cHigh;
  }

  const normFlux = new Float32Array(frameCount);
  const winRadius = 8;
  for (let i = 0; i < frameCount; i++) {
    const lo = Math.max(0, i - winRadius);
    const hi = Math.min(frameCount - 1, i + winRadius);
    let sum = 0;
    for (let k = lo; k <= hi; k++) sum += flux[k];
    const localMean = sum / (hi - lo + 1);
    normFlux[i] = Math.max(0, flux[i] - localMean * 0.72);
  }

  return { flux: normFlux, frameRateHz };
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

function estimateTempoAndMeterFromAudio(
  mono: Float32Array,
  sr: number
): { bpm: number; timeSignature: TimeSignature } {
  const { flux, frameRateHz } = computeDualBandOnsetFlux(mono, sr);
  if (flux.length < 150) {
    return { bpm: 120, timeSignature: '4/4' };
  }

  const maxFrames = Math.min(flux.length, Math.round(frameRateHz * 75));
  const startOff = flux.length > maxFrames ? Math.floor((flux.length - maxFrames) * 0.35) : 0;
  const slice = flux.length > maxFrames ? flux.subarray(startOff, startOff + maxFrames) : flux;

  const minLag = Math.max(12, Math.floor((60 / 200) * frameRateHz));
  const maxLag = Math.min(slice.length - 16, Math.ceil((60 / 55) * frameRateHz));

  const corrTable = new Float32Array(maxLag + 4);
  for (let lag = Math.max(4, minLag - 2); lag <= Math.min(slice.length - 4, maxLag + 2); lag++) {
    corrTable[lag] = normalizedAutocorrAtLag(slice, lag);
  }

  let bestLag = Math.round((60 / 120) * frameRateHz);
  let bestWeighted = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const candBpm = (60 * frameRateHz) / lag;
    const c1 = corrTable[lag];
    const c2 = lag * 2 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 2) : 0;
    const c3 = lag * 3 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 3) : 0;
    const c4 = lag * 4 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 4) : 0;
    const rawComb = c1 * 0.48 + c2 * 0.28 + c3 * 0.12 + c4 * 0.12;
    const logDist = Math.log2(candBpm / 120);
    const prior = Math.exp(-(logDist * logDist) / 0.85);
    const weighted = rawComb * prior;

    if (weighted > bestWeighted) {
      bestWeighted = weighted;
      bestLag = lag;
    }
  }

  let refinedLag = bestLag;
  if (bestLag > minLag && bestLag < maxLag) {
    const s0 = corrTable[bestLag - 1];
    const s1 = corrTable[bestLag];
    const s2 = corrTable[bestLag + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) <= 0.75) {
        refinedLag = bestLag + shift;
      }
    }
  }

  let exactBpm = (60 * frameRateHz) / Math.max(1, refinedLag);
  const halfLag = refinedLag * 0.5;
  const doubleLag = refinedLag * 2;
  if (exactBpm < 86 && halfLag >= minLag) {
    const cHalf = normalizedAutocorrAtLag(slice, halfLag);
    if (cHalf >= corrTable[bestLag] * 0.86) {
      exactBpm *= 2;
    }
  } else if (exactBpm > 168 && doubleLag <= maxLag) {
    const cDouble = normalizedAutocorrAtLag(slice, doubleLag);
    if (cDouble >= corrTable[bestLag] * 0.96) {
      exactBpm *= 0.5;
    }
  }

  let bpm = Math.round(exactBpm * 10) / 10;
  if (Math.abs(bpm - Math.round(bpm)) <= 0.25) bpm = Math.round(bpm);
  bpm = Math.max(55, Math.min(200, bpm));

  const beatLag = (60 / bpm) * frameRateHz;
  let timeSignature: TimeSignature = '4/4';
  if (slice.length >= beatLag * 10) {
    const s3 = normalizedAutocorrAtLag(slice, beatLag * 3);
    const s4 = normalizedAutocorrAtLag(slice, beatLag * 4);
    const s6 = normalizedAutocorrAtLag(slice, beatLag * 6);
    const subTriplet = normalizedAutocorrAtLag(slice, (beatLag * 2) / 3);
    const subDuple = normalizedAutocorrAtLag(slice, beatLag / 2);
    if (subTriplet > subDuple * 1.18 && s6 > s4 * 1.06) {
      timeSignature = '6/8';
    } else if (s3 > s4 * 1.2 && s3 > 0.14) {
      timeSignature = '3/4';
    }
  }

  return { bpm, timeSignature };
}

interface PyinCandidate {
  midi: number;
  prob: number;
  clarity: number;
}

/**
 * Multi-candidate Probabilistic YIN (pYIN) frame extractor:
 * Evaluates all local CMND troughs across the vocal band using a Beta-shaped threshold
 * prior (inspired by Mauch & Dixon, 2014) so brief dips or harmonic competition do not
 * force a premature greedy commitment to an octave error or unvoiced zero.
 */
function extractPyinFrameCandidates(
  samples: Float32Array,
  startOffset: number,
  frameSize: number,
  sr: number,
  tauMin: number,
  tauMax: number,
  diffBuf: Float32Array,
  cmndBuf: Float32Array,
  minHz: number,
  maxHz: number
): PyinCandidate[] {
  const intWin = Math.min(540, frameSize - tauMax);
  if (intWin < 64) return [];

  diffBuf[0] = 0;
  cmndBuf[0] = 1;
  let runningSum = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let i = 0; i < intWin; i++) {
      const d = samples[startOffset + i] - samples[startOffset + i + tau];
      sum += d * d;
    }
    diffBuf[tau] = sum;
    runningSum += sum;
    cmndBuf[tau] = runningSum > 1e-12 ? (sum * tau) / runningSum : 1;
  }

  // Collect every local minimum in CMND across [tauMin, tauMax] (ascending tau = highest freq first)
  const localMins: Array<{ tau: number; val: number; isSubharmonic: boolean }> = [];
  for (let tau = Math.max(2, tauMin); tau < tauMax; tau++) {
    const v = cmndBuf[tau];
    if (v <= cmndBuf[tau - 1] && v <= cmndBuf[tau + 1] && v <= 0.62) {
      localMins.push({ tau, val: v, isSubharmonic: false });
    }
  }
  if (localMins.length === 0) return [];

  // Suppress integer-multiple sub-harmonics (2T, 3T, 4T...) only when the shorter period
  // is genuinely clean and at least as deep (or nearly as deep) as the longer period.
  // This prevents flipping real baritone/alto notes UP an octave when the 2nd harmonic is strong.
  for (let i = 0; i < localMins.length; i++) {
    const longer = localMins[i];
    for (let j = 0; j < i; j++) {
      const shorter = localMins[j];
      if (shorter.isSubharmonic) continue;
      if (shorter.val > 0.24) continue;
      const ratio = longer.tau / shorter.tau;
      const nearestInt = Math.round(ratio);
      if (
        nearestInt >= 2 &&
        nearestInt <= 12 &&
        Math.abs(ratio - nearestInt) / nearestInt <= 0.048 &&
        shorter.val <= Math.max(0.16, longer.val + 0.065)
      ) {
        longer.isSubharmonic = true;
        break;
      }
    }
  }

  // Beta-CDF-like weight: strongly favors very low CMND dips while retaining secondary troughs
  const candidates: PyinCandidate[] = [];
  for (const lm of localMins) {
    const t = lm.tau;
    const s0 = cmndBuf[t - 1];
    const s1 = cmndBuf[t];
    const s2 = cmndBuf[t + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    let refinedTau = t;
    if (Math.abs(denom) > 1e-7) {
      const shift = (s2 - s0) / denom;
      if (Math.abs(shift) <= 0.8) refinedTau = t + shift;
    }
    if (refinedTau <= 0) continue;

    const hz = sr / refinedTau;
    if (hz < minHz || hz > maxHz) continue;
    const midi = 69 + 12 * Math.log2(hz / 440);
    if (midi < MIDI_MIN_STATE - 0.5 || midi > MIDI_MAX_STATE + 0.5) continue;

    // Clarity in [0..1]
    const clarity = Math.max(0, Math.min(1, 1 - s1));
    // Smooth threshold-passing probability mimicking pYIN Beta(2, 18) CDF with strong dip contrast
    const pPass =
      s1 <= 0.06
        ? 0.98
        : s1 <= 0.18
        ? 0.98 - ((s1 - 0.06) / 0.12) * 0.36
        : s1 <= 0.38
        ? 0.62 - ((s1 - 0.18) / 0.2) * 0.44
        : Math.max(0.02, 0.18 - ((s1 - 0.38) / 0.24) * 0.16);

    // Fair vocal-range prior: completely flat across G#2–C6 (MIDI 44–84) so baritones & sopranos are never biased
    const vocalPrior =
      midi >= 44 && midi <= 84
        ? 1.0
        : midi < 44
        ? Math.max(0.72, 1.0 - (44 - midi) * 0.03)
        : Math.max(0.72, 1.0 - (midi - 84) * 0.03);

    const subHarmWeight = lm.isSubharmonic ? 0.14 : 1.0;

    candidates.push({
      midi,
      prob: pPass * vocalPrior * subHarmWeight,
      clarity,
    });
  }

  candidates.sort((a, b) => b.prob - a.prob);
  return candidates.slice(0, 6);
}

/**
 * Global Viterbi HMM melody decoder:
 * Finds the maximum-likelihood sequence of vocal MIDI states + unvoiced state
 * across the entire track, enforcing smooth melodic continuity, resisting octave flips,
 * and preserving genuine wide chorus leaps.
 */
function decodeViterbiMelody(
  frameCandidates: PyinCandidate[][],
  frameEnergyMask: Float32Array,
  frameFormantMask: Float32Array | null
): { midiTrace: Float32Array; voicedProb: Float32Array; confidence: Float32Array } {
  const T = frameCandidates.length;
  const midiTrace = new Float32Array(T);
  const voicedProb = new Float32Array(T);
  const confidence = new Float32Array(T);
  if (T === 0) return { midiTrace, voicedProb, confidence };

  const NEG_INF = -1e12;
  const prevScores = new Float64Array(TOTAL_STATES);
  const currScores = new Float64Array(TOTAL_STATES);
  const backptr = new Uint8Array(T * TOTAL_STATES);

  // Precompute balanced transition log-probability matrix between pitch states.
  // Scaled relative to emission log-probabilities so true melodic leaps and rapid steps
  // override stale pitch history immediately while still suppressing spurious octave flips.
  const pitchTrans = new Float64Array(NUM_PITCH_STATES * NUM_PITCH_STATES);
  for (let i = 0; i < NUM_PITCH_STATES; i++) {
    for (let j = 0; j < NUM_PITCH_STATES; j++) {
      const diff = Math.abs(i - j);
      let logP: number;
      if (diff === 0) logP = 0.0;
      else if (diff <= 2) logP = -0.075 * diff;
      else if (diff <= 5) logP = -0.15 - 0.11 * (diff - 2);
      else if (diff <= 9) logP = -0.48 - 0.15 * (diff - 5);
      // Symmetric octave-error barrier prevents ±11/±13 st slips from sneaking past ±12 st
      else if (diff === 12) logP = -2.45;
      else if (diff === 11 || diff === 13) logP = -2.08;
      else if (diff === 10 || diff === 14) logP = -1.68;
      else logP = -1.35 - 0.08 * (diff - 14);
      pitchTrans[i * NUM_PITCH_STATES + j] = logP;
    }
  }

  const STAY_UNVOICED = -0.06;
  const UNVOICED_TO_VOICED = -0.95;
  const VOICED_TO_UNVOICED = -0.95;
  const UNVOICED_EMIT_BIAS = 0.02;

  // Store continuous candidate MIDI closest to each integer state per frame
  const bestStateMidi = new Float32Array(NUM_PITCH_STATES);
  const bestStateClarity = new Float32Array(NUM_PITCH_STATES);
  const emission = new Float64Array(TOTAL_STATES);

  // Helper to fill emission log-probs for frame t
  const fillEmission = (t: number) => {
    for (let s = 0; s < TOTAL_STATES; s++) emission[s] = -7.8;
    bestStateMidi.fill(0);
    bestStateClarity.fill(0);

    const energy = frameEnergyMask[t];
    const formant = frameFormantMask ? frameFormantMask[t] : 1.0;
    const cands = frameCandidates[t];
    const activeGate = energy * formant;

    if (cands.length === 0 || activeGate < 0.032) {
      emission[UNVOICED_STATE] = Math.log(0.97);
      return;
    }

    let maxVoicedP = 0;
    for (const c of cands) {
      const state = Math.max(0, Math.min(NUM_PITCH_STATES - 1, Math.round(c.midi) - MIDI_MIN_STATE));
      const pScaled = Math.max(0.01, Math.min(0.98, c.prob * (0.52 + 0.48 * activeGate)));
      const logE = Math.log(pScaled) * 1.45;
      if (logE > emission[state]) {
        emission[state] = logE;
        bestStateMidi[state] = c.midi;
        bestStateClarity[state] = c.clarity;
      }
      if (pScaled > maxVoicedP) maxVoicedP = pScaled;
    }

    const pUnvoiced = Math.max(0.02, Math.min(0.96, 1 - maxVoicedP * 0.96));
    emission[UNVOICED_STATE] = Math.log(pUnvoiced) * 1.45 + UNVOICED_EMIT_BIAS;
  };

  // Initialization at frame 0
  fillEmission(0);
  for (let s = 0; s < TOTAL_STATES; s++) {
    prevScores[s] = emission[s] + (s === UNVOICED_STATE ? 0 : -0.8);
  }

  // Forward pass
  for (let t = 1; t < T; t++) {
    fillEmission(t);
    const rowOff = t * TOTAL_STATES;

    // Best voiced previous state for quick transition into unvoiced
    let bestPrevVoicedScore = NEG_INF;
    let bestPrevVoicedIdx = 0;
    for (let p = 0; p < NUM_PITCH_STATES; p++) {
      if (prevScores[p] > bestPrevVoicedScore) {
        bestPrevVoicedScore = prevScores[p];
        bestPrevVoicedIdx = p;
      }
    }

    for (let s = 0; s < NUM_PITCH_STATES; s++) {
      let best = prevScores[UNVOICED_STATE] + UNVOICED_TO_VOICED;
      let arg = UNVOICED_STATE;
      // Search plausible melodic band (+/- 18 semitones covers all singing intervals cleanly)
      const pLo = Math.max(0, s - 18);
      const pHi = Math.min(NUM_PITCH_STATES - 1, s + 18);
      for (let p = pLo; p <= pHi; p++) {
        const sc = prevScores[p] + pitchTrans[p * NUM_PITCH_STATES + s];
        if (sc > best) {
          best = sc;
          arg = p;
        }
      }
      currScores[s] = best + emission[s];
      backptr[rowOff + s] = arg;
    }

    // Unvoiced state update
    const stayU = prevScores[UNVOICED_STATE] + STAY_UNVOICED;
    const fromV = bestPrevVoicedScore + VOICED_TO_UNVOICED;
    if (stayU >= fromV) {
      currScores[UNVOICED_STATE] = stayU + emission[UNVOICED_STATE];
      backptr[rowOff + UNVOICED_STATE] = UNVOICED_STATE;
    } else {
      currScores[UNVOICED_STATE] = fromV + emission[UNVOICED_STATE];
      backptr[rowOff + UNVOICED_STATE] = bestPrevVoicedIdx;
    }

    prevScores.set(currScores);
  }

  // Backtrack globally optimal path
  const path = new Uint8Array(T);
  let lastBestState = UNVOICED_STATE;
  let lastBestScore = prevScores[UNVOICED_STATE];
  for (let s = 0; s < NUM_PITCH_STATES; s++) {
    if (prevScores[s] > lastBestScore) {
      lastBestScore = prevScores[s];
      lastBestState = s;
    }
  }
  path[T - 1] = lastBestState;
  for (let t = T - 2; t >= 0; t--) {
    path[t] = backptr[(t + 1) * TOTAL_STATES + path[t + 1]];
  }

  // Reconstruct continuous sub-semitone MIDI trace & confidence
  for (let t = 0; t < T; t++) {
    const st = path[t];
    if (st === UNVOICED_STATE) {
      midiTrace[t] = 0;
      voicedProb[t] = 0;
      confidence[t] = 0;
      continue;
    }
    const targetMidi = st + MIDI_MIN_STATE;
    const cands = frameCandidates[t];
    let bestCand: PyinCandidate | null = null;
    let bestDist = Infinity;
    for (const c of cands) {
      const d = Math.abs(c.midi - targetMidi);
      if (d < bestDist && d <= 1.2) {
        bestDist = d;
        bestCand = c;
      }
    }
    midiTrace[t] = bestCand ? bestCand.midi : targetMidi;
    voicedProb[t] = bestCand ? Math.min(1, bestCand.prob * frameEnergyMask[t]) : 0.45 * frameEnergyMask[t];
    confidence[t] = bestCand ? bestCand.clarity : 0.45;
  }

  return { midiTrace, voicedProb, confidence };
}

function rollingMedian(values: number[], tailLen = 5): number {
  const slice = values.slice(Math.max(0, values.length - tailLen)).sort((a, b) => a - b);
  return slice[Math.floor(slice.length / 2)] ?? values[values.length - 1] ?? 60;
}

function measureVibratoAndContour(
  segmentMidi: number[],
  dominantMidi: number,
  hopSec: number
): { pitchPoints: PitchPoint[]; vibrato: VibratoConfig } {
  const count = segmentMidi.length;
  const durSec = count * hopSec;
  if (count < 2) {
    return {
      pitchPoints: [
        { offsetRatio: 0, cents: 0 },
        { offsetRatio: 1, cents: 0 },
      ],
      vibrato: { depthCents: 0, rateHz: 5.2, onsetRatio: 0.45 },
    };
  }

  const maxPts = durSec >= 1.4 ? 28 : durSec >= 0.7 ? 18 : 10;
  const pitchPoints: PitchPoint[] = [];
  const sampleCount = Math.min(count, maxPts);
  for (let i = 0; i < sampleCount; i++) {
    const idx = sampleCount === 1 ? 0 : Math.round((i / (sampleCount - 1)) * (count - 1));
    const cents = Math.round(
      Math.max(-240, Math.min(240, (segmentMidi[idx] - dominantMidi) * 100))
    );
    pitchPoints.push({
      offsetRatio: Number((sampleCount === 1 ? 0 : i / (sampleCount - 1)).toFixed(3)),
      cents,
    });
  }
  pitchPoints[0].offsetRatio = 0;
  pitchPoints[pitchPoints.length - 1].offsetRatio = 1;

  // Estimate natural vibrato depth & rate on sustained notes (>= 0.34s) using
  // a linearly detrended tail so scoops or gentle fall-offs never mask real vibrato.
  let vibrato: VibratoConfig = { depthCents: 0, rateHz: 5.3, onsetRatio: 0.45 };
  if (durSec >= 0.34 && count >= 14) {
    const tailStart = Math.floor(count * 0.25);
    const tail = segmentMidi.slice(tailStart);
    const mLen = tail.length;
    if (mLen >= 10) {
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let sxy = 0;
      for (let i = 0; i < mLen; i++) {
        sx += i;
        sy += tail[i];
        sxx += i * i;
        sxy += i * tail[i];
      }
      const denom = mLen * sxx - sx * sx;
      const slope = Math.abs(denom) > 1e-9 ? (mLen * sxy - sx * sy) / denom : 0;
      const intercept = (sy - slope * sx) / mLen;
      const devs = tail.map((m, i) => (m - (intercept + slope * i)) * 100);
      const rmsCents = Math.sqrt(devs.reduce((a, b) => a + b * b, 0) / mLen);
      let zeroCrossings = 0;
      for (let i = 1; i < mLen; i++) {
        if ((devs[i - 1] < 0 && devs[i] >= 0) || (devs[i - 1] > 0 && devs[i] <= 0)) {
          zeroCrossings++;
        }
      }
      const tailDur = mLen * hopSec;
      const estRate = tailDur > 0.14 ? zeroCrossings / (2 * tailDur) : 5.3;
      if (rmsCents >= 8 && rmsCents <= 85 && estRate >= 3.0 && estRate <= 8.8) {
        vibrato = {
          depthCents: Math.round(Math.min(68, rmsCents * 1.41)),
          rateHz: Number(estRate.toFixed(1)),
          onsetRatio: 0.32,
        };
      }
    }
  }

  return { pitchPoints, vibrato };
}

/**
 * Instantly re-segments a cached Viterbi pitch analysis into sustained vocal notes.
 * Runs in < 5ms so preview modal sliders update live without re-decoding audio.
 */
export function segmentAnalysisToNotes(
  analysis: CachedPitchAnalysis,
  bpm: number,
  partialTuning?: Partial<PitchSegmentationTuning>
): PitchTrackingResult {
  const tuning: PitchSegmentationTuning = {
    dropoutBridgeMs: Math.max(0, Math.min(320, partialTuning?.dropoutBridgeMs ?? DEFAULT_PITCH_TUNING.dropoutBridgeMs)),
    stability: Math.max(0, Math.min(100, partialTuning?.stability ?? DEFAULT_PITCH_TUNING.stability)),
    minNoteMs: Math.max(40, Math.min(250, partialTuning?.minNoteMs ?? DEFAULT_PITCH_TUNING.minNoteMs)),
    octaveShift:
      partialTuning?.octaveShift === -12 || partialTuning?.octaveShift === 12
        ? partialTuning.octaveShift
        : 0,
    snapScaleKey: partialTuning?.snapScaleKey ?? null,
  };

  const { midiTrace, confidence, vocalRms, hopSec } = analysis;
  const n = midiTrace.length;
  const safeBpm = Math.max(40, Math.min(240, bpm || analysis.detectedBpm || 120));
  const beatsPerSec = safeBpm / 60;

  if (n === 0) {
    return {
      notes: [],
      detectedBpm: safeBpm,
      detectedTimeSignature: analysis.detectedTimeSignature,
      minMidi: 60,
      maxMidi: 60,
      analyzedSec: analysis.analyzedSec,
      isStereoMix: analysis.isStereoMix,
      isFlatDrone: false,
      analysis,
      tuning,
    };
  }

  // Working copy with octave shift & dropout bridging
  const workMidi = new Float32Array(midiTrace);
  if (tuning.octaveShift !== 0) {
    for (let i = 0; i < n; i++) {
      if (workMidi[i] > 0) {
        workMidi[i] = Math.max(24, Math.min(108, workMidi[i] + tuning.octaveShift));
      }
    }
  }

  // Stage A: Smoothly bridge short consonant / vibrato unvoiced dropouts (up to dropoutBridgeMs)
  // using linear interpolation so expressive bends never flatten into horizontal plateaus.
  const maxGapFrames = Math.round(tuning.dropoutBridgeMs / 1000 / Math.max(0.004, hopSec));
  const maxBridgeSemitones = 0.65 + (tuning.stability / 100) * 0.35; // ~0.65 to 1.00 semitones

  if (maxGapFrames >= 1) {
    let i = 0;
    while (i < n) {
      if (workMidi[i] > 0) {
        i++;
        continue;
      }
      const gapStart = i;
      while (i < n && workMidi[i] <= 0) i++;
      const gapEnd = i;
      const gapLen = gapEnd - gapStart;

      if (gapStart > 0 && gapEnd < n && gapLen <= maxGapFrames) {
        const leftMidi = workMidi[gapStart - 1];
        const rightMidi = workMidi[gapEnd];
        const pitchDiff = Math.abs(rightMidi - leftMidi);
        const gapSec = gapLen * hopSec;
        // Never bridge across a true silence/breath dip between re-sung identical pitches ("la-la-la")
        let hasRealSilenceDip = false;
        if (gapSec >= 0.03) {
          const leftRms = vocalRms[Math.max(0, gapStart - 2)] || vocalRms[gapStart - 1] || 0;
          const rightRms = vocalRms[Math.min(n - 1, gapEnd + 1)] || vocalRms[gapEnd] || 0;
          const refRms = Math.min(leftRms, rightRms);
          let minGapRms = Infinity;
          for (let g = gapStart; g < gapEnd; g++) {
            if (vocalRms[g] < minGapRms) minGapRms = vocalRms[g];
          }
          if (refRms > 0.06 && minGapRms < refRms * 0.4) {
            hasRealSilenceDip = true;
          }
        }
        const allowBridge =
          !hasRealSilenceDip &&
          (pitchDiff <= maxBridgeSemitones || (gapSec <= 0.065 && pitchDiff <= 1.2));

        if (allowBridge) {
          for (let k = gapStart; k < gapEnd; k++) {
            const frac = (k - gapStart + 1) / (gapLen + 1);
            workMidi[k] = leftMidi + (rightMidi - leftMidi) * frac;
          }
        }
      }
    }
  }

  // Stage B: Light 3-frame median smoothing to tame single-frame micro-glitches while keeping scoops
  const smoothed = new Float32Array(workMidi);
  for (let i = 1; i < n - 1; i++) {
    const a = workMidi[i - 1];
    const b = workMidi[i];
    const c = workMidi[i + 1];
    if (a > 0 && b > 0 && c > 0) {
      const sorted = [a, b, c].sort((x, y) => x - y);
      smoothed[i] = sorted[1];
    }
  }

  // Stage C: Segment continuous voiced frames into sustained notes with isolated pending-break hysteresis
  // (divergent frames are buffered separately so they never pollute the current note's median anchor).
  const splitThreshold = 0.52 + (tuning.stability / 100) * 0.42; // 0.52 to 0.94 st (0.76 st at default stability=58)
  const minFrames = Math.max(2, Math.round((tuning.minNoteMs / 1000) / Math.max(0.004, hopSec)));
  const minDurSec = tuning.minNoteMs / 1000;

  interface RawSeg {
    startFrame: number;
    endFrame: number;
    midis: number[];
    rmsSum: number;
    confSum: number;
  }

  interface PendingFrame {
    frame: number;
    midi: number;
    rms: number;
    conf: number;
  }

  const rawSegments: RawSeg[] = [];
  let curr: RawSeg | null = null;
  let pendingFrames: PendingFrame[] = [];

  for (let i = 0; i < n; i++) {
    const m = smoothed[i];
    if (m <= 0) {
      if (curr) {
        // Flush any short trailing jitter frames into curr if close, otherwise end cleanly
        rawSegments.push(curr);
        curr = null;
      }
      pendingFrames = [];
      continue;
    }

    if (!curr) {
      curr = {
        startFrame: i,
        endFrame: i + 1,
        midis: [m],
        rmsSum: vocalRms[i],
        confSum: confidence[i],
      };
      pendingFrames = [];
      continue;
    }

    const anchor = rollingMedian(curr.midis, 12);
    const diff = Math.abs(m - anchor);
    if (diff >= splitThreshold) {
      pendingFrames.push({ frame: i, midi: m, rms: vocalRms[i], conf: confidence[i] });
      // Require 3 consecutive divergent frames (~30ms) to split, keeping vibrato/scoops intact
      // while cleanly separating real 1-semitone and 2-semitone melodic steps.
      if (pendingFrames.length >= 3) {
        rawSegments.push(curr);
        const firstP = pendingFrames[0];
        let seedRms = 0;
        let seedConf = 0;
        const seedMidis: number[] = [];
        for (const pf of pendingFrames) {
          seedMidis.push(pf.midi);
          seedRms += pf.rms;
          seedConf += pf.conf;
        }
        curr = {
          startFrame: firstP.frame,
          endFrame: i + 1,
          midis: seedMidis,
          rmsSum: seedRms,
          confSum: seedConf,
        };
        pendingFrames = [];
      }
    } else {
      // Returned inside current note pitch band -> absorb any pending micro-excursion back into curr
      if (pendingFrames.length > 0) {
        for (const pf of pendingFrames) {
          curr.midis.push(pf.midi);
          curr.rmsSum += pf.rms;
          curr.confSum += pf.conf;
        }
        pendingFrames = [];
      }
      curr.endFrame = i + 1;
      curr.midis.push(m);
      curr.rmsSum += vocalRms[i];
      curr.confSum += confidence[i];
    }
  }
  if (curr) rawSegments.push(curr);

  // Stage D: Merge adjacent same-pitch segments separated by tiny bridged rests (respects dropoutBridgeMs = 0!)
  const samePitchMergeSec =
    tuning.dropoutBridgeMs <= 0 ? 0.025 : (tuning.dropoutBridgeMs / 1000) * 1.08;
  const merged: RawSeg[] = [];
  for (const seg of rawSegments) {
    if (seg.midis.length === 0) continue;
    const durSec = (seg.endFrame - seg.startFrame) * hopSec;
    if (seg.endFrame - seg.startFrame < minFrames || durSec < minDurSec) {
      // Absorb ultra-short passing blips into immediately adjacent note if close in pitch
      const prev = merged[merged.length - 1];
      if (prev && (seg.startFrame - prev.endFrame) * hopSec <= 0.08) {
        const pm = rollingMedian(prev.midis, 7);
        const sm = rollingMedian(seg.midis, 5);
        if (Math.abs(pm - sm) <= 2.2) {
          prev.endFrame = seg.endFrame;
          prev.midis.push(...seg.midis);
          prev.rmsSum += seg.rmsSum;
          prev.confSum += seg.confSum;
        }
      }
      continue;
    }

    const prev = merged[merged.length - 1];
    if (prev) {
      const gapSec = (seg.startFrame - prev.endFrame) * hopSec;
      const prevPitch = Math.round(rollingMedian(prev.midis, 8));
      const currPitch = Math.round(rollingMedian(seg.midis, 8));
      // Guard against merging distinct re-articulated syllables ("la-la-la" / "I-I-I")
      // by checking whether vocal RMS dipped sharply inside the gap or at the onset boundary.
      let hasOnsetDip = false;
      if (gapSec >= 0.03 && prev.endFrame < seg.startFrame) {
        const prevAvgRms = prev.rmsSum / Math.max(1, prev.endFrame - prev.startFrame);
        const currAvgRms = seg.rmsSum / Math.max(1, seg.endFrame - seg.startFrame);
        const refRms = Math.min(prevAvgRms, currAvgRms);
        let minGapRms = Infinity;
        for (let g = prev.endFrame; g < seg.startFrame; g++) {
          if (vocalRms[g] < minGapRms) minGapRms = vocalRms[g];
        }
        if (refRms > 0.08 && minGapRms < refRms * 0.44) {
          hasOnsetDip = true;
        }
      }
      if (!hasOnsetDip && gapSec <= samePitchMergeSec && Math.abs(prevPitch - currPitch) === 0) {
        prev.endFrame = seg.endFrame;
        prev.midis.push(...seg.midis);
        prev.rmsSum += seg.rmsSum;
        prev.confSum += seg.confSum;
        continue;
      }
    }

    merged.push({ ...seg, midis: [...seg.midis] });
  }

  // Stage E: Convert to ExtractedPitchNote with NO upper duration cap
  const notes: ExtractedPitchNote[] = [];
  let minMidi = 127;
  let maxMidi = 0;
  let longestNoteBeats = 0;
  const distinctPitches = new Set<number>();

  for (const seg of merged) {
    const startSec = seg.startFrame * hopSec;
    const durationSec = Math.max(minDurSec, (seg.endFrame - seg.startFrame) * hopSec);
    const sortedMidis = [...seg.midis].sort((a, b) => a - b);
    const medianMidi = sortedMidis[Math.floor(sortedMidis.length / 2)] ?? 60;
    let midiPitch = Math.round(medianMidi);
    if (tuning.snapScaleKey) {
      midiPitch = quantizeMidiToScale(midiPitch, tuning.snapScaleKey);
    }
    midiPitch = Math.max(36, Math.min(96, midiPitch));

    const { pitchPoints, vibrato } = measureVibratoAndContour(seg.midis, midiPitch, hopSec);
    const frameLen = Math.max(1, seg.endFrame - seg.startFrame);
    const avgRms = seg.rmsSum / frameLen;
    const avgConf = seg.confSum / frameLen;
    // Skip very weak low-confidence residual backing-track ghosts during silent gaps
    if (avgConf < 0.34 && avgRms < 0.28) continue;
    const velocity = Math.max(52, Math.min(122, Math.round(58 + Math.min(1, avgRms * 1.4) * 60)));

    const startBeat = Number((startSec * beatsPerSec).toFixed(3));
    const durationBeats = Number(Math.max(0.08, durationSec * beatsPerSec).toFixed(3));

    if (midiPitch < minMidi) minMidi = midiPitch;
    if (midiPitch > maxMidi) maxMidi = midiPitch;
    if (durationBeats > longestNoteBeats) longestNoteBeats = durationBeats;
    distinctPitches.add(midiPitch);

    notes.push({
      startBeat,
      durationBeats,
      startSec: Number(startSec.toFixed(4)),
      durationSec: Number(durationSec.toFixed(4)),
      midiPitch,
      velocity,
      pitchPoints,
      vibrato,
      confidence: Number(Math.max(0.15, Math.min(1, avgConf)).toFixed(3)),
    });
  }

  // Ensure strictly non-overlapping sequential start times while preserving full sustains
  for (let i = 1; i < notes.length; i++) {
    const prev = notes[i - 1];
    const currNote = notes[i];
    if (
      typeof prev.startSec === 'number' &&
      typeof prev.durationSec === 'number' &&
      typeof currNote.startSec === 'number' &&
      prev.startSec + prev.durationSec > currNote.startSec
    ) {
      prev.durationSec = Number(Math.max(0.05, currNote.startSec - prev.startSec).toFixed(4));
      prev.durationBeats = Number(Math.max(0.08, prev.durationSec * beatsPerSec).toFixed(3));
    }
  }

  const pitchSpan = notes.length > 0 ? maxMidi - minMidi : 0;
  const isFlatDrone =
    notes.length >= 6 && (distinctPitches.size <= 2 || pitchSpan <= 2);

  // Build compact diagnostic summary so the Preview modal can highlight risks honestly
  let voicedFrames = 0;
  let confSum = 0;
  let jumpFlagCount = 0;
  if (analysis.octaveJumpFlags) {
    for (let i = 0; i < n; i++) {
      if (midiTrace[i] > 0) {
        voicedFrames++;
        confSum += confidence[i] ?? 0;
      }
      if (analysis.octaveJumpFlags[i] === 1) jumpFlagCount++;
    }
  } else {
    for (let i = 0; i < n; i++) {
      if (midiTrace[i] > 0) {
        voicedFrames++;
        confSum += confidence[i] ?? 0;
      }
    }
  }
  const avgConfidence = voicedFrames > 0 ? Number((confSum / voicedFrames).toFixed(3)) : 0;
  const voicedRatio = n > 0 ? Number((voicedFrames / n).toFixed(3)) : 0;
  const vibratoNoteCount = notes.filter((nt) => (nt.vibrato?.depthCents ?? 0) >= 8).length;
  const bleedRisk: PitchDiagnostics['bleedRisk'] =
    avgConfidence < 0.56 || jumpFlagCount >= 8 || isFlatDrone
      ? 'high'
      : avgConfidence < 0.72 || jumpFlagCount >= 4
      ? 'moderate'
      : 'low';

  return {
    notes,
    detectedBpm: safeBpm,
    detectedTimeSignature: analysis.detectedTimeSignature,
    minMidi: notes.length > 0 ? minMidi : 60,
    maxMidi: notes.length > 0 ? maxMidi : 60,
    analyzedSec: analysis.analyzedSec,
    vocalStartSec: notes[0]?.startSec,
    vocalEndSec:
      notes.length > 0
        ? (notes[notes.length - 1].startSec ?? 0) + (notes[notes.length - 1].durationSec ?? 0)
        : undefined,
    longestNoteBeats: Number(longestNoteBeats.toFixed(3)),
    isStereoMix: analysis.isStereoMix,
    isFlatDrone,
    diagnostics: {
      avgConfidence,
      voicedRatio,
      jumpFlagCount,
      vibratoNoteCount,
      bleedRisk,
    },
    analysis,
    tuning,
  };
}

/**
 * Full ground-up pure-DSP vocal pitch analysis from stereo or mono PCM:
 * 1. Stereo Mid/Side 240 Hz crossover isolation (untouched on mono/acapella)
 * 2. Harmonic/percussive transient suppression
 * 3. Vocal bandpass + pre-attenuation formant gating
 * 4. Multi-candidate pYIN (~10ms hop)
 * 5. Global Viterbi HMM melody path decoding
 * 6. Onset- and dropout-bridge note segmentation
 */
export async function extractVocalPitchFromStereoOrMono(
  leftChannel: Float32Array,
  rightChannel: Float32Array | null,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  const report = (stage: string, pct: number) => {
    options.onStage?.(stage, pct);
    options.onProgress?.(pct);
  };
  const checkAbort = () => {
    if (options.abortSignal?.aborted) {
      throw new Error('Vocal pitch analysis canceled.');
    }
  };

  checkAbort();
  report('Isolating vocal band', 10);
  const fullLeft = downsampleMono(leftChannel, sampleRate, TARGET_ANALYSIS_SR);
  const fullRight = rightChannel
    ? downsampleMono(rightChannel, sampleRate, TARGET_ANALYSIS_SR)
    : null;
  const sr = sampleRate <= TARGET_ANALYSIS_SR + 100 ? sampleRate : TARGET_ANALYSIS_SR;

  const isPreIsolated = Boolean(options.skipPreFilter || options.preIsolatedStem);
  const isolatedSource = options.preIsolatedStem
    ? downsampleMono(options.preIsolatedStem.samples, options.preIsolatedStem.sampleRate, sr)
    : null;

  const { vocalMono, fullBandMono, isStereoMix } = isolatedSource
    ? {
        vocalMono: isolatedSource,
        fullBandMono: fullRight
          ? (() => {
              const mix = new Float32Array(fullLeft.length);
              for (let i = 0; i < fullLeft.length; i++) mix[i] = 0.5 * (fullLeft[i] + fullRight[i]);
              return mix;
            })()
          : fullLeft,
        isStereoMix: Boolean(options.preIsolatedStem?.meta.isStereoSource),
      }
    : fullRight && !options.skipPreFilter
    ? buildCenterEnhancedVocalMono(fullLeft, fullRight, sr)
    : { vocalMono: new Float32Array(fullLeft), fullBandMono: fullLeft, isStereoMix: false };

  const analyzedSec = Number((vocalMono.length / Math.max(1, sr)).toFixed(3));
  const waveformPeaks = buildWaveformPeaks(vocalMono, 1600);
  const rawWaveformPeaks = buildWaveformPeaks(fullBandMono, 1600);

  await yieldFrame();
  checkAbort();

  // Tempo detection runs on full-band mix so drums/kick lock exact BPM cleanly
  let detectedBpm = options.targetBpm && options.targetBpm >= 45 ? options.targetBpm : 120;
  let detectedTimeSignature: TimeSignature = '4/4';
  if (options.autoDetectBpm !== false && !options.targetBpm) {
    const tempo = estimateTempoAndMeterFromAudio(fullBandMono, sr);
    detectedBpm = tempo.bpm;
    detectedTimeSignature = tempo.timeSignature;
  }

  report(isPreIsolated ? 'Refining isolated vocal stem' : 'Separating harmonics from drums', 24);
  if (!isPreIsolated) {
    // Suppress sharp percussive hits before bandpass & pYIN on raw mixes
    suppressPercussiveTransientsInPlace(vocalMono, sr);
    // Keep fundamentals down to ~105 Hz intact (avoid double 185 Hz cut that forces octave-up flips)
    applyBiquadHighpassInPlace(vocalMono, sr, isStereoMix ? 105 : 78, 1);
    applyBiquadLowpassInPlace(vocalMono, sr, 3200, 2);
  } else {
    // Gentle sub-rumble filter ONLY (never double high-pass at 185 Hz, which kills G3/F3/E3/D3/C3!)
    applyBiquadHighpassInPlace(vocalMono, sr, isStereoMix ? 82 : 64, 1);
  }

  const hopSec = options.lowSpecFast ? 0.015 : 0.01; // 10ms hop (~100 Hz)
  const hopSize = Math.max(64, Math.round(sr * hopSec));
  const minHz = options.minVocalHz ?? (isStereoMix ? 105 : 82);
  const maxHz = options.maxVocalHz ?? 1120;
  const tauMin = Math.max(2, Math.floor(sr / maxHz));
  const tauMax = Math.max(tauMin + 8, Math.ceil(sr / minHz));
  const frameSize = Math.max(tauMax * 2 + 16, Math.round(sr * 0.042)); // ~42ms window
  const frameCount = Math.max(0, Math.floor((vocalMono.length - frameSize) / hopSize));

  const rmsRaw = computeRmsEnvelope(vocalMono, frameSize, hopSize);
  const sortedRms = Array.from(rmsRaw).sort((a, b) => a - b);
  const p90Rms = sortedRms[Math.floor(sortedRms.length * 0.9)] ?? 0.05;
  const p20Rms = sortedRms[Math.floor(sortedRms.length * 0.2)] ?? 0.005;
  const normRms = new Float32Array(frameCount);
  const energyMask = new Float32Array(frameCount);
  const activeDenom = Math.max(1e-5, p90Rms - p20Rms * 0.5);

  for (let f = 0; f < frameCount; f++) {
    const r = rmsRaw[f] ?? 0;
    const rel = Math.max(0, Math.min(1, (r - p20Rms * 0.25) / activeDenom));
    normRms[f] = Math.max(0, Math.min(1, r / Math.max(1e-5, p90Rms)));
    const gateFrac = isPreIsolated && isStereoMix ? 0.13 : 0.035;
    energyMask[f] = r < Math.max(0.0025, p90Rms * gateFrac) ? 0 : Math.min(1, Math.pow(rel, 0.5));
  }

  // Formant gate only on stereo commercial mixes (hard-gates pure kick/bass intros
  // while keeping quiet/breathy opening vocal phrases intact).
  let formantMask: Float32Array | null = null;
  if (isStereoMix) {
    // On already-isolated stems (Deep DSP or local Demucs/audio-separator), compare
    // formant vs low-end within the isolated stem itself so loud raw kick/bass cannot
    // mute a cleanly separated vocal stem.
    const ratioRef = isPreIsolated ? vocalMono : fullBandMono;
    const ratios = computeVocalFormantRatios(ratioRef, vocalMono, sr, frameSize, hopSize);
    formantMask = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f++) {
      const ratio = ratios[f] ?? 0;
      formantMask[f] =
        ratio < 0.22 ? 0.0 : ratio < 0.36 ? 0.42 + ((ratio - 0.22) / 0.14) * 0.58 : 1.0;
    }
  }

  report('Tracking pitch candidates', 38);
  const diffBuf = new Float32Array(tauMax + 2);
  const cmndBuf = new Float32Array(tauMax + 2);
  const frameCandidates: PyinCandidate[][] = new Array(frameCount);

  const yieldEvery = options.lowSpecFast ? 120 : 160;
  for (let f = 0; f < frameCount; f++) {
    if (f > 0 && f % yieldEvery === 0) {
      checkAbort();
      report('Tracking pitch candidates', 38 + Math.round((f / Math.max(1, frameCount)) * 38));
      await yieldFrame();
    }
    const startOffset = f * hopSize;
    if (energyMask[f] < 0.04) {
      frameCandidates[f] = [];
      continue;
    }
    frameCandidates[f] = extractPyinFrameCandidates(
      vocalMono,
      startOffset,
      frameSize,
      sr,
      tauMin,
      tauMax,
      diffBuf,
      cmndBuf,
      minHz,
      maxHz
    );
  }

  report('Decoding optimal melody path', 82);
  await yieldFrame();
  const decoded = decodeViterbiMelody(frameCandidates, energyMask, formantMask);

  // Flag sudden octave-band leaps (10..14 st) and very low-clarity voiced frames for preview diagnostics
  const octaveJumpFlags = new Uint8Array(frameCount);
  let lastVoicedMidi = 0;
  let lastVoicedIdx = -999;
  for (let f = 0; f < frameCount; f++) {
    const m = decoded.midiTrace[f];
    if (m <= 0) continue;
    if (lastVoicedMidi > 0 && f - lastVoicedIdx <= 12) {
      const jump = Math.abs(m - lastVoicedMidi);
      if (jump >= 9.5 && jump <= 14.5) {
        octaveJumpFlags[f] = 1;
      }
    }
    if (octaveJumpFlags[f] === 0 && decoded.confidence[f] < 0.48) {
      octaveJumpFlags[f] = 2;
    }
    lastVoicedMidi = m;
    lastVoicedIdx = f;
  }

  const analysis: CachedPitchAnalysis = {
    analyzedSec,
    hopSec: hopSize / sr,
    frameCount,
    waveformPeaks,
    rawWaveformPeaks,
    midiTrace: decoded.midiTrace,
    voicedProb: decoded.voicedProb,
    vocalRms: normRms,
    confidence: decoded.confidence,
    octaveJumpFlags,
    detectedBpm,
    detectedTimeSignature,
    isStereoMix,
    sourceSampleRate: sampleRate,
  };

  report('Building sustained notes', 94);
  const mergedTuning: Partial<PitchSegmentationTuning> = {
    ...DEFAULT_PITCH_TUNING,
    ...options.tuning,
    minNoteMs:
      options.tuning?.minNoteMs ??
      (options.minNoteDurationSec ? Math.round(options.minNoteDurationSec * 1000) : DEFAULT_PITCH_TUNING.minNoteMs),
    snapScaleKey: options.tuning?.snapScaleKey ?? options.snapScaleKey ?? null,
  };

  const result = segmentAnalysisToNotes(analysis, detectedBpm, mergedTuning);
  report('Ready for preview', 100);
  if (options.preIsolatedStem) {
    result.isolationMeta = options.preIsolatedStem.meta;
    result.isolatedVocalPcm = options.preIsolatedStem.samples;
    result.isolatedVocalSampleRate = options.preIsolatedStem.sampleRate;
  }
  return result;
}

export async function extractVocalPitchFromPcm(
  samples: Float32Array,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  return extractVocalPitchFromStereoOrMono(samples, null, sampleRate, options);
}

function buildMonoAudioBuffer(
  ctx: AudioContext,
  samples: Float32Array,
  sampleRate: number
): AudioBuffer {
  const buf = ctx.createBuffer(1, Math.max(1, samples.length), sampleRate);
  buf.getChannelData(0).set(samples);
  return buf;
}

export async function decodeAndTrackAudioBufferSource(
  audioArrayBuffer: ArrayBuffer,
  options: PitchTrackingOptions = {}
): Promise<
  PitchTrackingResult & {
    audioBuffer?: AudioBuffer;
    isolatedVocalBuffer?: AudioBuffer | null;
    removedBackingBuffer?: AudioBuffer | null;
  }
> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio decoding is not supported in this browser.');
  }

  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(audioArrayBuffer.slice(0));
    const left = decoded.getChannelData(0);
    const right = decoded.numberOfChannels >= 2 ? decoded.getChannelData(1) : null;

    let activePreIsolated = options.preIsolatedStem;
    let isolatedVocalBuffer: AudioBuffer | null = null;
    let removedBackingBuffer: AudioBuffer | null = null;
    let removedBackingPcm: Float32Array | undefined;
    const requestedEngine: VocalIsolationEngine = options.isolationEngine ?? 'max-dsp';
    const strength = options.isolationStrength ?? (requestedEngine === 'max-dsp' ? 76 : 68);

    // If caller supplied a pre-separated local stem (e.g. Demucs WAV), build its preview buffer directly
    if (activePreIsolated) {
      isolatedVocalBuffer = buildMonoAudioBuffer(
        ctx,
        activePreIsolated.samples,
        activePreIsolated.sampleRate
      );
    } else if (requestedEngine === 'deep-dsp' || requestedEngine === 'max-dsp') {
      const iso = await runVocalIsolationInWorker(left, right, decoded.sampleRate, {
        engine: requestedEngine,
        strength,
        signal: options.abortSignal,
        onStage: (stage, pct) => {
          const scaled = Math.max(4, Math.min(64, Math.round(pct * 0.64)));
          options.onStage?.(stage, scaled);
          options.onProgress?.(scaled);
        },
      });
      activePreIsolated = {
        samples: iso.isolatedVocal,
        sampleRate: iso.sampleRate,
        meta: iso.meta,
      };
      isolatedVocalBuffer = buildMonoAudioBuffer(ctx, iso.isolatedVocal, iso.sampleRate);
      if (iso.removedBacking) {
        removedBackingPcm = iso.removedBacking;
        removedBackingBuffer = buildMonoAudioBuffer(ctx, iso.removedBacking, iso.sampleRate);
      }
    }

    const scaleOffset = activePreIsolated && !options.preIsolatedStem ? 64 : 0;
    const scaleFactor = activePreIsolated && !options.preIsolatedStem ? 0.36 : 1.0;
    const res = await extractVocalPitchFromStereoOrMono(
      left,
      right,
      decoded.sampleRate,
      {
        ...options,
        preIsolatedStem: activePreIsolated,
        skipPreFilter: Boolean(activePreIsolated || options.skipPreFilter),
        onStage: (stage, pct) => {
          const mapped = Math.round(scaleOffset + pct * scaleFactor);
          options.onStage?.(stage, mapped);
          options.onProgress?.(mapped);
        },
        onProgress: (pct) => {
          options.onProgress?.(Math.round(scaleOffset + pct * scaleFactor));
        },
      }
    );

    return {
      ...res,
      removedBackingPcm,
      audioBuffer: decoded,
      isolatedVocalBuffer,
      removedBackingBuffer,
    };
  } finally {
    ctx.close().catch(() => {
      // Ignore close failure
    });
  }
}

export async function decodeWavStemToPcm(
  wavArrayBuffer: ArrayBuffer
): Promise<{ samples: Float32Array; sampleRate: number }> {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio decoding is not supported in this browser.');
  }
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(wavArrayBuffer.slice(0));
    const len = decoded.length;
    const mono = new Float32Array(len);
    if (decoded.numberOfChannels >= 2) {
      const ch0 = decoded.getChannelData(0);
      const ch1 = decoded.getChannelData(1);
      for (let i = 0; i < len; i++) {
        mono[i] = 0.5 * (ch0[i] + ch1[i]);
      }
    } else {
      mono.set(decoded.getChannelData(0));
    }
    return { samples: mono, sampleRate: decoded.sampleRate };
  } finally {
    ctx.close().catch(() => {
      // Ignore close failure
    });
  }
}
