import {
  separateVocalFromMix,
  type VocalIsolationEngine,
} from '../utils/vocalSeparator';

interface WorkerRequest {
  id: number;
  leftBuffer: ArrayBuffer;
  rightBuffer: ArrayBuffer | null;
  sampleRate: number;
  engine: VocalIsolationEngine;
  strength: number;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const { id, leftBuffer, rightBuffer, sampleRate, engine, strength } = event.data;
  try {
    const left = new Float32Array(leftBuffer);
    const right = rightBuffer ? new Float32Array(rightBuffer) : null;
    const result = await separateVocalFromMix(left, right, sampleRate, {
      engine,
      strength,
      onStage: (stage, pct) => {
        self.postMessage({ type: 'progress', id, stage, pct });
      },
    });
    const outBuffer = result.isolatedVocal.buffer.slice(
      result.isolatedVocal.byteOffset,
      result.isolatedVocal.byteOffset + result.isolatedVocal.byteLength
    ) as ArrayBuffer;
    const backingBuffer = result.removedBacking
      ? (result.removedBacking.buffer.slice(
          result.removedBacking.byteOffset,
          result.removedBacking.byteOffset + result.removedBacking.byteLength
        ) as ArrayBuffer)
      : null;
    const transfer: Transferable[] = backingBuffer ? [outBuffer, backingBuffer] : [outBuffer];
    (self as unknown as Worker).postMessage(
      {
        type: 'done',
        id,
        isolatedBuffer: outBuffer,
        removedBackingBuffer: backingBuffer,
        sampleRate: result.sampleRate,
        meta: result.meta,
      },
      transfer
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: err instanceof Error ? err.message : 'Vocal separation failed.',
    });
  }
};
