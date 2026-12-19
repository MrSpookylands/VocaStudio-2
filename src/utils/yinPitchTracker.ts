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

interface PassConfig {
  cmndThreshold: number;
  fallbackMax: number;
  minClarity: number;
  minNoteDurationSec: number;
  rmsPercentileFactor: number;
  rmsAbsFloor: number;
  minFrames: number;
}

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
 * Enhances center-panned lead vocals on stereo commercial mixes by computing Mid/Side
 * energy balance in short frames and softly ducking regions dominated by wide stereo
 * instruments (guitars, synth pads, reverb, hats). Leaves mono / acapella audio untouched.
 */
function buildCenterEnhancedVocalMono(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): Float32Array {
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

  // Skip side attenuation on mono or near-mono tracks (e.g., acapellas / single stems)
  if (sideRms < midRms * 0.08 || midRms < 1e-6) {
    return mid;
  }

  // Smooth per-frame Mid-to-Side dominance mask (25ms window, ~50% overlap)
  const blockSize = Math.max(64, Math.floor(sampleRate * 0.025));
  const out = new Float32Array(len);
  let prevGain = 1;

  for (let start = 0; start < len; start += blockSize) {
    const end = Math.min(len, start + blockSize);
    let mE = 0;
    let sE = 0;
    for (let i = start; i < end; i++) {
      mE += mid[i] * mid[i];
      sE += side[i] * side[i];
    }
    const mR = Math.sqrt(mE / Math.max(1, end - start));
    const sR = Math.sqrt(sE / Math.max(1, end - start));
    // Soft Wiener-like center gain: 1.0 when centered, ducks stereo-heavy backing breaks
    const ratio = mR / Math.max(1e-6, mR + sR * 1.15);
    const targetGain = Math.max(0.18, Math.min(1.0, ratio * 1.65));

    for (let i = start; i < end; i++) {
      const alpha = (i - start) / Math.max(1, end - start);
      const gain = prevGain + (targetGain - prevGain) * alpha;
      out[i] = mid[i] * gain;
    }
    prevGain = targetGain;
  }

  return out;
}

/**
 * Gentle vocal-bandpass (85 Hz–2400 Hz) that removes sub-bass kick rumble and cymbal hiss
 * while preserving male fundamentals (85–150 Hz) and vocal formants (F1/F2, 500–2400 Hz)
 * needed for reliable YIN periodicity across commercial pop/rock/rap mixes.
 */
function applyVocalBandpassInPlace(samples: Float32Array, sr: number): void {
  const dt = 1 / sr;
  const hpFreq = 90;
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

  const lpFreq = 2400;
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

/**
 * Dual-band onset envelope at ~100 Hz (10ms hop) separating low-band kick/bass transients
 * and mid/high snare/percussion/vocal attacks for accurate tempo detection.
 */
function computeDualBandOnsetFlux(
  mono: Float32Array,
  sr: number
): { flux: Float32Array; frameRateHz: number } {
  const hopSize = Math.max(32, Math.round(sr * 0.01)); // ~10ms hop (~100 Hz)
  const frameSize = Math.max(hopSize * 2, Math.round(sr * 0.025));
  const frameRateHz = sr / hopSize;
  const frameCount = Math.max(0, Math.floor((mono.length - frameSize) / hopSize));
  if (frameCount < 32) {
    return { flux: new Float32Array(0), frameRateHz };
  }

  // Split mono into low-pass (~250 Hz) and high-pass remainder (kick vs snare/hat/vocal)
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

  // Local adaptive mean subtraction sharpens periodic drum/note attacks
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

  // Analyze up to 75 seconds from the most energetic section for speed & beat clarity
  const maxFrames = Math.min(flux.length, Math.round(frameRateHz * 75));
  const slice = flux.length > maxFrames
    ? flux.subarray(Math.floor((flux.length - maxFrames) * 0.35), Math.floor((flux.length - maxFrames) * 0.35) + maxFrames)
    : flux;

  const minLag = Math.max(12, Math.floor((60 / 200) * frameRateHz));
  const maxLag = Math.min(slice.length - 16, Math.ceil((60 / 55) * frameRateHz));

  const corrTable = new Float32Array(maxLag + 4);
  for (let lag = Math.max(4, minLag - 2); lag <= Math.min(slice.length - 4, maxLag + 2); lag++) {
    corrTable[lag] = normalizedAutocorrAtLag(slice, lag);
  }

  const combScore = new Float32Array(maxLag + 2);
  let bestLag = Math.round((60 / 120) * frameRateHz);
  let bestWeighted = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    const candBpm = (60 * frameRateHz) / lag;
    const c1 = corrTable[lag];
    const c2 = lag * 2 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 2) : 0;
    const c3 = lag * 3 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 3) : 0;
    const c4 = lag * 4 < slice.length - 4 ? normalizedAutocorrAtLag(slice, lag * 4) : 0;
    const rawComb = c1 * 0.48 + c2 * 0.28 + c3 * 0.12 + c4 * 0.12;
    combScore[lag] = rawComb;

    // Gentle octave prior centered around 120 BPM to avoid half-time/double-time errors
    const logDist = Math.log2(candBpm / 120);
    const prior = Math.exp(-(logDist * logDist) / 0.85);
    const weighted = rawComb * prior;

    if (weighted > bestWeighted) {
      bestWeighted = weighted;
      bestLag = lag;
    }
  }

  // Refine best lag with parabolic interpolation on raw autocorrelation around bestLag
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

  // Check if double-time or half-time harmonic is noticeably stronger & closer to musical sweet spot
  const halfLag = refinedLag * 0.5;
  const doubleLag = refinedLag * 2;
  if (exactBpm < 86 && halfLag >= minLag) {
    const cHalf = normalizedAutocorrAtLag(slice, halfLag);
    const cCurr = corrTable[bestLag];
    if (cHalf >= cCurr * 0.86) {
      exactBpm *= 2;
      refinedLag = halfLag;
    }
  } else if (exactBpm > 168 && doubleLag <= maxLag) {
    const cDouble = normalizedAutocorrAtLag(slice, doubleLag);
    const cCurr = corrTable[bestLag];
    if (cDouble >= cCurr * 0.96) {
      exactBpm *= 0.5;
      refinedLag = doubleLag;
    }
  }

  // Snap nearly-integer studio BPMs (e.g. 127.93 -> 128) while keeping true decimals (e.g. 113.3)
  let bpm = Math.round(exactBpm * 10) / 10;
  if (Math.abs(bpm - Math.round(bpm)) <= 0.25) {
    bpm = Math.round(bpm);
  }
  bpm = Math.max(55, Math.min(200, bpm));

  // Estimate meter conservatively from bar-level onset periodicity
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

