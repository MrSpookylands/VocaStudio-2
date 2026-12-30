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
}

export interface VocalIsolationOptions {
  engine?: VocalIsolationEngine;
  /** 0 (gentle, preserves maximum vocal warmth) to 100 (aggressive background cut). Default: 72. */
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
  const engine: VocalIsolationEngine =
    options.engine === 'fast-dsp'
      ? 'fast-dsp'
      : options.engine === 'max-dsp'
      ? 'max-dsp'
      : 'deep-dsp';
  const isMaxDsp = engine === 'max-dsp';
  const engineLabel =
    engine === 'max-dsp'
      ? 'Maximum Isolation'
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
  const azExp = (isMaxDsp ? 1.1 : 0.85) + normStrength * (isMaxDsp ? 1.85 : 1.55);
  const azFloor = isStereoSource
    ? Math.max(isMaxDsp ? 0.012 : 0.02, (isMaxDsp ? 0.1 : 0.14) - normStrength * 0.11)
    : 1.0;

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
  const runDeepStages = (engine === 'deep-dsp' || engine === 'max-dsp') && frameCount >= 8;
  let usedChordSuppress = false;

  if (runDeepStages) {
    checkAbort();
    report('Removing drums & percussive transients (HPSS)', 32);
    // Slightly tighter time median preserves rapid sung runs and wide vibrato while removing bursts
    const hKernel = isMaxDsp ? 7 : 11;
    const pKernel = isMaxDsp ? 15 : 13;
    const hHalf = hKernel >> 1;
    const pHalf = pKernel >> 1;
    const scratch = new Float32Array(Math.max(hKernel, pKernel));
    const harmMag = new Float32Array(frameCount * activeBins);
    const percMag = new Float32Array(frameCount * activeBins);
    const percBias = (isMaxDsp ? 0.92 : 0.8) + normStrength * 0.72;

    // Horizontal median (harmonic)
    for (let k = 0; k < activeBins; k++) {
      if (k > 0 && k % 96 === 0) {
        checkAbort();
        report('Removing drums & percussive transients (HPSS)', 32 + (k / activeBins) * 8);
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
        report('Removing drums & percussive transients (HPSS)', 40 + (t / frameCount) * 7);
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
        const hMask = Math.max(isMaxDsp ? 0.035 : 0.06, hPow / (hPow + pPow + EPS));
        workingMag[rowOff + k] *= hMask;
        maskBuf[rowOff + k] *= hMask;
      }
    }

    // Stage 2b (Maximum Isolation): Long-horizon steady-chord bed attenuation.
    // Sustained guitars/pads/organs stay locked at identical bins across ~900ms+ with dense
    // adjacent chord energy, while lead vocal melodies change notes or show sharp sparse peaks.
    if (isMaxDsp && frameCount >= 44) {
      checkAbort();
      report('Suppressing steady synth pads & chord beds', 48);
      usedChordSuppress = true;
      const longKernel = 41; // ~950 ms steady-chord tracker (preserves held 0.5–0.9s vocal notes)
      const longHalf = longKernel >> 1;
      const longScratch = new Float32Array(longKernel);
      const chordBins = Math.min(activeBins, Math.ceil(3600 / hzPerBin));
      const chordGain = 0.26 + normStrength * 0.36;

      for (let k = 0; k < chordBins; k++) {
        const hz = k * hzPerBin;
        if (hz < 95) continue;
        if (k > 0 && k % 80 === 0) {
          checkAbort();
          report('Suppressing steady synth pads & chord beds', 48 + (k / chordBins) * 6);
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
          if (droneRatio > 0.68) {
            // Protect sharp isolated vocal harmonics vs flatter chord clusters
            const prevBin = k > 0 ? workingMag[t * activeBins + (k - 1)] : 0;
            const nextBin = k < chordBins - 1 ? workingMag[t * activeBins + (k + 1)] : 0;
            const spectralMod = Math.abs(cur - 0.5 * (prevBin + nextBin)) / (cur + EPS);
            const modProtection = Math.max(0.28, Math.min(1, 1 - spectralMod * 0.72));
            const bandScale = hz < 1400 ? 1.0 : 0.65;
            const cut = chordGain * bandScale * modProtection * Math.pow((droneRatio - 0.62) / 0.38, 1.45);
            const cMask = Math.max(0.32, Math.min(1, 1 - cut));
            workingMag[t * activeBins + k] *= cMask;
            maskBuf[t * activeBins + k] *= cMask;
          }
        }
      }
    }
  }

