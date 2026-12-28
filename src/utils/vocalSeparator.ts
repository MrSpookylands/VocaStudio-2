/**
 * Multi-stage pure-DSP STFT Vocal Separator.
 * Isolates lead vocals from panned guitars/keys/pads, drums/transients,
 * centered repeating chord/riff accompaniment, and late reverb tails
 * using deterministic signal processing only:
 *   1. Stereo Azimuth Center Soft-Masking (L/R phase coherence + panning symmetry)
 *   2. 2D Median HPSS (Harmonic-Percussive Source Separation)
 *   3. REPET-SIM (Similarity-Based Repeating Pattern Extraction)
 *   4. Adaptive STFT Dereverberation (late tail Wiener suppression)
 *   5. Vocal-Band Harmonic & Formant Soft-Mask + COLA Overlap-Add iSTFT
 */

export type VocalIsolationEngine = 'deep-dsp' | 'fast-dsp' | 'local-stem';

export interface VocalIsolationMeta {
  engine: VocalIsolationEngine;
  engineLabel: string;
  strength: number;
  suppressionDb: number;
  elapsedMs: number;
  isStereoSource: boolean;
  usedRepetSim: boolean;
}

export interface VocalIsolationOptions {
  engine?: VocalIsolationEngine;
  /** 0 (gentle, preserves maximum vocal warmth) to 100 (aggressive background cut). Default: 68. */
  strength?: number;
  onStage?: (stage: string, pct: number) => void;
  shouldAbort?: () => boolean;
}

export interface VocalIsolationResult {
  isolatedVocal: Float32Array;
  sampleRate: number;
  meta: VocalIsolationMeta;
}

export const ISOLATION_SAMPLE_RATE = 22050;
const FFT_SIZE = 2048;
const HALF_BINS = FFT_SIZE / 2 + 1;
const HOP_SIZE = 512; // ~23.2 ms hop, 75% overlap for smooth COLA reconstruction
const EPS = 1e-10;

// Cached FFT twiddle & bit-reversal tables
const bitRevTable = new Uint32Array(FFT_SIZE);
const cosTable = new Float32Array(FFT_SIZE / 2);
const sinTable = new Float32Array(FFT_SIZE / 2);
const hannWindow = new Float32Array(FFT_SIZE);

(function initFftTables() {
  const bits = Math.round(Math.log2(FFT_SIZE));
  for (let i = 0; i < FFT_SIZE; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRevTable[i] = r;
  }
  for (let i = 0; i < FFT_SIZE / 2; i++) {
    const angle = (-2 * Math.PI * i) / FFT_SIZE;
    cosTable[i] = Math.cos(angle);
    sinTable[i] = Math.sin(angle);
  }
  for (let i = 0; i < FFT_SIZE; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }
})();

function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  const n = FFT_SIZE;
  for (let i = 0; i < n; i++) {
    const j = bitRevTable[i];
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
    // Two-pass lowpass anti-aliasing before downsampling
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
  // Also measure high-frequency side ratio via 1st-difference so loud mono kick/bass
  // below ~160 Hz cannot mask wide-panned guitars, keys, hats, or stereo reverb.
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

/**
 * Distinguishes dry monophonic vocals (sparse harmonics in a few log-bands)
 * from dense/polyphonic centered mixes (guitars, synths, keys, drums spanning many bands).
 */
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
  return activeSum / counted >= 0.24;
}