/**
 * Classic unwindowed YIN frame estimator (de Cheveigné & Kawahara, 2002)
 * using integration window W = frame.length - tauMax for unbiased low-frequency tracking,
 * plus sub-harmonic octave verification to prefer vocal fundamentals over bass bleed.
 */
function computeYinRawCandidate(
  samples: Float32Array,
  startOffset: number,
  windowW: number,
  sr: number,
  tauMin: number,
  tauMax: number,
  diffBuf: Float32Array,
  cmndBuf: Float32Array
): { rms: number; bestTau: number; minCmnd: number; betterTau: number; cmndHalfCheck: number } {
  let energy = 0;
  for (let i = 0; i < windowW; i++) {
    const s = samples[startOffset + i];
    energy += s * s;
  }
  const rms = Math.sqrt(energy / windowW);

  diffBuf[0] = 0;
  cmndBuf[0] = 1;
  let runningSum = 0;

  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let j = 0; j < windowW; j++) {
      const d = samples[startOffset + j] - samples[startOffset + j + tau];
      sum += d * d;
    }
    diffBuf[tau] = sum;
    runningSum += sum;
    cmndBuf[tau] = runningSum > 0 ? (sum * tau) / runningSum : 1;
  }

  // Locate global minimum inside [tauMin, tauMax] for fallback & quality reference
  let minVal = 1;
  let minTau = tauMin;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmndBuf[tau] < minVal) {
      minVal = cmndBuf[tau];
      minTau = tau;
    }
  }

  return {
    rms,
    bestTau: minTau,
    minCmnd: minVal,
    betterTau: minTau,
    cmndHalfCheck: cmndBuf[Math.max(tauMin, Math.round(minTau / 2))] ?? 1,
  };
}