  // Stage 3: Preview-Safe REPET-SIM (Similarity-Based Repeating Pattern Extraction)
  // Cancels repeating centered guitars, synths, keys, and basslines while guarding
  // repeated chorus vocal lines from self-cancellation on 30-second streaming previews.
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
    report('Subtracting repeating guitars, synths & keys (REPET-SIM)', 55);
    usedRepetSim = true;

    const minSepFrames = Math.max(28, Math.round(((isMaxDsp ? 2.2 : 1.6) * sr) / HOP_SIZE));
    const maxK = Math.min(isMaxDsp ? 11 : 7, Math.max(3, Math.floor(frameCount / 55)));
    const candStep = isMaxDsp
      ? frameCount > 2400 ? 2 : 1
      : frameCount > 1800 ? 3 : frameCount > 1000 ? 2 : 1;

    const repetGain = (isStereoSource ? (isMaxDsp ? 0.58 : 0.48) : 0.42) + normStrength * (isMaxDsp ? 0.8 : 0.7);
    const repetFloor = Math.max(isStereoSource ? (isMaxDsp ? 0.04 : 0.06) : 0.11, 0.22 - normStrength * 0.15);
    const medScratch = new Float32Array(maxK);
    const repetMaskRow = new Float32Array(activeBins);
    const topSims = new Float32Array(maxK);
    const topIdxs = new Int32Array(maxK);

    // Apply REPET-SIM across vocal + accompaniment range (<= 4800 Hz)
    const repetBins = Math.min(activeBins, Math.ceil(4800 / hzPerBin));
    const vocalLoBin = Math.max(1, Math.floor(260 / hzPerBin));
    const vocalHiBin = Math.min(repetBins - 1, Math.ceil(3200 / hzPerBin));

