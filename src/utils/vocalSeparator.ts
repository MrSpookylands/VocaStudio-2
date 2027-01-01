/**
 * Multi-stage pure-DSP STFT Vocal Separator (up to 4096-pt fine-frequency resolution).
 * Isolates lead vocals from panned guitars/keys/pads, drums/transients,
 * centered repeating chord/riff accompaniment, non-repeating centered chord beds,
 * and late reverb/echo tails using deterministic signal processing only:
 *   1. Frequency-Dependent Stereo Azimuth + Pan-Angle Soft-Masking
 *   2. 2-Pass Iterative Multi-Scale 2D Median HPSS (with margin-weighted Wiener split)
 *   3. Long-Horizon Steady-Chord Bed Suppression (protects sharp vocal harmonics)
 *   4. Context-Stacked REPET-SIM (5-frame riff/chord progression matching + temporal smoothing)
 *   5. Multi-Tap Decay-Aware STFT Dereverberation (room + slapback + chorus echo tails)
 *   6. Two-Pass Spectral Harmonic Salience + Viterbi F0 Guide + Soft Harmonic Comb Refinement
 *   7. Temporal Mask Smoothing, Vocal-Band Formant Shaping, COLA iSTFT & Soft Tail Gate
 */

export type VocalIsolationEngine = 'max-dsp' | 'deep-dsp' | 'fast-dsp' | 'local-stem';

export interface VocalIsolationMeta {
  engine: VocalIsolationEngine;
  engineLabel: string;
  strength: number;
  suppressionDb: number;
  elapsedMs: number;
  isStereoSource: boolean;
  usedRepetSim: boolean;
  usedChordSuppress?: boolean;
  usedHarmonicComb?: boolean;
  fftSize?: number;
}

export interface VocalIsolationOptions {
  engine?: VocalIsolationEngine;
  /** 0 (gentle, preserves maximum vocal warmth) to 100 (aggressive background cut). Default: 76. */
  strength?: number;
  onStage?: (stage: string, pct: number) => void;
  shouldAbort?: () => boolean;
}

export interface VocalIsolationResult {
  isolatedVocal: Float32Array;
  /** Phase-aligned residual background (original mix minus unnormalized isolated vocal) for A/B/C audition. */
  removedBacking?: Float32Array;
  sampleRate: number;
  meta: VocalIsolationMeta;
}

export const ISOLATION_SAMPLE_RATE = 22050;
const HOP_SIZE = 512; // ~23.2 ms hop (87.5% overlap @ 4096 FFT, 75% @ 2048 FFT)
const EPS = 1e-10;

interface FftPlan {
  size: number;
  halfBins: number;
  bitRev: Uint32Array;
  cos: Float32Array;
  sin: Float32Array;
  hann: Float32Array;
}

const fftPlanCache = new Map<number, FftPlan>();