function refineYinCandidateFromBuffers(
  cmndBuf: Float32Array,
  sr: number,
  tauMin: number,
  tauMax: number,
  cmndThreshold: number,
  fallbackMax: number
): { hz: number; clarity: number } {
  let bestTau = -1;

  for (let tau = tauMin; tau < tauMax; tau++) {
    if (cmndBuf[tau] < cmndThreshold) {
      while (tau + 1 <= tauMax && cmndBuf[tau + 1] < cmndBuf[tau]) {
        tau++;
      }
      bestTau = tau;
      break;
    }
  }

  if (bestTau === -1) {
    let minVal = 1;
    let minTau = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmndBuf[tau] < minVal) {
        minVal = cmndBuf[tau];
        minTau = tau;
      }
    }
    if (minVal <= fallbackMax && minTau > 0) {
      bestTau = minTau;
    } else {
      return { hz: 0, clarity: Math.max(0, 1 - minVal) };
    }
  }

  // Sub-harmonic check: if half-lag (1 octave up) also shows a strong local dip,
  // avoid locking onto a sub-harmonic/bass octave error.
  if (bestTau >= tauMin * 2) {
    const halfCenter = Math.round(bestTau / 2);
    let bestHalfTau = halfCenter;
    let bestHalfVal = 1;
    for (
      let k = Math.max(tauMin, halfCenter - 2);
      k <= Math.min(tauMax, halfCenter + 2);
      k++
    ) {
      if (cmndBuf[k] < bestHalfVal) {
        bestHalfVal = cmndBuf[k];
        bestHalfTau = k;
      }
    }
    if (bestHalfVal <= Math.max(cmndThreshold + 0.08, cmndBuf[bestTau] * 1.32 + 0.08)) {
      bestTau = bestHalfTau;
    }
  }

  let betterTau = bestTau;
  if (bestTau > tauMin && bestTau < tauMax) {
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
  return { hz, clarity };
}