    for (let t = 0; t < frameCount; t++) {
      if (t > 0 && t % 80 === 0) {
        checkAbort();
        report('Subtracting repeating guitars, synths & keys (REPET-SIM)', 55 + (t / frameCount) * 20);
        await yieldTick();
      }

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

      let simSum = 0;
      for (let m = 0; m < found; m++) simSum += Math.max(0, topSims[m]);
      const avgSim = simSum / found;
      // Preview-safe gate: avoid erasing lead hooks when similarity is weak
      const simConfidence = avgSim < 0.5 ? 0.2 : Math.min(1, (avgSim - 0.36) / 0.52);

      // Vocal crest factor guard: dry lead vocal harmonics create sharp sparse peaks vs flat accompaniment noise
      let vSum = EPS;
      let vPeak = 0;
      for (let k = vocalLoBin; k <= vocalHiBin; k++) {
        const v = workingMag[rowOff + k];
        vSum += v;
        if (v > vPeak) vPeak = v;
      }
      const vMean = vSum / Math.max(1, vocalHiBin - vocalLoBin + 1);
      const crest = vPeak / Math.max(EPS, vMean);
      const peakProtect = crest > 6.5 ? 0.72 : 1.0;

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
        const sub = repetGain * simConfidence * peakProtect * Math.pow(ratio, 1.32);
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

  // Stage 4: Decay-Aware Multi-Tap STFT Dereverberation (short room + long chorus delay/echo tails)
  // Distinguishes true decaying reverb/echo tails (falling below recent energy) from held dry
  // vocal notes (sustaining near steady amplitude) so sustained notes never self-cancel.
  checkAbort();
  report('Reducing reverb & chorus echo tails', 77);
  const hopSec = HOP_SIZE / sr;
  const decayShort = Math.exp(-hopSec / (0.24 - normStrength * 0.07)); // ~170..240 ms room tail
  const delayShort = 3; // ~70 ms guard keeps dry attacks crisp
  const betaShort = (isMaxDsp ? 0.34 : 0.3) + normStrength * 0.42;

  const decayLong = Math.exp(-hopSec / (0.46 - normStrength * 0.09)); // ~370..460 ms chorus delay/echo
  const delayLong = 8; // ~185 ms echo guard
  const betaLong = (isMaxDsp ? 0.24 : 0.14) + normStrength * 0.32;

  const drFloor = Math.max(isMaxDsp ? 0.05 : 0.06, 0.18 - normStrength * 0.11);

  const reverbShort = new Float32Array(activeBins);
  const delayedShort = new Float32Array(delayShort * activeBins);
  const reverbLong = new Float32Array(activeBins);
  const delayedLong = new Float32Array(delayLong * activeBins);
  const recentPeak = new Float32Array(activeBins);
  const peakDecay = Math.exp(-hopSec / 0.55);

  for (let t = 0; t < frameCount; t++) {
    if (t > 0 && t % 200 === 0) {
      checkAbort();
      await yieldTick();
    }
    const rowOff = t * activeBins;
    const dsSlot = (t % delayShort) * activeBins;
    const dlSlot = (t % delayLong) * activeBins;

    for (let k = 0; k < activeBins; k++) {
      const m = workingMag[rowOff + k];
      const curPow = m * m;
      const pastShort = delayedShort[dsSlot + k];
      const pastLong = delayedLong[dlSlot + k];
      delayedShort[dsSlot + k] = curPow;
      delayedLong[dlSlot + k] = curPow;

      const decShort = reverbShort[k] * decayShort;
      reverbShort[k] = Math.max(decShort, pastShort * (0.46 + normStrength * 0.22));

      const decLong = reverbLong[k] * decayLong;
      reverbLong[k] = Math.max(decLong, pastLong * (0.38 + normStrength * 0.18));

      const pk = Math.max(curPow, recentPeak[k] * peakDecay);
      recentPeak[k] = pk;

      if (t >= delayShort && curPow > EPS) {
        // Decay factor: ~0.08 when actively sustaining at peak level (dry held note),
        // ramping cleanly to 1.0 when energy drops below ~70% of recent peak (reverb/echo tail).
        const sustainRatio = Math.min(1, curPow / Math.max(EPS, pk));
        const tailLikelihood =
          sustainRatio >= 0.84
            ? 0.08
            : sustainRatio <= 0.56
            ? 1.0
            : 0.08 + ((0.84 - sustainRatio) / 0.28) * 0.92;
        const shortTerm = betaShort * decShort * 1.18;
        const longTerm = t >= delayLong && isMaxDsp ? betaLong * decLong * 1.35 : 0;
        const tailPow = tailLikelihood * (shortTerm + longTerm);
        const gainSq = Math.max(drFloor * drFloor, (curPow - tailPow) / (curPow + EPS));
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
  // Keep full baritone/alto fundamentals (E2–A3) intact instead of cutting into vocal range,
  // while still eliminating sub-bass kick/808 rumble below ~78–108 Hz.
  const hpStart = isStereoSource
    ? 74 + normStrength * 26
    : isDenseMix
    ? 68 + normStrength * 22
    : 58;
  const hpFull = isStereoSource
    ? 112 + normStrength * 34
    : isDenseMix
    ? 102 + normStrength * 28
    : 82;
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
    const gateThresh = Math.max(1e-4, p92 * (isMaxDsp ? 0.075 : 0.045));
    let prevG = 1.0;
    for (let b = 0; b < blocks; b++) {
      const r = blockRms[b];
      const targetG = r >= gateThresh ? 1.0 : Math.max(0.08, (r / gateThresh) * (r / gateThresh));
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

  // Compute exact phase-aligned residual backing BEFORE any output normalization
  const removedBacking = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    removedBacking[i] = Math.max(-0.98, Math.min(0.98, rawMonoInput[i] - isolated[i]));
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
    },
  };
}
