import type { PitchPoint, VibratoConfig } from '../types/studio';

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
 * Lightweight 2nd-order vocal bandpass (85Hz–1050Hz) to isolate fundamental
 * vocal frequencies away from sub-bass kick energy and hi-hat hiss.
 */
function applyVocalBandpassInPlace(samples: Float32Array, sr: number): void {
  // High-pass ~85 Hz
  const hpFreq = 85;
  const hpRc = 1 / (2 * Math.PI * hpFreq);
  const dt = 1 / sr;
  const hpAlpha = hpRc / (hpRc + dt);

  let prevX = 0;
  let prevY = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i];
    const y = hpAlpha * (prevY + x - prevX);
    prevX = x;
    prevY = y;
    samples[i] = y;
  }

  // Low-pass ~1050 Hz
  const lpFreq = 1050;
  const lpRc = 1 / (2 * Math.PI * lpFreq);
  const lpAlpha = dt / (lpRc + dt);
  let lpPrev = 0;
  for (let i = 0; i < samples.length; i++) {
    lpPrev = lpPrev + lpAlpha * (samples[i] - lpPrev);
    samples[i] = lpPrev;
  }
}

function estimateYinFramePitch(
  frame: Float32Array,
  sr: number,
  tauMin: number,
  tauMax: number,
  diffBuf: Float32Array,
  cmndBuf: Float32Array,
  threshold = 0.16
): { hz: number; clarity: number; rms: number } {
  const halfLen = Math.min(tauMax + 2, Math.floor(frame.length / 2));
  let energy = 0;
  for (let i = 0; i < frame.length; i++) {
    energy += frame[i] * frame[i];
  }
  const rms = Math.sqrt(energy / frame.length);
  if (rms < 0.012) {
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
    if (minVal <= 0.34 && minTau > 0) {
      bestTau = minTau;
    } else {
      return { hz: 0, clarity: Math.max(0, 1 - minVal), rms };
    }
  }

  // Parabolic interpolation around bestTau for sub-sample pitch accuracy
  let betterTau = bestTau;
  if (bestTau > 1 && bestTau + 1 < halfLen) {
    const s0 = cmndBuf[bestTau - 1];
    const s1 = cmndBuf[bestTau];
    const s2 = cmndBuf[bestTau + 1];
    const denom = 2 * (2 * s1 - s2 - s0);
    if (Math.abs(denom) > 1e-6) {
      betterTau = bestTau + (s2 - s0) / denom;
    }
  }

  const hz = betterTau > 0 ? sr / betterTau : 0;
  const clarity = Math.max(0, Math.min(1, 1 - cmndBuf[bestTau]));
  return { hz, clarity, rms };
}

function estimateTempoFromEnvelope(
  rmsSeries: Float32Array,
  frameRateHz: number
): number {
  if (rmsSeries.length < 32) return 120;

  // Energy flux
  const flux = new Float32Array(rmsSeries.length);
  for (let i = 1; i < rmsSeries.length; i++) {
    flux[i] = Math.max(0, rmsSeries[i] - rmsSeries[i - 1]);
  }

  const minLag = Math.max(4, Math.floor((60 / 168) * frameRateHz));
  const maxLag = Math.min(flux.length - 2, Math.ceil((60 / 68) * frameRateHz));
  let bestLag = Math.round((60 / 120) * frameRateHz);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let score = 0;
    const len = flux.length - lag;
    for (let i = 0; i < len; i++) {
      score += flux[i] * flux[i + lag];
    }
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const bpm = Math.round((60 * frameRateHz) / Math.max(1, bestLag));
  return Math.max(65, Math.min(176, bpm));
}