function smoothOctaveJumps(midiFrames: Float32Array): void {
  const n = midiFrames.length;
  const copy = new Float32Array(midiFrames);
  const win: number[] = [];

  for (let i = 0; i < n; i++) {
    if (copy[i] <= 0) continue;
    win.length = 0;
    for (let k = Math.max(0, i - 4); k <= Math.min(n - 1, i + 4); k++) {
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
      } else if (Math.abs(copy[i] - med) > 5.0) {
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
        smoothed[i] =
          midiFrames[i - 1] * 0.25 + midiFrames[i] * 0.5 + midiFrames[i + 1] * 0.25;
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

function rollingMedian(values: number[], tailLen = 6): number {
  const slice = values.length > tailLen ? values.slice(values.length - tailLen) : [...values];
  slice.sort((a, b) => a - b);
  return slice[Math.floor(slice.length / 2)];
}

function segmentMidiFramesToNotes(
  midiFrames: Float32Array,
  rmsFrames: Float32Array,
  clarityFrames: Float32Array,
  hopSec: number,
  detectedBpm: number,
  pass: PassConfig,
  snapScaleKey: string | null
): { notes: ExtractedPitchNote[]; minMidi: number; maxMidi: number } {
  const frameCount = midiFrames.length;
  const workMidi = new Float32Array(midiFrames);
  smoothOctaveJumps(workMidi);

  // Fill 1–3 frame unvoiced consonant dips if neighboring voiced frames agree closely
  for (let i = 1; i < frameCount - 3; i++) {
    if (workMidi[i] !== 0 || workMidi[i - 1] <= 0) continue;
    for (let gap = 1; gap <= 3; gap++) {
      if (i + gap < frameCount && workMidi[i + gap] > 0) {
        if (Math.abs(workMidi[i - 1] - workMidi[i + gap]) < 0.9) {
          for (let g = 0; g < gap; g++) {
            const frac = (g + 1) / (gap + 1);
            workMidi[i + g] =
              workMidi[i - 1] * (1 - frac) + workMidi[i + gap] * frac;
          }
        }
        break;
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
    const m = workMidi[i];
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
      // Compare against rolling median so natural vibrato and gentle scoops don't shatter notes
      const refPitch = rollingMedian(active.pitches, 7);
      const semitoneDiff = Math.abs(m - refPitch);
      if (semitoneDiff <= 0.85) {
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
    if (
      durSec < pass.minNoteDurationSec ||
      seg.pitches.length < pass.minFrames ||
      avgClarity < pass.minClarity
    ) {
      continue;
    }

    const sortedPitches = [...seg.pitches].sort((a, b) => a - b);
    const medianMidiFloat = sortedPitches[Math.floor(sortedPitches.length / 2)];
    const quantizedMidi = snapScaleKey
      ? quantizeMidiToScale(medianMidiFloat, snapScaleKey)
      : Math.round(medianMidiFloat);
    const clampedMidi = Math.max(40, Math.min(86, quantizedMidi));

    const quantizedStart = Number(
      (Math.round(seg.startFrame * hopSec * beatsPerSec * 16) / 16).toFixed(3)
    );
    const rawDurBeats = durSec * beatsPerSec;
    const durationBeats = Number(
      Math.max(0.125, Math.round(rawDurBeats * 16) / 16).toFixed(3)
    );

    let startBeat = quantizedStart;
    const prev = notes[notes.length - 1];
    if (prev) {
      const gapBeats = startBeat - (prev.startBeat + prev.durationBeats);
      // Merge identical-MIDI fragments separated by tiny dips (vibrato/consonant glitches)
      if (
        prev.midiPitch === clampedMidi &&
        gapBeats >= -0.05 &&
        gapBeats <= 0.14 &&
        prev.durationBeats + durationBeats <= 4.5
      ) {
        prev.durationBeats = Number(
          Math.max(prev.durationBeats, startBeat + durationBeats - prev.startBeat).toFixed(3)
        );
        prev.confidence = Number(
          Math.max(prev.confidence, avgClarity).toFixed(2)
        );
        continue;
      }

      if (startBeat <= prev.startBeat + 0.06) {
        if (avgClarity > prev.confidence && seg.pitches.length >= pass.minFrames + 2) {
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
          Math.max(0.125, startBeat - prev.startBeat).toFixed(3)
        );
      }
    }

    minMidi = Math.min(minMidi, clampedMidi);
    maxMidi = Math.max(maxMidi, clampedMidi);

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

    let vibrato: VibratoConfig = { depthCents: 0, rateHz: 5.4, onsetRatio: 0.65 };
    if (durSec >= 0.5 && smoothPitches.length >= 16 && avgClarity >= 0.62) {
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
      if (maxAbs >= 14 && maxAbs <= 65 && estRateHz >= 3.8 && estRateHz <= 7.2) {
        vibrato = {
          depthCents: Math.min(42, Math.round(maxAbs * 0.62)),
          rateHz: Number(estRateHz.toFixed(1)),
          onsetRatio: 0.5,
        };
      }
    }

    const avgRms = seg.rmsSum / seg.pitches.length;
    const velocity = Math.max(66, Math.min(112, Math.round(68 + avgRms * 160)));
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

  return { notes, minMidi, maxMidi };
}

export async function extractVocalPitchFromStereoOrMono(
  fullBandMono: Float32Array,
  vocalTargetMono: Float32Array,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  const {
    targetBpm,
    autoDetectBpm = true,
    minVocalHz = 95, // G2 — captures male baritone/tenor while rejecting kick/sub-bass bleed
    maxVocalHz = 1100, // C#6 — captures soprano belts & falsetto
    minNoteDurationSec,
    snapScaleKey = null,
    lowSpecFast = false,
    onProgress,
  } = options;

  const targetSr = lowSpecFast ? 9600 : TARGET_ANALYSIS_SR;
  const monoForBpm = downsampleMono(fullBandMono, sampleRate, targetSr);
  const vocalMono = downsampleMono(vocalTargetMono, sampleRate, targetSr);
  const effectiveSr = sampleRate <= targetSr + 100 ? sampleRate : targetSr;

  // Estimate exact BPM & meter from the FULL-BAND envelope (before vocal bandpass removes drums)
  const tempoAndMeter = estimateTempoAndMeterFromAudio(monoForBpm, effectiveSr);
  const detectedBpm = autoDetectBpm
    ? tempoAndMeter.bpm
    : targetBpm || tempoAndMeter.bpm;
  const detectedTimeSignature: TimeSignature = tempoAndMeter.timeSignature;

  // Vocal-focused bandpass copy (85 Hz–2400 Hz preserves male fundamentals & vocal formants)
  const filtered = new Float32Array(vocalMono);
  applyVocalBandpassInPlace(filtered, effectiveSr);

  const tauMin = Math.max(4, Math.floor(effectiveSr / maxVocalHz));
  const tauMax = Math.ceil(effectiveSr / minVocalHz);
  const windowW = lowSpecFast ? 320 : 440; // ~40 ms integration window
  const frameSpan = windowW + tauMax + 2;
  const hopSize = lowSpecFast ? 200 : 176; // ~16 ms hop
  const hopSec = hopSize / effectiveSr;
  const frameCount = Math.max(0, Math.floor((filtered.length - frameSpan) / hopSize));
  const analyzedSec = Number((filtered.length / effectiveSr).toFixed(2));

  if (frameCount <= 0) {
    onProgress?.(100);
    return {
      notes: [],
      detectedBpm,
      detectedTimeSignature,
      minMidi: 60,
      maxMidi: 72,
      analyzedSec,
    };
  }

  const filteredRms = computeRmsEnvelope(filtered, windowW, hopSize);
  const sortedRms = Array.from(filteredRms).sort((a, b) => a - b);
  const p95Rms =
    sortedRms.length > 0 ? sortedRms[Math.floor(sortedRms.length * 0.95)] : 0.05;

  // Precompute YIN CMND curves once per frame for up to 3 adaptive passes without redoing O(N*tau) work
  const passes: PassConfig[] = [
    {
      cmndThreshold: 0.2,
      fallbackMax: 0.34,
      minClarity: 0.56,
      minNoteDurationSec: minNoteDurationSec ?? 0.1,
      rmsPercentileFactor: 0.1,
      rmsAbsFloor: 0.002,
      minFrames: 4,
    },
    {
      cmndThreshold: 0.3,
      fallbackMax: 0.46,
      minClarity: 0.44,
      minNoteDurationSec: Math.min(minNoteDurationSec ?? 0.085, 0.085),
      rmsPercentileFactor: 0.06,
      rmsAbsFloor: 0.001,
      minFrames: 3,
    },
    {
      cmndThreshold: 0.38,
      fallbackMax: 0.54,
      minClarity: 0.35,
      minNoteDurationSec: 0.075,
      rmsPercentileFactor: 0.035,
      rmsAbsFloor: 0.0005,
      minFrames: 3,
    },
  ];

  // Store compact per-frame pass estimates in a single YIN sweep
  const passMidi = passes.map(() => new Float32Array(frameCount));
  const passClarity = passes.map(() => new Float32Array(frameCount));
  const rmsFrames = new Float32Array(frameCount);

  const diffBuf = new Float32Array(tauMax + 4);
  const cmndBuf = new Float32Array(tauMax + 4);
  const chunkYieldInterval = lowSpecFast ? 100 : 160;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    const raw = computeYinRawCandidate(
      filtered,
      start,
      windowW,
      effectiveSr,
      tauMin,
      tauMax,
      diffBuf,
      cmndBuf
    );
    rmsFrames[f] = raw.rms;

    for (let p = 0; p < passes.length; p++) {
      const cfg = passes[p];
      const floor = Math.max(cfg.rmsAbsFloor, Math.min(0.08, p95Rms * cfg.rmsPercentileFactor));
      if (raw.rms < floor) continue;
      const est = refineYinCandidateFromBuffers(
        cmndBuf,
        effectiveSr,
        tauMin,
        tauMax,
        cfg.cmndThreshold,
        cfg.fallbackMax
      );
      passClarity[p][f] = est.clarity;
      if (
        est.hz >= minVocalHz &&
        est.hz <= maxVocalHz &&
        est.clarity >= cfg.minClarity
      ) {
        passMidi[p][f] = 69 + 12 * Math.log2(est.hz / 440);
      }
    }

    if (f > 0 && f % chunkYieldInterval === 0) {
      onProgress?.(Math.min(88, Math.round((f / frameCount) * 88)));
      await yieldFrame();
    }
  }

  let bestResult: { notes: ExtractedPitchNote[]; minMidi: number; maxMidi: number } = {
    notes: [],
    minMidi: 60,
    maxMidi: 72,
  };
  const desiredMinNotes = Math.max(6, Math.round(analyzedSec * 0.45));

  for (let p = 0; p < passes.length; p++) {
    const candidate = segmentMidiFramesToNotes(
      passMidi[p],
      rmsFrames,
      passClarity[p],
      hopSec,
      detectedBpm,
      passes[p],
      snapScaleKey
    );
    if (candidate.notes.length > bestResult.notes.length) {
      bestResult = candidate;
    }
    if (candidate.notes.length >= desiredMinNotes) {
      break;
    }
  }

  onProgress?.(100);

  return {
    notes: bestResult.notes,
    detectedBpm,
    detectedTimeSignature,
    minMidi: bestResult.notes.length > 0 ? bestResult.minMidi : 60,
    maxMidi: bestResult.notes.length > 0 ? bestResult.maxMidi : 72,
    analyzedSec,
  };
}

export async function extractVocalPitchFromPcm(
  rawSamples: Float32Array,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  return extractVocalPitchFromStereoOrMono(
    rawSamples,
    rawSamples,
    sampleRate,
    options
  );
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

    if (channels >= 2) {
      const left = decoded.getChannelData(0);
      const right = decoded.getChannelData(1);
      const mono = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        mono[i] = (left[i] + right[i]) * 0.5;
      }
      const vocalTarget = buildCenterEnhancedVocalMono(left, right, decoded.sampleRate);
      return await extractVocalPitchFromStereoOrMono(
        mono,
        vocalTarget,
        decoded.sampleRate,
        options
      );
    }

    const mono = decoded.getChannelData(0);
    return await extractVocalPitchFromStereoOrMono(
      mono,
      mono,
      decoded.sampleRate,
      options
    );
  } finally {
    void ctx.close().catch(() => {});
  }
}