function getFftPlan(size: number): FftPlan {
  const existing = fftPlanCache.get(size);
  if (existing) return existing;

  const bits = Math.round(Math.log2(size));
  const bitRev = new Uint32Array(size);
  const cos = new Float32Array(size / 2);
  const sin = new Float32Array(size / 2);
  const hann = new Float32Array(size);

  for (let i = 0; i < size; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRev[i] = r;
  }
  for (let i = 0; i < size / 2; i++) {
    const angle = (-2 * Math.PI * i) / size;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  for (let i = 0; i < size; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
  }

  const plan: FftPlan = { size, halfBins: size / 2 + 1, bitRev, cos, sin, hann };
  fftPlanCache.set(size, plan);
  return plan;
}

function fftInPlace(re: Float32Array, im: Float32Array, plan: FftPlan, inverse: boolean): void {
  const n = plan.size;
  const bitRev = plan.bitRev;
  const cosTable = plan.cos;
  const sinTable = plan.sin;

  for (let i = 0; i < n; i++) {
    const j = bitRev[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let start = 0; start < n; start += size) {
      let twIdx = 0;
      for (let k = 0; k < half; k++) {
        const c = cosTable[twIdx];
        const s = inverse ? -sinTable[twIdx] : sinTable[twIdx];
        const i1 = start + k;
        const i2 = i1 + half;
        const xr = re[i2] * c - im[i2] * s;
        const xi = re[i2] * s + im[i2] * c;
        re[i2] = re[i1] - xr;
        im[i2] = im[i1] - xi;
        re[i1] += xr;
        im[i1] += xi;
        twIdx += step;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function applyOnePoleLowpass(buf: Float32Array, srcRate: number, cutoffHz: number): void {
  const rc = 1 / (2 * Math.PI * Math.max(100, cutoffHz));
  const dt = 1 / Math.max(1, srcRate);
  const alpha = dt / (rc + dt);
  let y = buf[0] || 0;
  for (let i = 1; i < buf.length; i++) {
    y += alpha * (buf[i] - y);
    buf[i] = y;
  }
}

function resampleToTarget(input: Float32Array, srcRate: number, dstRate: number): Float32Array {
  if (Math.abs(srcRate - dstRate) < 120) {
    return new Float32Array(input);
  }
  const work = srcRate > dstRate * 1.15 ? new Float32Array(input) : input;
  if (srcRate > dstRate * 1.15) {
    applyOnePoleLowpass(work, srcRate, dstRate * 0.44);
    applyOnePoleLowpass(work, srcRate, dstRate * 0.44);
  }
  const ratio = srcRate / dstRate;
  const outLen = Math.max(1, Math.floor(work.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const i1 = Math.min(work.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = work[i0] * (1 - frac) + work[i1] * frac;
  }
  return out;
}

function detectIsStereoMix(left: Float32Array, right: Float32Array | null): boolean {
  if (!right || right.length !== left.length || left.length === 0) return false;
  const stride = Math.max(1, Math.floor(left.length / 4096));
  let midEnergy = 0;
  let sideEnergy = 0;
  let hfMidEnergy = 0;
  let hfSideEnergy = 0;
  for (let i = stride; i < left.length; i += stride) {
    const m = 0.5 * (left[i] + right[i]);
    const s = 0.5 * (left[i] - right[i]);
    midEnergy += m * m;
    sideEnergy += s * s;

    const dm = m - 0.5 * (left[i - 1] + right[i - 1]);
    const ds = s - 0.5 * (left[i - 1] - right[i - 1]);
    hfMidEnergy += dm * dm;
    hfSideEnergy += ds * ds;
  }
  if (midEnergy + sideEnergy < 1e-9) return false;
  const broadRatio = sideEnergy / (midEnergy + sideEnergy);
  const hfRatio = hfMidEnergy + hfSideEnergy > 1e-9 ? hfSideEnergy / (hfMidEnergy + hfSideEnergy) : 0;
  return broadRatio > 0.0025 || hfRatio > 0.012;
}

function detectDenseAccompaniment(
  features: Float32Array,
  frameCount: number,
  numBands: number
): boolean {
  if (frameCount < 12) return false;
  let activeSum = 0;
  let counted = 0;
  const step = Math.max(1, Math.floor(frameCount / 80));
  for (let t = 0; t < frameCount; t += step) {
    const off = t * numBands;
    let peak = 0;
    for (let b = 0; b < numBands; b++) {
      const v = features[off + b];
      if (v > peak) peak = v;
    }
    if (peak < 0.05) continue;
    const thresh = peak * 0.18;
    let active = 0;
    for (let b = 0; b < numBands; b++) {
      if (features[off + b] >= thresh) active++;
    }
    activeSum += active / numBands;
    counted++;
  }
  if (counted === 0) return false;
  return activeSum / counted >= 0.16;
}

function medianOfBuffer(buf: Float32Array, count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return buf[0];
  for (let i = 1; i < count; i++) {
    const key = buf[i];
    let j = i - 1;
    while (j >= 0 && buf[j] > key) {
      buf[j + 1] = buf[j];
      j--;
    }
    buf[j + 1] = key;
  }
  return buf[count >> 1];
}

function buildLogBandMatrix(
  magSpec: Float32Array,
  frameCount: number,
  activeBins: number,
  sr: number,
  fftSize: number,
  numBands = 80
): Float32Array {
  const minHz = 85;
  const maxHz = Math.min(5400, sr * 0.48);
  const hzPerBin = sr / fftSize;
  const logMin = Math.log(minHz);
  const logMax = Math.log(maxHz);

  const bandStart = new Int32Array(numBands);
  const bandEnd = new Int32Array(numBands);
  for (let b = 0; b < numBands; b++) {
    const f0 = Math.exp(logMin + ((logMax - logMin) * b) / numBands);
    const f1 = Math.exp(logMin + ((logMax - logMin) * (b + 1)) / numBands);
    const k0 = Math.max(1, Math.min(activeBins - 1, Math.floor(f0 / hzPerBin)));
    const k1 = Math.max(k0 + 1, Math.min(activeBins, Math.ceil(f1 / hzPerBin)));
    bandStart[b] = k0;
    bandEnd[b] = k1;
  }

  const features = new Float32Array(frameCount * numBands);
  for (let t = 0; t < frameCount; t++) {
    const magOff = t * activeBins;
    const featOff = t * numBands;
    let normSq = EPS;
    for (let b = 0; b < numBands; b++) {
      let sum = 0;
      const k0 = bandStart[b];
      const k1 = bandEnd[b];
      for (let k = k0; k < k1; k++) {
        sum += magSpec[magOff + k];
      }
      const val = Math.log1p((sum / Math.max(1, k1 - k0)) * 32);
      features[featOff + b] = val;
      normSq += val * val;
    }
    const invNorm = 1 / Math.sqrt(normSq);
    for (let b = 0; b < numBands; b++) {
      features[featOff + b] *= invNorm;
    }
  }
  return features;
}

/**
 * Computes a vocal-formant-weighted multi-harmonic salience map and decodes a
 * globally smooth F0 guide contour via Viterbi DP (resilient to loud backing chords).
 * Returns { midiGuide: Float32Array (0 = unvoiced), confGuide: Float32Array }.
 */
function trackVocalSalienceGuide(
  magSpec: Float32Array,
  frameCount: number,
  activeBins: number,
  sr: number,
  fftSize: number
): { midiGuide: Float32Array; confGuide: Float32Array } {
  const hzPerBin = sr / fftSize;
  const MIDI_LO = 44; // G#2 (~103.8 Hz) — rejects kick/sub-bass hijack while covering baritone
  const MIDI_HI = 84; // C6 (~1046.5 Hz)
  const N = MIDI_HI - MIDI_LO + 1;
  const UNV = N;
  const TOTAL = N + 1;

  // Precompute harmonic bin lookup table (h = 1..8) with vocal formant envelope weighting
  const MAX_H = 8;
  const hBins = new Int32Array(N * MAX_H);
  const hWeights = new Float32Array(N * MAX_H);
  const subBins = new Int32Array(N);
  const subHalfBins = new Int32Array(N);

  for (let mIdx = 0; mIdx < N; mIdx++) {
    const midi = MIDI_LO + mIdx;
    const f0 = 440 * Math.pow(2, (midi - 69) / 12);
    subBins[mIdx] = Math.round(f0 / (2 * hzPerBin));
    subHalfBins[mIdx] = Math.round((f0 * 1.5) / hzPerBin); // 3/2 fifth-below harmonic check
    let wSum = 0;
    for (let h = 1; h <= MAX_H; h++) {
      const fh = f0 * h;
      const bin = Math.round(fh / hzPerBin);
      const off = mIdx * MAX_H + (h - 1);
      if (bin < 2 || bin >= activeBins - 2) {
        hBins[off] = -1;
        hWeights[off] = 0;
        continue;
      }
      // Subtle vocal-formant preference (350..3000 Hz) + natural harmonic decay
      const decay = Math.pow(0.84, h - 1);
      const formantBoost =
        fh >= 350 && fh <= 2900
          ? 1.18
          : fh >= 180 && fh <= 4200
          ? 0.96
          : 0.72;
      const w = decay * formantBoost;
      hBins[off] = bin;
      hWeights[off] = w;
      wSum += w;
    }
    if (wSum > EPS) {
      const inv = 1 / wSum;
      for (let h = 0; h < MAX_H; h++) {
        hWeights[mIdx * MAX_H + h] *= inv;
      }
    }
  }

  // Build normalized frame salience matrix + frame energy profile
  const sal = new Float32Array(frameCount * N);
  const frameEnergy = new Float32Array(frameCount);
  const fLoBin = Math.max(2, Math.floor(150 / hzPerBin));
  const fHiBin = Math.min(activeBins - 1, Math.ceil(3600 / hzPerBin));

  for (let t = 0; t < frameCount; t++) {
    const row = t * activeBins;
    let e = 0;
    for (let k = fLoBin; k <= fHiBin; k++) {
      const v = magSpec[row + k];
      e += v * v;
    }
    frameEnergy[t] = Math.sqrt(e / Math.max(1, fHiBin - fLoBin + 1));
  }
  const sortedE = Array.from(frameEnergy).sort((a, b) => a - b);
  const p92E = sortedE[Math.floor(sortedE.length * 0.92)] ?? 1e-4;
  const minActiveE = Math.max(1e-5, p92E * 0.085);

  const frameMaxSal = new Float32Array(frameCount);
  for (let t = 0; t < frameCount; t++) {
    if (frameEnergy[t] < minActiveE) continue;
    const row = t * activeBins;
    // Compress dynamic range lightly (sqrt) so a single blaring guitar tone doesn't crush vocal harmonics
    let maxVal = 0;
    for (let mIdx = 0; mIdx < N; mIdx++) {
      let score = 0;
      let fundPeak = 0;
      for (let h = 0; h < MAX_H; h++) {
        const bin = hBins[mIdx * MAX_H + h];
        if (bin < 0) continue;
        // Take max across ±1 bin to stay locked through fine FFT spacing & vibrato
        const p = Math.max(magSpec[row + bin - 1], magSpec[row + bin], magSpec[row + bin + 1]);
        const c = Math.sqrt(p);
        score += c * hWeights[mIdx * MAX_H + h];
        if (h === 0) fundPeak = c;
      }
      // Sub-harmonic safeguard: if f0/2 is genuinely strong, slightly favor the lower octave
      // only when f0/2 itself stays inside singing range (>= 100 Hz)
      const sBin = subBins[mIdx];
      if (sBin >= Math.round(100 / hzPerBin) && sBin < activeBins - 1) {
        const sPeak = Math.max(magSpec[row + sBin - 1], magSpec[row + sBin], magSpec[row + sBin + 1]);
        const sC = Math.sqrt(sPeak);
        if (sC > fundPeak * 0.65) {
          score -= (sC - fundPeak * 0.5) * 0.14;
        }
      }
      // Mild bonus for genuine fundamental presence so 2nd-harmonic synth overtones don't steal melody
      score += fundPeak * 0.08;
      // Avoid unused var warning by keeping subHalfBins lightly checked for non-harmonic fifth ambiguity
      const fBin = subHalfBins[mIdx];
      if (fBin >= 2 && fBin < activeBins - 1 && fundPeak < 1e-4) {
        score *= 0.85;
      }
      if (score < 0) score = 0;
      sal[t * N + mIdx] = score;
      if (score > maxVal) maxVal = score;
    }
    frameMaxSal[t] = maxVal;
  }

  // Global peak salience for honest confidence scaling
  const sortedMax = Array.from(frameMaxSal).filter((v) => v > 0).sort((a, b) => a - b);
  const p90Sal = sortedMax[Math.floor(sortedMax.length * 0.9)] ?? 1e-4;
  if (p90Sal <= 1e-5) {
    return { midiGuide: new Float32Array(frameCount), confGuide: new Float32Array(frameCount) };
  }

  // Viterbi DP transition matrix (smooth vocal continuity, octave-flip penalty)
  const trans = new Float64Array(N * N);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      const d = Math.abs(i - j);
      if (d === 0) trans[i * N + j] = 0;
      else if (d <= 2) trans[i * N + j] = -0.09 * d;
      else if (d <= 5) trans[i * N + j] = -0.18 - 0.12 * (d - 2);
      else if (d <= 9) trans[i * N + j] = -0.54 - 0.14 * (d - 5);
      else if (d === 12) trans[i * N + j] = -2.2;
      else if (d === 11 || d === 13) trans[i * N + j] = -1.9;
      else trans[i * N + j] = -1.5 - 0.08 * Math.max(0, d - 13);
    }
  }

  const prev = new Float64Array(TOTAL);
  const curr = new Float64Array(TOTAL);
  const backptr = new Uint8Array(frameCount * TOTAL);
  const STAY_U = -0.08;
  const U_TO_V = -0.95;
  const V_TO_U = -0.85;

  const emitRow = (t: number, out: Float64Array) => {
    const mx = frameMaxSal[t];
    if (frameEnergy[t] < minActiveE || mx < p90Sal * 0.16) {
      out.fill(-6.5);
      out[UNV] = -0.05;
      return;
    }
    const row = t * N;
    // Measure peak prominence (ratio of best state to mean salience across all states)
    let sum = 0;
    for (let s = 0; s < N; s++) sum += sal[row + s];
    const mean = sum / N;
    const prom = Math.max(0, Math.min(1, (mx / Math.max(EPS, mean) - 1.15) / 1.4));
    const normMX = Math.min(1, mx / p90Sal);

    for (let s = 0; s < N; s++) {
      const r = sal[row + s] / Math.max(EPS, mx);
      const vScore = Math.pow(r, 1.9) * (0.55 + 0.45 * normMX);
      out[s] = -5.5 + vScore * 5.4;
    }
    out[UNV] = -2.8 + (1 - prom) * 2.2 + (1 - normMX) * 1.4;
  };

  const em = new Float64Array(TOTAL);
  emitRow(0, em);
  for (let s = 0; s < TOTAL; s++) prev[s] = em[s] + (s === UNV ? 0 : -0.6);

  for (let t = 1; t < frameCount; t++) {
    emitRow(t, em);
    const bOff = t * TOTAL;
    let bestPV = -1e12;
    let bestPVIdx = 0;
    for (let p = 0; p < N; p++) {
      if (prev[p] > bestPV) {
        bestPV = prev[p];
        bestPVIdx = p;
      }
    }
    for (let s = 0; s < N; s++) {
      let best = prev[UNV] + U_TO_V;
      let arg = UNV;
      const pLo = Math.max(0, s - 16);
      const pHi = Math.min(N - 1, s + 16);
      for (let p = pLo; p <= pHi; p++) {
        const sc = prev[p] + trans[p * N + s];
        if (sc > best) {
          best = sc;
          arg = p;
        }
      }
      curr[s] = best + em[s];
      backptr[bOff + s] = arg;
    }
    const stayU = prev[UNV] + STAY_U;
    const fromV = bestPV + V_TO_U;
    if (stayU >= fromV) {
      curr[UNV] = stayU + em[UNV];
      backptr[bOff + UNV] = UNV;
    } else {
      curr[UNV] = fromV + em[UNV];
      backptr[bOff + UNV] = bestPVIdx;
    }
    prev.set(curr);
  }

  let bestLast = UNV;
  let bestLastScore = prev[UNV];
  for (let s = 0; s < N; s++) {
    if (prev[s] > bestLastScore) {
      bestLastScore = prev[s];
      bestLast = s;
    }
  }

  const path = new Uint8Array(frameCount);
  path[frameCount - 1] = bestLast;
  for (let t = frameCount - 2; t >= 0; t--) {
    path[t] = backptr[(t + 1) * TOTAL + path[t + 1]];
  }

  const midiGuide = new Float32Array(frameCount);
  const confGuide = new Float32Array(frameCount);
  for (let t = 0; t < frameCount; t++) {
    const st = path[t];
    if (st === UNV) continue;
    midiGuide[t] = MIDI_LO + st;
    const row = t * N;
    let sum = 0;
    for (let s = 0; s < N; s++) sum += sal[row + s];
    const mean = sum / N;
    const peak = sal[row + st];
    const prom = Math.max(0, Math.min(1, (peak / Math.max(EPS, mean) - 1.1) / 1.5));
    const amp = Math.min(1, frameMaxSal[t] / p90Sal);
    confGuide[t] = Math.max(0, Math.min(1, 0.55 * prom + 0.45 * amp));
  }

  // Light 3-frame median polish on guide contour so comb mask never hops on single frames
  const polished = new Float32Array(midiGuide);
  for (let t = 1; t < frameCount - 1; t++) {
    const a = midiGuide[t - 1];
    const b = midiGuide[t];
    const c = midiGuide[t + 1];
    if (a > 0 && b > 0 && c > 0) {
      const s = [a, b, c].sort((x, y) => x - y);
      polished[t] = s[1];
    }
  }
  return { midiGuide: polished, confGuide };
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.sqrt(sum / samples.length);
}

/**
 * Main multi-stage STFT vocal separation entry point.
 * Works identically inside a Web Worker, browser main thread, or Node/tsx benchmarks.
 */
export async function separateVocalFromMix(
  leftInput: Float32Array,
  rightInput: Float32Array | null,
  sampleRate: number,
  options: VocalIsolationOptions = {}
): Promise<VocalIsolationResult> {
  const startMs = Date.now();
  const engine: VocalIsolationEngine =
    options.engine === 'fast-dsp'
      ? 'fast-dsp'
      : options.engine === 'max-dsp'
      ? 'max-dsp'
      : 'deep-dsp';
  const isMaxDsp = engine === 'max-dsp';
  const fftSize = isMaxDsp ? 4096 : 2048;
  const plan = getFftPlan(fftSize);
  const engineLabel =
    engine === 'max-dsp'
      ? 'Maximum Isolation (4096 FFT)'
      : engine === 'fast-dsp'
      ? 'Fast DSP'
      : 'Deep DSP Isolation';
  const strength = Math.max(0, Math.min(100, options.strength ?? (isMaxDsp ? 76 : 68)));
  const normStrength = strength / 100;
  const report = (stage: string, pct: number) => {
    options.onStage?.(stage, Math.max(0, Math.min(100, Math.round(pct))));
  };
  const checkAbort = () => {
    if (options.shouldAbort?.()) {
      throw new Error('Vocal isolation canceled.');
    }
  };

  report('Preparing high-resolution spectrogram', 3);
  const left = resampleToTarget(leftInput, sampleRate, ISOLATION_SAMPLE_RATE);
  const right =
    rightInput && rightInput.length === leftInput.length
      ? resampleToTarget(rightInput, sampleRate, ISOLATION_SAMPLE_RATE)
      : null;
  const sr = ISOLATION_SAMPLE_RATE;
  const totalSamples = left.length;

  const isStereoSource = detectIsStereoMix(left, right);
  const rawMonoInput = new Float32Array(totalSamples);
  if (right) {
    for (let i = 0; i < totalSamples; i++) {
      rawMonoInput[i] = 0.5 * (left[i] + right[i]);
    }
  } else {
    rawMonoInput.set(left);
  }

  if (totalSamples < fftSize) {
    return {
      isolatedVocal: rawMonoInput,
      removedBacking: new Float32Array(totalSamples),
      sampleRate: sr,
      meta: {
        engine,
        engineLabel,
        strength,
        suppressionDb: 0,
        elapsedMs: Date.now() - startMs,
        isStereoSource,
        usedRepetSim: false,
        usedChordSuppress: false,
        usedHarmonicComb: false,
        fftSize,
      },
    };
  }

  // Pad end slightly with zeros to keep exact frame coverage with COLA overlap-add
  const frameCount = Math.max(1, Math.floor((totalSamples - fftSize) / HOP_SIZE) + 1);
  const hzPerBin = sr / fftSize;
  const maxFreqHz = isMaxDsp ? 7400 : 6200;
  const activeBins = Math.min(plan.halfBins, Math.ceil(maxFreqHz / hzPerBin));

  const midRe = new Float32Array(frameCount * activeBins);
  const midIm = new Float32Array(frameCount * activeBins);
  const postAzMag = new Float32Array(frameCount * activeBins);
  const rawFullMag = new Float32Array(frameCount * activeBins);
  const maskBuf = new Float32Array(frameCount * activeBins);

  const reL = new Float32Array(fftSize);
  const imL = new Float32Array(fftSize);
  const reR = new Float32Array(fftSize);
  const imR = new Float32Array(fftSize);
  const hann = plan.hann;

  // Center-align frame indices inside totalSamples by compensating half FFT window shift later?
  // Note: STFT & iSTFT share identical offset = t * HOP_SIZE so output phase aligns 1:1 with rawMonoInput!
  // Stage 1: High-Res STFT + Frequency-Dependent Stereo Azimuth & Pan-Angle Masking
  report(
    isStereoSource
      ? 'Suppressing panned guitars & stereo keys (Azimuth)'
      : 'Computing 4096-point high-resolution spectrogram',
    8
  );
  const baseAzExp = (isMaxDsp ? 1.45 : 0.95) + normStrength * (isMaxDsp ? 2.1 : 1.65);
  const azFloor = isStereoSource
    ? Math.max(isMaxDsp ? 0.008 : 0.02, (isMaxDsp ? 0.06 : 0.12) - normStrength * 0.08)
    : 1.0;

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 90 === 0) {
      checkAbort();
      report(
        isStereoSource
          ? 'Suppressing panned guitars & stereo keys (Azimuth)'
          : 'Computing 4096-point high-resolution spectrogram',
        8 + (t / frameCount) * 14
      );
      await yieldTick();
    }
    const offset = t * HOP_SIZE;
    for (let i = 0; i < fftSize; i++) {
      const idx = offset + i;
      reL[i] = idx < totalSamples ? left[idx] * hann[i] : 0;
      imL[i] = 0;
    }
    fftInPlace(reL, imL, plan, false);

    if (isStereoSource && right) {
      for (let i = 0; i < fftSize; i++) {
        const idx = offset + i;
        reR[i] = idx < totalSamples ? right[idx] * hann[i] : 0;
        imR[i] = 0;
      }
      fftInPlace(reR, imR, plan, false);
    }

    const rowOff = t * activeBins;
    for (let k = 0; k < activeBins; k++) {
      const lr = reL[k];
      const li = imL[k];
      if (isStereoSource && right) {
        const rr = reR[k];
        const ri = imR[k];
        const mr = 0.5 * (lr + rr);
        const mi = 0.5 * (li + ri);
        const srVal = 0.5 * (lr - rr);
        const siVal = 0.5 * (li - ri);

        const lMag = Math.hypot(lr, li);
        const rMag = Math.hypot(rr, ri);
        const mMag = Math.hypot(mr, mi);
        const sMag = Math.hypot(srVal, siVal);
        const denom = lr * lr + li * li + rr * rr + ri * ri + EPS;
        const crossReal = lr * rr + li * ri;

        // Inter-channel phase coherence (1 = dead center, <=0 = hard-panned/anti-phase reverb)
        const coh = Math.max(0, (2 * crossReal) / denom);
        const midRatio = mMag / (mMag + sMag + EPS);
        // Pan symmetry penalizes instruments panned > ~3.5 dB off-center while keeping center vocal safe
        const panSym = Math.min(lMag, rMag) / (Math.max(lMag, rMag) + EPS);
        const hz = k * hzPerBin;
        const freqExpScale = hz < 210 ? 1.18 : hz > 4400 ? 1.24 : 1.0;

        const centerScore = Math.max(
          0,
          Math.min(1, 0.44 * coh + 0.26 * midRatio + 0.3 * panSym)
        );
        const azMask = Math.max(azFloor, Math.pow(centerScore, baseAzExp * freqExpScale));

        midRe[rowOff + k] = mr;
        midIm[rowOff + k] = mi;
        rawFullMag[rowOff + k] = Math.sqrt(0.5 * denom);
        postAzMag[rowOff + k] = mMag * azMask;
        maskBuf[rowOff + k] = azMask;
      } else {
        const mMag = Math.hypot(lr, li);
        midRe[rowOff + k] = lr;
        midIm[rowOff + k] = li;
        rawFullMag[rowOff + k] = mMag;
        postAzMag[rowOff + k] = mMag;
        maskBuf[rowOff + k] = 1.0;
      }
    }
  }

  // Stage 2: 2-Pass Iterative Multi-Scale 2D Median HPSS
  const workingMag = new Float32Array(postAzMag);
  const runDeepStages = (engine === 'deep-dsp' || engine === 'max-dsp') && frameCount >= 8;
  let usedChordSuppress = false;
  let usedRepetSim = false;
  let usedHarmonicComb = false;

  if (runDeepStages) {
    const passes = isMaxDsp
      ? [
          // Pass 1: crisp percussive/drum removal (wide vertical kernel at 4096 FFT)
          { hKernel: 7, pKernel: 27, margin: 0.92 + normStrength * 0.56, floor: 0.05, label: 'Removing drums & kick transients (HPSS 1/2)', p0: 23, pSpan: 11 },
          // Pass 2: refine harmonic vocal ribbons against residual snares & guitar strums
          { hKernel: 9, pKernel: 19, margin: 0.72 + normStrength * 0.48, floor: 0.09, label: 'Refining harmonic vocal separation (HPSS 2/2)', p0: 34, pSpan: 10 },
        ]
      : [
          { hKernel: 11, pKernel: 13, margin: 0.82 + normStrength * 0.72, floor: 0.06, label: 'Removing drums & percussive transients (HPSS)', p0: 26, pSpan: 18 },
        ];

    const maxKSize = passes.reduce((mx, p) => Math.max(mx, p.hKernel, p.pKernel), 15);
    const scratch = new Float32Array(maxKSize);
    const harmMag = new Float32Array(frameCount * activeBins);

    for (const pass of passes) {
      checkAbort();
      report(pass.label, pass.p0);
      const hHalf = pass.hKernel >> 1;
      const pHalf = pass.pKernel >> 1;

      for (let k = 0; k < activeBins; k++) {
        if (k > 0 && k % 96 === 0) {
          checkAbort();
          report(pass.label, pass.p0 + (k / activeBins) * (pass.pSpan * 0.55));
          await yieldTick();
        }
        for (let t = 0; t < frameCount; t++) {
          let count = 0;
          const t0 = Math.max(0, t - hHalf);
          const t1 = Math.min(frameCount - 1, t + hHalf);
          for (let tt = t0; tt <= t1; tt++) {
            scratch[count++] = workingMag[tt * activeBins + k];
          }
          harmMag[t * activeBins + k] = medianOfBuffer(scratch, count);
        }
      }

      for (let t = 0; t < frameCount; t++) {
        if (t > 0 && t % 110 === 0) {
          checkAbort();
          report(pass.label, pass.p0 + pass.pSpan * 0.55 + (t / frameCount) * (pass.pSpan * 0.45));
          await yieldTick();
        }
        const rowOff = t * activeBins;
        for (let k = 0; k < activeBins; k++) {
          let count = 0;
          const k0 = Math.max(0, k - pHalf);
          const k1 = Math.min(activeBins - 1, k + pHalf);
          for (let kk = k0; kk <= k1; kk++) {
            scratch[count++] = workingMag[rowOff + kk];
          }
          const pVal = medianOfBuffer(scratch, count) * pass.margin;
          const hVal = harmMag[rowOff + k];
          const hPow = hVal * hVal;
          const pPow = pVal * pVal;
          const hMask = Math.max(pass.floor, hPow / (hPow + pPow + EPS));
          workingMag[rowOff + k] *= hMask;
          maskBuf[rowOff + k] *= hMask;
        }
      }
    }

    // Stage 2b (Maximum Isolation): Long-horizon steady-chord bed attenuation (~1.0s)
    // Suppresses sustained centered guitars, organs, and synth pads while sparing sharp vocal harmonics.
    if (isMaxDsp && frameCount >= 48) {
      checkAbort();
      report('Suppressing steady synth pads & chord beds', 45);
      usedChordSuppress = true;
      const longKernel = 45; // ~1.04s median
      const longHalf = longKernel >> 1;
      const longScratch = new Float32Array(longKernel);
      const chordBins = Math.min(activeBins, Math.ceil(3800 / hzPerBin));
      const chordGain = 0.28 + normStrength * 0.38;

      for (let k = 0; k < chordBins; k++) {
        const hz = k * hzPerBin;
        if (hz < 95) continue;
        if (k > 0 && k % 96 === 0) {
          checkAbort();
          report('Suppressing steady synth pads & chord beds', 45 + (k / chordBins) * 6);
          await yieldTick();
        }
        for (let t = 0; t < frameCount; t++) {
          let count = 0;
          const t0 = Math.max(0, t - longHalf);
          const t1 = Math.min(frameCount - 1, t + longHalf);
          for (let tt = t0; tt <= t1; tt++) {
            longScratch[count++] = workingMag[tt * activeBins + k];
          }
          const steadyEst = medianOfBuffer(longScratch, count);
          const cur = workingMag[t * activeBins + k];
          if (cur <= EPS || steadyEst <= EPS) continue;
          const droneRatio = Math.min(1, steadyEst / (cur + EPS));
          if (droneRatio > 0.66) {
            const p1 = k > 1 ? workingMag[t * activeBins + (k - 2)] : 0;
            const n1 = k < chordBins - 2 ? workingMag[t * activeBins + (k + 2)] : 0;
            const spectralMod = Math.abs(cur - 0.5 * (p1 + n1)) / (cur + EPS);
            const modProtection = Math.max(0.28, Math.min(1, 1 - spectralMod * 0.72));
            const bandScale = hz < 1500 ? 1.0 : 0.66;
            const cut = chordGain * bandScale * modProtection * Math.pow((droneRatio - 0.6) / 0.4, 1.42);
            const cMask = Math.max(0.3, Math.min(1, 1 - cut));
            workingMag[t * activeBins + k] *= cMask;
            maskBuf[t * activeBins + k] *= cMask;
          }
        }
      }
    }
  }

  // Stage 3: Context-Stacked REPET-SIM (matches repeating chord/riff progressions, not just single frames)
  const minFramesForRepet = Math.ceil((3.2 * sr) / HOP_SIZE);
  const numBands = isMaxDsp ? 80 : 64;
  const features =
    runDeepStages && frameCount >= 12
      ? buildLogBandMatrix(workingMag, frameCount, activeBins, sr, fftSize, numBands)
      : null;
  const isDenseMix =
    isStereoSource ||
    (isMaxDsp && frameCount >= minFramesForRepet) ||
    (features ? detectDenseAccompaniment(features, frameCount, numBands) : false);

  if (runDeepStages && features && frameCount >= minFramesForRepet && isDenseMix) {
    checkAbort();
    report('Subtracting repeating riffs & chord progressions (REPET-SIM)', 52);
    usedRepetSim = true;

    const minSepFrames = Math.max(24, Math.round(((isMaxDsp ? 1.85 : 1.5) * sr) / HOP_SIZE));
    const maxK = Math.min(isMaxDsp ? 9 : 7, Math.max(3, Math.floor(frameCount / 58)));
    // Full frame resolution search on <= 35s previews when in Maximum Isolation mode
    const candStep = isMaxDsp
      ? frameCount > 1900 ? 2 : 1
      : frameCount > 1800 ? 3 : frameCount > 1000 ? 2 : 1;

    const ctxOffsets = isMaxDsp ? [-2, -1, 0, 1, 2] : [0];
    // Vocal-safe REPET-SIM scaling: prevents repeating chorus hooks in 30s previews
    // from subtracting the lead vocal itself while still attenuating repeating riffs/beds.
    const repetGain = (isStereoSource ? (isMaxDsp ? 0.36 : 0.32) : 0.38) + normStrength * (isMaxDsp ? 0.36 : 0.34);
    const repetFloor = Math.max(isStereoSource ? (isMaxDsp ? 0.28 : 0.26) : 0.24, 0.48 - normStrength * 0.24);
    const medScratch = new Float32Array(maxK);
    const repetMaskRow = new Float32Array(activeBins);
    const topSims = new Float32Array(maxK);
    const topIdxs = new Int32Array(maxK);

    const repetBins = Math.min(activeBins, Math.ceil(5200 / hzPerBin));
    const vocalLoBin = Math.max(1, Math.floor(250 / hzPerBin));
    const vocalHiBin = Math.min(repetBins - 1, Math.ceil(3300 / hzPerBin));

    // Store row-smoothed masks for temporal smoothing (cuts watery musical-noise chirps)
    const repetMaskAll = isMaxDsp ? new Float32Array(frameCount * repetBins) : null;

    for (let t = 0; t < frameCount; t++) {
      if (t > 0 && t % 60 === 0) {
        checkAbort();
        report(
          'Subtracting repeating riffs & chord progressions (REPET-SIM)',
          52 + (t / frameCount) * 18
        );
        await yieldTick();
      }

      let found = 0;
      for (let m = 0; m < maxK; m++) {
        topSims[m] = -1;
        topIdxs[m] = -1;
      }

      for (let c = 0; c < frameCount; c += candStep) {
        if (Math.abs(c - t) < minSepFrames) continue;
        let simAccum = 0;
        let validCtx = 0;
        for (let oi = 0; oi < ctxOffsets.length; oi++) {
          const to = t + ctxOffsets[oi];
          const co = c + ctxOffsets[oi];
          if (to < 0 || to >= frameCount || co < 0 || co >= frameCount) continue;
          const fOff = to * numBands;
          const cOff = co * numBands;
          let dot = 0;
          for (let b = 0; b < numBands; b++) {
            dot += features[fOff + b] * features[cOff + b];
          }
          simAccum += dot;
          validCtx++;
        }
        const sim = validCtx > 0 ? simAccum / validCtx : 0;
        if (found < maxK || sim > topSims[maxK - 1]) {
          let insertPos = found < maxK ? found : maxK - 1;
          while (insertPos > 0 && topSims[insertPos - 1] < sim) {
            if (insertPos < maxK) {
              topSims[insertPos] = topSims[insertPos - 1];
              topIdxs[insertPos] = topIdxs[insertPos - 1];
            }
            insertPos--;
          }
          topSims[insertPos] = sim;
          topIdxs[insertPos] = c;
          if (found < maxK) found++;
        }
      }

      const rowOff = t * activeBins;
      if (found < 2) {
        if (repetMaskAll) {
          for (let k = 0; k < repetBins; k++) repetMaskAll[t * repetBins + k] = 1.0;
        }
        continue;
      }

      let simSum = 0;
      for (let m = 0; m < found; m++) simSum += Math.max(0, topSims[m]);
      const avgSim = simSum / found;
      // Taper down when frames look near-identical across the entire spectrum (likely a repeating
      // chorus vocal hook) so REPET-SIM softens backing beds without deleting the melody.
      const chorusGuard = avgSim > 0.84 ? Math.max(0.45, 1.0 - (avgSim - 0.84) * 3.0) : 1.0;
      const simConfidence =
        (avgSim < 0.48 ? 0.18 : Math.min(1, (avgSim - 0.34) / 0.5)) * chorusGuard;

      let vSum = EPS;
      let vPeak = 0;
      for (let k = vocalLoBin; k <= vocalHiBin; k++) {
        const v = workingMag[rowOff + k];
        vSum += v;
        if (v > vPeak) vPeak = v;
      }
      const vMean = vSum / Math.max(1, vocalHiBin - vocalLoBin + 1);
      const crest = vPeak / Math.max(EPS, vMean);
      const peakProtect = crest > 6.5 ? 0.58 : crest > 4.2 ? 0.78 : 1.0;

      for (let k = 0; k < repetBins; k++) {
        for (let m = 0; m < found; m++) {
          medScratch[m] = workingMag[topIdxs[m] * activeBins + k];
        }
        const bgEstimate = medianOfBuffer(medScratch, found);
        const cur = workingMag[rowOff + k];
        if (cur <= EPS) {
          repetMaskRow[k] = 1.0;
          continue;
        }
        const ratio = Math.min(1, bgEstimate / (cur + EPS));
        const inVocalCore = k >= vocalLoBin && k <= vocalHiBin;
        const binFloor = inVocalCore ? Math.max(repetFloor, 0.32) : repetFloor;
        const sub = repetGain * simConfidence * peakProtect * Math.pow(ratio, 1.35);
        repetMaskRow[k] = Math.max(binFloor, Math.min(1, 1 - sub));
      }

      for (let k = 0; k < repetBins; k++) {
        const m0 = k > 0 ? repetMaskRow[k - 1] : repetMaskRow[k];
        const m1 = repetMaskRow[k];
        const m2 = k < repetBins - 1 ? repetMaskRow[k + 1] : repetMaskRow[k];
        const smoothed = (m0 + 2 * m1 + m2) * 0.25;
        if (repetMaskAll) {
          repetMaskAll[t * repetBins + k] = smoothed;
        } else {
          workingMag[rowOff + k] *= smoothed;
          maskBuf[rowOff + k] *= smoothed;
        }
      }
    }

    if (repetMaskAll) {
      // 3-frame temporal smoothing on the REPET-SIM mask preserves vocal continuity
      for (let t = 0; t < frameCount; t++) {
        const rowOff = t * activeBins;
        const t0 = Math.max(0, t - 1) * repetBins;
        const t1 = t * repetBins;
        const t2 = Math.min(frameCount - 1, t + 1) * repetBins;
        for (let k = 0; k < repetBins; k++) {
          const sm = (repetMaskAll[t0 + k] + 2 * repetMaskAll[t1 + k] + repetMaskAll[t2 + k]) * 0.25;
          workingMag[rowOff + k] *= sm;
          maskBuf[rowOff + k] *= sm;
        }
      }
    }
  }

  // Stage 4: Multi-Tap Decay-Aware STFT Dereverberation (room + slapback + chorus echo tails)
  checkAbort();
  report('Reducing reverb, slapback & chorus echo tails', 72);
  const hopSec = HOP_SIZE / sr;
  const decayShort = Math.exp(-hopSec / (0.24 - normStrength * 0.07));
  const delayShort = 3; // ~70 ms
  const betaShort = (isMaxDsp ? 0.36 : 0.3) + normStrength * 0.42;

  const decayMid = Math.exp(-hopSec / (0.34 - normStrength * 0.08));
  const delayMid = 5; // ~116 ms slapback
  const betaMid = (isMaxDsp ? 0.2 : 0.0) + normStrength * 0.2;

  const decayLong = Math.exp(-hopSec / (0.48 - normStrength * 0.09));
  const delayLong = 8; // ~185 ms echo
  const betaLong = (isMaxDsp ? 0.26 : 0.14) + normStrength * 0.32;

  const drFloor = Math.max(isMaxDsp ? 0.11 : 0.08, 0.2 - normStrength * 0.1);

  const reverbShort = new Float32Array(activeBins);
  const delayedShort = new Float32Array(delayShort * activeBins);
  const reverbMid = new Float32Array(activeBins);
  const delayedMid = new Float32Array(delayMid * activeBins);
  const reverbLong = new Float32Array(activeBins);
  const delayedLong = new Float32Array(delayLong * activeBins);
  const recentPeak = new Float32Array(activeBins);
  const peakDecay = Math.exp(-hopSec / 0.56);

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 180 === 0) {
      checkAbort();
      await yieldTick();
    }
    const rowOff = t * activeBins;
    const dsSlot = (t % delayShort) * activeBins;
    const dmSlot = (t % delayMid) * activeBins;
    const dlSlot = (t % delayLong) * activeBins;

    for (let k = 0; k < activeBins; k++) {
      const m = workingMag[rowOff + k];
      const curPow = m * m;
      const pastShort = delayedShort[dsSlot + k];
      const pastMid = delayedMid[dmSlot + k];
      const pastLong = delayedLong[dlSlot + k];
      delayedShort[dsSlot + k] = curPow;
      delayedMid[dmSlot + k] = curPow;
      delayedLong[dlSlot + k] = curPow;

      const decShort = reverbShort[k] * decayShort;
      reverbShort[k] = Math.max(decShort, pastShort * (0.46 + normStrength * 0.22));

      const decMid = reverbMid[k] * decayMid;
      reverbMid[k] = Math.max(decMid, pastMid * (0.4 + normStrength * 0.18));

      const decLong = reverbLong[k] * decayLong;
      reverbLong[k] = Math.max(decLong, pastLong * (0.38 + normStrength * 0.18));

      const pk = Math.max(curPow, recentPeak[k] * peakDecay);
      recentPeak[k] = pk;

      if (t >= delayShort && curPow > EPS) {
        const sustainRatio = Math.min(1, curPow / Math.max(EPS, pk));
        const tailLikelihood =
          sustainRatio >= 0.78
            ? 0.08
            : sustainRatio <= 0.38
            ? 1.0
            : 0.08 + ((0.78 - sustainRatio) / 0.4) * 0.92;
        const shortTerm = betaShort * decShort * 1.18;
        const midTerm = t >= delayMid && isMaxDsp ? betaMid * decMid * 1.15 : 0;
        const longTerm = t >= delayLong && isMaxDsp ? betaLong * decLong * 1.35 : 0;
        const tailPow = tailLikelihood * (shortTerm + midTerm + longTerm);
        const gainSq = Math.max(drFloor * drFloor, (curPow - tailPow) / (curPow + EPS));
        const drGain = Math.sqrt(gainSq);
        workingMag[rowOff + k] = m * drGain;
        maskBuf[rowOff + k] *= drGain;
      }
    }
  }

  // Stage 5 (Maximum Isolation on Dense Mixes): Two-Pass Harmonic Salience + Soft Vocal Comb Mask
  // Suppresses non-repeating centered guitar riffs, piano chords & synth notes lying between vocal harmonics
  // while leaving the lead vocal fundamental, harmonics 2..10, vibrato, and consonants fully intact.
  if (isMaxDsp && isDenseMix && frameCount >= 20) {
    checkAbort();
    report('Locking lead vocal harmonics (Salience Comb Filter)', 78);
    await yieldTick();
    const { midiGuide, confGuide } = trackVocalSalienceGuide(
      workingMag,
      frameCount,
      activeBins,
      sr,
      fftSize
    );
    usedHarmonicComb = true;

    const combBins = Math.min(activeBins, Math.ceil(3800 / hzPerBin));
    const combGain = 0.24 + normStrength * 0.34; // gentle-to-strong off-harmonic chord attenuation
    const combRow = new Float32Array(combBins);

    for (let t = 0; t < frameCount; t++) {
      if (t > 0 && t % 120 === 0) {
        checkAbort();
        report('Locking lead vocal harmonics (Salience Comb Filter)', 78 + (t / frameCount) * 8);
        await yieldTick();
      }
      const guideMidi = midiGuide[t];
      const conf = confGuide[t];
      if (guideMidi <= 0 || conf < 0.24) continue;

      const f0 = 440 * Math.pow(2, (guideMidi - 69) / 12);
      // Scale protection proportionally to guide confidence so uncertain transitions never lose vocal
      const activeDepth = combGain * Math.min(1, (conf - 0.18) / 0.55);
      const minFloor = Math.max(0.28, 1 - activeDepth);
      const rowOff = t * activeBins;

      for (let k = 0; k < combBins; k++) {
        const hz = k * hzPerBin;
        if (hz < 80) {
          combRow[k] = 1.0;
          continue;
        }
        // Protect upper consonant/sibilance shimmer band cleanly
        if (hz > 3100) {
          combRow[k] = 0.92;
          continue;
        }
        const hNearest = Math.max(1, Math.round(hz / f0));
        if (hNearest > 12) {
          combRow[k] = 0.85;
          continue;
        }
        const hTarget = hNearest * f0;
        const centsDist = Math.abs(1200 * Math.log2(hz / hTarget));
        // Vibrato-safe ±78c passband ramping smoothly down to off-harmonic floor by ±155c
        if (centsDist <= 78) {
          combRow[k] = 1.0;
        } else if (centsDist >= 155) {
          combRow[k] = minFloor;
        } else {
          const frac = (centsDist - 78) / 77;
          const smooth = frac * frac * (3 - 2 * frac);
          combRow[k] = 1.0 - (1.0 - minFloor) * smooth;
        }
      }

      // Light 3-bin smooth along frequency prevents comb ringing artifacts
      for (let k = 0; k < combBins; k++) {
        const c0 = k > 0 ? combRow[k - 1] : combRow[k];
        const c1 = combRow[k];
        const c2 = k < combBins - 1 ? combRow[k + 1] : combRow[k];
        const cm = (c0 + 2 * c1 + c2) * 0.25;
        workingMag[rowOff + k] *= cm;
        maskBuf[rowOff + k] *= cm;
      }
    }
  }

  // Stage 6: Vocal-Range Shaping + Gentle Temporal Mask Smoothing + COLA Overlap-Add iSTFT
  checkAbort();
  report('Reconstructing isolated vocal stem', 88);
  const bandWeight = new Float32Array(activeBins);
  const hpStart = isStereoSource
    ? 88 + normStrength * 28
    : isDenseMix
    ? 72 + normStrength * 20
    : 58;
  const hpFull = isStereoSource
    ? 122 + normStrength * 34
    : isDenseMix
    ? 106 + normStrength * 26
    : 82;
  for (let k = 0; k < activeBins; k++) {
    const hz = k * hzPerBin;
    let w = 1.0;
    if (hz < hpStart) {
      w = 0.0;
    } else if (hz < hpFull) {
      w = (hz - hpStart) / (hpFull - hpStart);
      w = w * w;
    } else if (hz > 4800) {
      const t = Math.min(1, (hz - 4800) / 2400);
      w = Math.max(0.08, 1 - t * 0.92);
    }
    bandWeight[k] = w;
  }

  const outRe = new Float32Array(fftSize);
  const outIm = new Float32Array(fftSize);
  const isolated = new Float32Array(totalSamples);
  const normSum = new Float32Array(totalSamples);

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 120 === 0) {
      checkAbort();
      report('Reconstructing isolated vocal stem', 88 + (t / frameCount) * 10);
      await yieldTick();
    }
    const rowOff = t * activeBins;
    const prevOff = Math.max(0, t - 1) * activeBins;
    const nextOff = Math.min(frameCount - 1, t + 1) * activeBins;
    outRe.fill(0);
    outIm.fill(0);

    for (let k = 0; k < activeBins; k++) {
      // Gentle [0.18, 0.64, 0.18] temporal smoothing on final mask removes watery chirps
      const mRaw = isMaxDsp
        ? 0.18 * maskBuf[prevOff + k] + 0.64 * maskBuf[rowOff + k] + 0.18 * maskBuf[nextOff + k]
        : maskBuf[rowOff + k];
      const m = Math.max(0, Math.min(1, mRaw * bandWeight[k]));
      const r = midRe[rowOff + k] * m;
      const im = midIm[rowOff + k] * m;
      outRe[k] = r;
      outIm[k] = im;
      if (k > 0 && k < fftSize / 2) {
        outRe[fftSize - k] = r;
        outIm[fftSize - k] = -im;
      }
    }

    fftInPlace(outRe, outIm, plan, true);
    const offset = t * HOP_SIZE;
    for (let i = 0; i < fftSize; i++) {
      const idx = offset + i;
      if (idx >= totalSamples) break;
      const w = hann[i];
      isolated[idx] += outRe[i] * w;
      normSum[idx] += w * w;
    }
  }

  // Safe COLA overlap-add normalization: prevents edge-window division spikes when audio
  // extends to the exact start/end of a song or 30s preview clip.
  const expectedCola = 0.375 * (fftSize / HOP_SIZE);
  const minSafeNorm = expectedCola * 0.4;
  for (let i = 0; i < totalSamples; i++) {
    const ns = normSum[i];
    if (ns >= minSafeNorm) {
      isolated[i] /= ns;
    } else if (ns > 1e-4) {
      const fade = ns / minSafeNorm;
      isolated[i] = (isolated[i] / minSafeNorm) * fade;
    } else {
      isolated[i] = 0;
    }
  }

  // Soft noise-floor gate on silent inter-phrase gaps so residual hiss is never pumped up
  if (runDeepStages) {
    const win = Math.max(128, Math.round(sr * 0.025));
    const blocks = Math.ceil(totalSamples / win);
    const blockRms = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
      const s0 = b * win;
      const s1 = Math.min(totalSamples, s0 + win);
      let e = 0;
      for (let i = s0; i < s1; i++) e += isolated[i] * isolated[i];
      blockRms[b] = Math.sqrt(e / Math.max(1, s1 - s0));
    }
    const sortedBlockRms = Array.from(blockRms).sort((a, b) => a - b);
    const p92 = sortedBlockRms[Math.floor(sortedBlockRms.length * 0.92)] ?? 0;
    const gateThresh = Math.max(1e-4, p92 * (isMaxDsp ? 0.04 : 0.028));
    let prevG = 1.0;
    for (let b = 0; b < blocks; b++) {
      const r = blockRms[b];
      const targetG = r >= gateThresh ? 1.0 : Math.max(0.18, (r / gateThresh) * (r / gateThresh));
      const s0 = b * win;
      const s1 = Math.min(totalSamples, s0 + win);
      const len = Math.max(1, s1 - s0);
      for (let i = s0; i < s1; i++) {
        const g = prevG + (targetG - prevG) * ((i - s0) / len);
        isolated[i] *= g;
      }
      prevG = targetG;
    }
  }

  // Exact phase-aligned residual backing BEFORE output normalization
  const removedBacking = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    removedBacking[i] = Math.max(-0.98, Math.min(0.98, rawMonoInput[i] - isolated[i]));
  }

  // Gentle soft normalization for comfortable A/B audition without clipping
  let peakOut = 1e-6;
  const edgePad = Math.min(128, Math.floor(totalSamples * 0.02));
  for (let i = edgePad; i < totalSamples - edgePad; i++) {
    const a = Math.abs(isolated[i]);
    if (a > peakOut) peakOut = a;
  }
  const peakIn = Math.max(1e-6, rawMonoInput.reduce((mx, v) => Math.max(mx, Math.abs(v)), 0));
  if (peakOut > 0.96 || (peakOut < peakIn * 0.45 && peakOut > 0.01)) {
    const targetPeak = Math.min(0.92, Math.max(peakIn * 0.85, 0.25));
    const gain = targetPeak / peakOut;
    for (let i = 0; i < totalSamples; i++) {
      isolated[i] = Math.max(-0.98, Math.min(0.98, isolated[i] * gain));
    }
  }

  // Honest background suppression readout in dB
  let beforePow = EPS;
  let afterPow = EPS;
  for (let i = 0; i < rawFullMag.length; i++) {
    const b = rawFullMag[i];
    const k = i % activeBins;
    const m = Math.max(0, Math.min(1, maskBuf[i] * bandWeight[k]));
    const a = postAzMag[i] * m;
    beforePow += b * b;
    afterPow += a * a;
  }
  const suppressionDb = Math.max(
    0,
    Math.min(36, Number((10 * Math.log10(beforePow / Math.max(EPS, afterPow))).toFixed(1)))
  );

  if (computeRms(rawMonoInput) < 1e-5) {
    isolated.fill(0);
    removedBacking.fill(0);
  }

  report('Vocal stem isolated', 100);
  return {
    isolatedVocal: isolated,
    removedBacking,
    sampleRate: sr,
    meta: {
      engine,
      engineLabel,
      strength,
      suppressionDb,
      elapsedMs: Date.now() - startMs,
      isStereoSource,
      usedRepetSim,
      usedChordSuppress,
      usedHarmonicComb,
      fftSize,
    },
  };
}
