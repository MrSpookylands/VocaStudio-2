import {
  separateVocalFromMix,
  type VocalIsolationEngine,
  type VocalIsolationMeta,
  type VocalIsolationResult,
} from './vocalSeparator';

export interface RunVocalIsolationOptions {
  engine: VocalIsolationEngine;
  strength: number;
  signal?: AbortSignal;
  onStage?: (stage: string, pct: number) => void;
}

/**
 * Runs multi-stage STFT vocal separation inside a dedicated Web Worker so the
 * VocaStudio UI stays responsive during 30–90s Deep DSP isolation runs.
 * Terminates the worker immediately when the AbortSignal fires.
 */
export async function runVocalIsolationInWorker(
  leftInput: Float32Array,
  rightInput: Float32Array | null,
  sampleRate: number,
  options: RunVocalIsolationOptions
): Promise<VocalIsolationResult> {
  if (options.signal?.aborted) {
    throw new Error('Vocal isolation canceled.');
  }

  if (typeof Worker === 'undefined') {
    return await separateVocalFromMix(leftInput, rightInput, sampleRate, {
      engine: options.engine,
      strength: options.strength,
      onStage: options.onStage,
      shouldAbort: () => Boolean(options.signal?.aborted),
    });
  }

  return await new Promise<VocalIsolationResult>((resolve, reject) => {
    const worker = new Worker(
      new URL('../workers/vocalSeparator.worker.ts', import.meta.url),
      { type: 'module' }
    );
    const jobId = Date.now() + Math.floor(Math.random() * 10000);
    let settled = false;

    const cleanup = () => {
      if (options.signal) {
        options.signal.removeEventListener('abort', handleAbort);
      }
      worker.terminate();
    };

    const handleAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Vocal isolation canceled.'));
    };

    if (options.signal) {
      options.signal.addEventListener('abort', handleAbort, { once: true });
    }

    worker.onmessage = (
      ev: MessageEvent<
        | { type: 'progress'; id: number; stage: string; pct: number }
        | {
            type: 'done';
            id: number;
            isolatedBuffer: ArrayBuffer;
            removedBackingBuffer?: ArrayBuffer | null;
            sampleRate: number;
            meta: VocalIsolationMeta;
          }
        | { type: 'error'; id: number; error: string }
      >
    ) => {
      const msg = ev.data;
      if (!msg || msg.id !== jobId) return;
      if (msg.type === 'progress') {
        options.onStage?.(msg.stage, msg.pct);
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();
      if (msg.type === 'done') {
        resolve({
          isolatedVocal: new Float32Array(msg.isolatedBuffer),
          removedBacking: msg.removedBackingBuffer
            ? new Float32Array(msg.removedBackingBuffer)
            : undefined,
          sampleRate: msg.sampleRate,
          meta: msg.meta,
        });
      } else {
        reject(new Error(msg.error || 'Vocal separation failed.'));
      }
    };

    worker.onerror = (ev) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(ev.message || 'Vocal isolation worker encountered an error.'));
    };

    const leftCopy = leftInput.slice().buffer;
    const rightCopy = rightInput ? rightInput.slice().buffer : null;
    const transfer: Transferable[] = rightCopy ? [leftCopy, rightCopy] : [leftCopy];
    worker.postMessage(
      {
        id: jobId,
        leftBuffer: leftCopy,
        rightBuffer: rightCopy,
        sampleRate,
        engine: options.engine,
        strength: options.strength,
      },
      transfer
    );
  });
}