function medianOfBuffer(buf: Float32Array, count: number): number {
  if (count <= 0) return 0;
  if (count === 1) return buf[0];
  // Insertion sort is ultra-fast for small odd kernels (7..15 elements)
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
  numBands = 64
): Float32Array {
  const minHz = 85;
  const maxHz = Math.min(4800, sr * 0.48);
  const hzPerBin = sr / FFT_SIZE;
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
      const val = Math.log1p((sum / Math.max(1, k1 - k0)) * 28);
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
  const engine: VocalIsolationEngine = options.engine === 'fast-dsp' ? 'fast-dsp' : 'deep-dsp';
  const strength = Math.max(0, Math.min(100, options.strength ?? 68));
  const normStrength = strength / 100;
  const report = (stage: string, pct: number) => {
    options.onStage?.(stage, Math.max(0, Math.min(100, Math.round(pct))));
  };
  const checkAbort = () => {
    if (options.shouldAbort?.()) {
      throw new Error('Vocal isolation canceled.');
    }
  };

  report('Preparing stereo spectrogram', 4);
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

  if (totalSamples < FFT_SIZE) {
    return {
      isolatedVocal: rawMonoInput,
      sampleRate: sr,
      meta: {
        engine,
        engineLabel: engine === 'fast-dsp' ? 'Fast DSP' : 'Deep DSP Isolation',
        strength,
        suppressionDb: 0,
        elapsedMs: Date.now() - startMs,
        isStereoSource,
        usedRepetSim: false,
      },
    };
  }

  const frameCount = Math.max(1, Math.floor((totalSamples - FFT_SIZE) / HOP_SIZE) + 1);
  const hzPerBin = sr / FFT_SIZE;
  // Cover full singing fundamental + upper vocal harmonics cleanly (0..6200 Hz)
  const activeBins = Math.min(HALF_BINS, Math.ceil(6200 / hzPerBin));

  // Complex spectrum of the center (Mid) signal, retained for clean phase reconstruction
  const midRe = new Float32Array(frameCount * activeBins);
  const midIm = new Float32Array(frameCount * activeBins);
  const postAzMag = new Float32Array(frameCount * activeBins);
  const rawFullMag = new Float32Array(frameCount * activeBins);
  const maskBuf = new Float32Array(frameCount * activeBins);

  const reL = new Float32Array(FFT_SIZE);
  const imL = new Float32Array(FFT_SIZE);
  const reR = new Float32Array(FFT_SIZE);
  const imR = new Float32Array(FFT_SIZE);

  // Stage 1: STFT + Stereo Azimuth Center Soft-Masking
  report(
    isStereoSource
      ? 'Suppressing panned guitars & stereo keys (Azimuth)'
      : 'Computing high-resolution STFT spectrogram',
    12
  );
  const azExp = 0.8 + normStrength * 1.55; // 0.8 (gentle) to 2.35 (aggressive)
  const azFloor = isStereoSource ? Math.max(0.02, 0.14 - normStrength * 0.11) : 1.0;

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 120 === 0) {
      checkAbort();
      report(
        isStereoSource
          ? 'Suppressing panned guitars & stereo keys (Azimuth)'
          : 'Computing high-resolution STFT spectrogram',
        12 + (t / frameCount) * 18
      );
      await yieldTick();
    }
    const offset = t * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = offset + i;
      const w = hannWindow[i];
      reL[i] = idx < totalSamples ? left[idx] * w : 0;
      imL[i] = 0;
    }
    fftInPlace(reL, imL, false);

    if (isStereoSource && right) {
      for (let i = 0; i < FFT_SIZE; i++) {
        const idx = offset + i;
        const w = hannWindow[i];
        reR[i] = idx < totalSamples ? right[idx] * w : 0;
        imR[i] = 0;
      }
      fftInPlace(reR, imR, false);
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

        const mMag = Math.hypot(mr, mi);
        const sMag = Math.hypot(srVal, siVal);
        const denom = lr * lr + li * li + rr * rr + ri * ri + EPS;
        const crossReal = lr * rr + li * ri;
        // Phase-coherent center similarity: 1 = dead center, <= 0 = hard-panned/out-of-phase reverb
        const coh = Math.max(0, (2 * crossReal) / denom);
        const midRatio = mMag / (mMag + sMag + EPS);
        const centerScore = Math.max(0, Math.min(1, 0.58 * coh + 0.42 * midRatio));
        const azMask = Math.max(azFloor, Math.pow(centerScore, azExp));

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

  // Stage 2: 2D Median HPSS (separates drums, kicks, snares, hats from harmonic vocals)
  const workingMag = new Float32Array(postAzMag);
  const runDeepStages = engine === 'deep-dsp' && frameCount >= 8;

  if (runDeepStages) {
    checkAbort();
    report('Removing drums & percussive transients (HPSS)', 34);
    const hKernel = 11; // ~255 ms time median preserves rapid sung notes while erasing drum bursts
    const pKernel = 13; // ~140 Hz frequency median detects broadband percussive hits
    const hHalf = hKernel >> 1;
    const pHalf = pKernel >> 1;
    const scratch = new Float32Array(Math.max(hKernel, pKernel));
    const harmMag = new Float32Array(frameCount * activeBins);
    const percMag = new Float32Array(frameCount * activeBins);
    const percBias = 0.8 + normStrength * 0.65; // Stronger cuts more snare/hat bleed

    // Horizontal median (harmonic)
    for (let k = 0; k < activeBins; k++) {
      if (k > 0 && k % 96 === 0) {
        checkAbort();
        report('Removing drums & percussive transients (HPSS)', 34 + (k / activeBins) * 10);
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

    // Vertical median (percussive) + Wiener soft mask
    for (let t = 0; t < frameCount; t++) {
      if (t > 0 && t % 120 === 0) {
        checkAbort();
        report('Removing drums & percussive transients (HPSS)', 44 + (t / frameCount) * 8);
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
        const pVal = medianOfBuffer(scratch, count) * percBias;
        const hVal = harmMag[rowOff + k];
        percMag[rowOff + k] = pVal;
        const hPow = hVal * hVal;
        const pPow = pVal * pVal;
        const hMask = Math.max(0.06, hPow / (hPow + pPow + EPS));
        workingMag[rowOff + k] *= hMask;
        maskBuf[rowOff + k] *= hMask;
      }
    }
  }

  // Stage 3: REPET-SIM (Similarity-Based Repeating Pattern Extraction)
  // Cancels repeating centered guitars, synths, keys, and basslines while leaving
  // the changing vocal melody & lyrics untouched. Runs on stereo mixes AND on dense
  // centered mixes (detected via log-band occupancy) while skipping dry mono acapella.
  const minFramesForRepet = Math.ceil((3.2 * sr) / HOP_SIZE);
  const numBands = 64;
  const features =
    runDeepStages && frameCount >= 12
      ? buildLogBandMatrix(workingMag, frameCount, activeBins, sr, numBands)
      : null;
  const isDenseMix =
    isStereoSource || (features ? detectDenseAccompaniment(features, frameCount, numBands) : false);
  let usedRepetSim = false;
  if (runDeepStages && features && frameCount >= minFramesForRepet && isDenseMix) {
    checkAbort();
    report('Subtracting repeating guitars, synths & keys (REPET-SIM)', 54);
    usedRepetSim = true;

    const minSepFrames = Math.max(24, Math.round((1.5 * sr) / HOP_SIZE));
    const maxK = Math.min(7, Math.max(3, Math.floor(frameCount / 60)));
    // Subsample candidate search slightly on very long tracks (> 45s) to stay comfortably within 30–90s
    const candStep = frameCount > 1800 ? 3 : frameCount > 1000 ? 2 : 1;

    const repetGain = (isStereoSource ? 0.45 : 0.4) + normStrength * 0.72; // 0.40..1.17
    const repetFloor = Math.max(isStereoSource ? 0.06 : 0.11, 0.22 - normStrength * 0.14);
    const medScratch = new Float32Array(maxK);
    const repetMaskRow = new Float32Array(activeBins);
    const topSims = new Float32Array(maxK);
    const topIdxs = new Int32Array(maxK);

    // Apply REPET-SIM across vocal + accompaniment range (<= 4800 Hz)
    const repetBins = Math.min(activeBins, Math.ceil(4800 / hzPerBin));
    const simStride = 1; // Evaluate every frame for smooth, wobble-free vocal extraction

    for (let t = 0; t < frameCount; t += simStride) {
      if (t > 0 && t % 80 === 0) {
        checkAbort();
        report('Subtracting repeating guitars, synths & keys (REPET-SIM)', 54 + (t / frameCount) * 20);
        await yieldTick();
      }

      // Find top K non-adjacent similar frames
      let found = 0;
      for (let m = 0; m < maxK; m++) {
        topSims[m] = -1;
        topIdxs[m] = -1;
      }
      const fOff = t * numBands;
      for (let c = 0; c < frameCount; c += candStep) {
        if (Math.abs(c - t) < minSepFrames) continue;
        const cOff = c * numBands;
        let dot = 0;
        for (let b = 0; b < numBands; b++) {
          dot += features[fOff + b] * features[cOff + b];
        }
        // Maintain top K
        if (found < maxK || dot > topSims[maxK - 1]) {
          let insertPos = found < maxK ? found : maxK - 1;
          while (insertPos > 0 && topSims[insertPos - 1] < dot) {
            if (insertPos < maxK) {
              topSims[insertPos] = topSims[insertPos - 1];
              topIdxs[insertPos] = topIdxs[insertPos - 1];
            }
            insertPos--;
          }
          topSims[insertPos] = dot;
          topIdxs[insertPos] = c;
          if (found < maxK) found++;
        }
      }

      const rowOff = t * activeBins;
      if (found < 2) continue;

      // Only trust similarity strongly when true repeating background exists
      const avgSim =
        topSims.slice(0, found).reduce((a, b) => a + Math.max(0, b), 0) / found;
      const simConfidence = avgSim < 0.45 ? 0.35 : Math.min(1, (avgSim - 0.3) / 0.55);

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
        const sub = repetGain * simConfidence * Math.pow(ratio, 1.35);
        repetMaskRow[k] = Math.max(repetFloor, Math.min(1, 1 - sub));
      }

      // Light 3-bin smoothing along frequency avoids harsh musical-noise chirps
      for (let k = 0; k < repetBins; k++) {
        const m0 = k > 0 ? repetMaskRow[k - 1] : repetMaskRow[k];
        const m1 = repetMaskRow[k];
        const m2 = k < repetBins - 1 ? repetMaskRow[k + 1] : repetMaskRow[k];
        const smoothed = (m0 + 2 * m1 + m2) * 0.25;
        workingMag[rowOff + k] *= smoothed;
        maskBuf[rowOff + k] *= smoothed;
      }
    }
  }

  // Stage 4: Adaptive STFT Dereverberation (late echo / hall tail suppression)
  checkAbort();
  report('Reducing reverb & echo tails', 78);
  const hopSec = HOP_SIZE / sr;
  const decayPerFrame = Math.exp(-hopSec / (0.24 - normStrength * 0.08)); // ~160..240 ms room decay
  const delayFrames = 3; // ~70 ms early-reflection guard so dry vocal attacks remain crisp
  const betaTail = 0.36 + normStrength * 0.66; // Wiener tail subtraction strength
  const drFloor = Math.max(0.04, 0.18 - normStrength * 0.13);

  const reverbEnergy = new Float32Array(activeBins);
  const delayedPow = new Float32Array(delayFrames * activeBins);

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 200 === 0) {
      checkAbort();
      await yieldTick();
    }
    const rowOff = t * activeBins;
    const dSlot = (t % delayFrames) * activeBins;

    for (let k = 0; k < activeBins; k++) {
      const m = workingMag[rowOff + k];
      const curPow = m * m;
      const pastPow = delayedPow[dSlot + k];
      delayedPow[dSlot + k] = curPow;

      const decayed = reverbEnergy[k] * decayPerFrame;
      // Late tail follows decaying past energy (never immediately chases a brand-new vocal onset)
      const nextRev = Math.max(decayed, pastPow * (0.5 + normStrength * 0.25));
      reverbEnergy[k] = nextRev;

      if (t >= delayFrames && curPow > EPS) {
        const gainSq = Math.max(drFloor * drFloor, (curPow - betaTail * decayed) / (curPow + EPS));
        const drGain = Math.sqrt(gainSq);
        workingMag[rowOff + k] = m * drGain;
        maskBuf[rowOff + k] *= drGain;
      }
    }
  }

  // Stage 5: Vocal-Range & Harmonic Band Soft-Mask + COLA Overlap-Add iSTFT
  checkAbort();
  report('Reconstructing isolated vocal stem', 88);
  const bandWeight = new Float32Array(activeBins);
  // Suppress kick/bass bleed firmly on stereo & dense mixes while preserving full baritone A2 on dry mono vocals
  const hpStart = isStereoSource
    ? 112 + normStrength * 38
    : isDenseMix
    ? 92 + normStrength * 34
    : 62;
  const hpFull = isStereoSource
    ? 168 + normStrength * 48
    : isDenseMix
    ? 142 + normStrength * 44
    : 90;
  for (let k = 0; k < activeBins; k++) {
    const hz = k * hzPerBin;
    let w = 1.0;
    if (hz < hpStart) {
      w = 0.0;
    } else if (hz < hpFull) {
      w = (hz - hpStart) / (hpFull - hpStart);
      w = w * w;
    } else if (hz > 4200) {
      const t = Math.min(1, (hz - 4200) / 1800);
      w = Math.max(0.08, 1 - t * 0.92);
    }
    bandWeight[k] = w;
  }

  const outRe = new Float32Array(FFT_SIZE);
  const outIm = new Float32Array(FFT_SIZE);
  const isolated = new Float32Array(totalSamples);
  const normSum = new Float32Array(totalSamples);

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 160 === 0) {
      checkAbort();
      report('Reconstructing isolated vocal stem', 88 + (t / frameCount) * 10);
      await yieldTick();
    }
    const rowOff = t * activeBins;
    outRe.fill(0);
    outIm.fill(0);

    for (let k = 0; k < activeBins; k++) {
      const m = Math.max(0, Math.min(1, maskBuf[rowOff + k] * bandWeight[k]));
      const r = midRe[rowOff + k] * m;
      const im = midIm[rowOff + k] * m;
      outRe[k] = r;
      outIm[k] = im;
      if (k > 0 && k < FFT_SIZE / 2) {
        outRe[FFT_SIZE - k] = r;
        outIm[FFT_SIZE - k] = -im;
      }
    }

    fftInPlace(outRe, outIm, true);
    const offset = t * HOP_SIZE;
    for (let i = 0; i < FFT_SIZE; i++) {
      const idx = offset + i;
      if (idx >= totalSamples) break;
      const w = hannWindow[i];
      isolated[idx] += outRe[i] * w;
      normSum[idx] += w * w;
    }
  }

  for (let i = 0; i < totalSamples; i++) {
    if (normSum[i] > 1e-6) {
      isolated[i] /= normSum[i];
    }
  }

  // Gentle soft normalization to keep isolated stem comfortable for A/B audition without clipping
  let peakOut = 1e-6;
  for (let i = 0; i < totalSamples; i++) {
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

  // Estimate honest background suppression in dB using removed vs retained spectral energy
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

  // Also ensure mono silence stays zeroed
  if (computeRms(rawMonoInput) < 1e-5) {
    isolated.fill(0);
  }

  report('Vocal stem isolated', 100);
  return {
    isolatedVocal: isolated,
    sampleRate: sr,
    meta: {
      engine,
      engineLabel: engine === 'fast-dsp' ? 'Fast DSP' : 'Deep DSP Isolation',
      strength,
      suppressionDb,
      elapsedMs: Date.now() - startMs,
      isStereoSource,
      usedRepetSim,
    },
  };
}