function smoothOctaveJumps(midiFrames: Float32Array): void {
  const n = midiFrames.length;
  // Pass 1: 5-frame median smoothing on voiced frames to strip impulse glitches
  const copy = new Float32Array(midiFrames);
  const win: number[] = [];
  for (let i = 0; i < n; i++) {
    if (copy[i] <= 0) continue;
    win.length = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) {
      if (copy[k] > 0) win.push(copy[k]);
    }
    if (win.length >= 3) {
      win.sort((a, b) => a - b);
      const med = win[Math.floor(win.length / 2)];
      // Correct +/- 12 semitone octave flips toward local median
      if (Math.abs(copy[i] - med - 12) < 2.2) {
        midiFrames[i] = copy[i] - 12;
      } else if (Math.abs(copy[i] - med + 12) < 2.2) {
        midiFrames[i] = copy[i] + 12;
      } else if (Math.abs(copy[i] - med) > 4.5) {
        midiFrames[i] = med;
      }
    }
  }
}

export async function extractVocalPitchFromPcm(
  rawSamples: Float32Array,
  sampleRate: number,
  options: PitchTrackingOptions = {}
): Promise<PitchTrackingResult> {
  const {
    targetBpm,
    autoDetectBpm = true,
    minVocalHz = 82, // E2
    maxVocalHz = 920, // Bb5
    minNoteDurationSec = 0.11,
    snapScaleKey = null,
    lowSpecFast = false,
    onProgress,
  } = options;

  const targetSr = lowSpecFast ? 8000 : TARGET_ANALYSIS_SR;
  const mono = downsampleMono(rawSamples, sampleRate, targetSr);
  const effectiveSr = sampleRate <= targetSr + 100 ? sampleRate : targetSr;

  // Work on a copy so we never mutate caller's buffer
  const filtered = new Float32Array(mono);
  applyVocalBandpassInPlace(filtered, effectiveSr);

  const frameSize = lowSpecFast ? 384 : 512;
  const hopSize = lowSpecFast ? 256 : 220;
  const tauMin = Math.max(4, Math.floor(effectiveSr / maxVocalHz));
  const tauMax = Math.min(Math.floor(frameSize / 2) - 2, Math.ceil(effectiveSr / minVocalHz));

  const frameCount = Math.max(0, Math.floor((filtered.length - frameSize) / hopSize));
  const midiFrames = new Float32Array(frameCount);
  const rmsFrames = new Float32Array(frameCount);
  const clarityFrames = new Float32Array(frameCount);

  const frameSlice = new Float32Array(frameSize);
  const diffBuf = new Float32Array(Math.floor(frameSize / 2) + 4);
  const cmndBuf = new Float32Array(Math.floor(frameSize / 2) + 4);

  const chunkYieldInterval = lowSpecFast ? 90 : 140;

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    frameSlice.set(filtered.subarray(start, start + frameSize));
    const est = estimateYinFramePitch(
      frameSlice,
      effectiveSr,
      tauMin,
      tauMax,
      diffBuf,
      cmndBuf
    );
    rmsFrames[f] = est.rms;
    clarityFrames[f] = est.clarity;
    midiFrames[f] =
      est.hz >= minVocalHz && est.hz <= maxVocalHz
        ? 69 + 12 * Math.log2(est.hz / 440)
        : 0;

    if (f > 0 && f % chunkYieldInterval === 0) {
      onProgress?.(Math.min(85, Math.round((f / frameCount) * 85)));
      await yieldFrame();
    }
  }

  smoothOctaveJumps(midiFrames);

  const frameRateHz = effectiveSr / hopSize;
  const hopSec = hopSize / effectiveSr;
  const detectedBpm = autoDetectBpm
    ? estimateTempoFromEnvelope(rmsFrames, frameRateHz)
    : targetBpm || estimateTempoFromEnvelope(rmsFrames, frameRateHz);

  // Fill 1–2 frame unvoiced gaps if neighboring voiced frames stay within +/- 0.8 semitone
  for (let i = 1; i < frameCount - 2; i++) {
    if (midiFrames[i] === 0 && midiFrames[i - 1] > 0) {
      if (midiFrames[i + 1] > 0 && Math.abs(midiFrames[i - 1] - midiFrames[i + 1]) < 0.85) {
        midiFrames[i] = (midiFrames[i - 1] + midiFrames[i + 1]) * 0.5;
      } else if (
        midiFrames[i + 1] === 0 &&
        midiFrames[i + 2] > 0 &&
        Math.abs(midiFrames[i - 1] - midiFrames[i + 2]) < 0.85
      ) {
        midiFrames[i] = midiFrames[i - 1];
        midiFrames[i + 1] = midiFrames[i + 2];
      }
    }
  }

  // Segment contiguous pitch regions into musical notes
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
      if (semitoneDiff <= 0.78) {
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
    if (durSec < minNoteDurationSec || seg.pitches.length < 3) continue;

    const sortedPitches = [...seg.pitches].sort((a, b) => a - b);
    const medianMidiFloat = sortedPitches[Math.floor(sortedPitches.length / 2)];
    const quantizedMidi = snapScaleKey
      ? quantizeMidiToScale(medianMidiFloat, snapScaleKey)
      : Math.round(medianMidiFloat);
    const clampedMidi = Math.max(40, Math.min(88, quantizedMidi));

    minMidi = Math.min(minMidi, clampedMidi);
    maxMidi = Math.max(maxMidi, clampedMidi);

    const startBeat = Number(
      (Math.round((seg.startFrame * hopSec * beatsPerSec) * 8) / 8).toFixed(3)
    );
    const rawDurBeats = durSec * beatsPerSec;
    const durationBeats = Number(
      Math.max(0.18, Math.round(rawDurBeats * 8) / 8).toFixed(3)
    );

    // Prevent overlap with previous note
    const prev = notes[notes.length - 1];
    if (prev && prev.startBeat + prev.durationBeats > startBeat) {
      prev.durationBeats = Number(
        Math.max(0.14, startBeat - prev.startBeat).toFixed(3)
      );
    }

    // Extract normalized micro-pitch contour across 5 evenly spaced points
    const sampleRatios = [0, 0.2, 0.5, 0.8, 1];
    const pitchPoints: PitchPoint[] = sampleRatios.map((r) => {
      const idx = Math.min(
        seg.pitches.length - 1,
        Math.max(0, Math.round(r * (seg.pitches.length - 1)))
      );
      const cents = Math.round(
        Math.max(-220, Math.min(220, (seg.pitches[idx] - clampedMidi) * 100))
      );
      return { offsetRatio: r, cents };
    });

    // Estimate vibrato depth & rate on tail half of sustained notes (>0.45s)
    let vibrato: VibratoConfig = { depthCents: 0, rateHz: 5.4, onsetRatio: 0.65 };
    if (durSec >= 0.45 && seg.pitches.length >= 16) {
      const tailStart = Math.floor(seg.pitches.length * 0.4);
      const tail = seg.pitches.slice(tailStart);
      const tailMean = tail.reduce((a, b) => a + b, 0) / tail.length;
      const residuals = tail.map((p) => (p - tailMean) * 100);
      let maxAbs = 0;
      let zeroCrossings = 0;
      for (let k = 0; k < residuals.length; k++) {
        maxAbs = Math.max(maxAbs, Math.abs(residuals[k]));
        if (k > 0 && ((residuals[k - 1] < 0 && residuals[k] >= 0) || (residuals[k - 1] > 0 && residuals[k] <= 0))) {
          zeroCrossings++;
        }
      }
      const tailDurSec = tail.length * hopSec;
      const estRateHz = (zeroCrossings / 2) / Math.max(0.15, tailDurSec);
      if (maxAbs >= 18 && maxAbs <= 95 && estRateHz >= 3.5 && estRateHz <= 7.8) {
        vibrato = {
          depthCents: Math.min(60, Math.round(maxAbs * 0.72)),
          rateHz: Number(estRateHz.toFixed(1)),
          onsetRatio: 0.45,
        };
      }
    }

    const avgRms = seg.rmsSum / seg.pitches.length;
    const velocity = Math.max(58, Math.min(118, Math.round(62 + avgRms * 170)));
    const confidence = Number((seg.claritySum / seg.pitches.length).toFixed(2));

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
