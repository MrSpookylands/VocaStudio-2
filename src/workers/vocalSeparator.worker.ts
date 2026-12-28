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
    (self as unknown as Worker).postMessage(
      {
        type: 'done',
        id,
        isolatedBuffer: outBuffer,
        sampleRate: result.sampleRate,
        meta: result.meta,
      },
      [outBuffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'error',
      id,
      error: err instanceof Error ? err.message : 'Vocal separation failed.',
    });
  }
};
