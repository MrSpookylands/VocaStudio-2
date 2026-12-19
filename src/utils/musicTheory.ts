import type { PitchPoint, VocalNote } from '../types/studio';

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function midiToNoteName(midi: number): string {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const octave = Math.floor(clamped / 12) - 1;
  const name = NOTE_NAMES[clamped % 12];
  return `${name}${octave}`;
}

export function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export function midiToFreq(midi: number, centsOffset = 0): number {
  return 440 * Math.pow(2, (midi - 69 + centsOffset / 100) / 12);
}

export function getTimeSignatureParts(
  timeSignature: '4/4' | '3/4' | '6/8' = '4/4'
): { numer: number; denom: number; beatsPerBar: number } {
  if (timeSignature === '3/4') {
    return { numer: 3, denom: 4, beatsPerBar: 3 };
  }
  if (timeSignature === '6/8') {
    return { numer: 6, denom: 8, beatsPerBar: 3 };
  }
  return { numer: 4, denom: 4, beatsPerBar: 4 };
}

export function formatBeatPosition(
  beat: number,
  timeSignature: '4/4' | '3/4' | '6/8' = '4/4'
): string {
  const { beatsPerBar } = getTimeSignatureParts(timeSignature);
  const safeBeat = Math.max(0, beat);
  const bar = Math.floor(safeBeat / beatsPerBar) + 1;
  const beatInBar = Math.floor(safeBeat % beatsPerBar) + 1;
  const sub = Math.floor((safeBeat - Math.floor(safeBeat)) * 100);
  return `${bar}.${beatInBar}.${String(sub).padStart(2, '0')}`;
}

export function formatSecondsFromBeats(beat: number, bpm: number): string {
  const totalSec = Math.max(0, (beat / Math.max(40, bpm)) * 60);
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const ms = Math.floor((totalSec - Math.floor(totalSec)) * 100);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(2, '0')}`;
}

export function interpolatePitchCents(
  points: PitchPoint[],
  ratio: number
): number {
  if (!points || points.length === 0) return 0;
  const sorted = [...points].sort((a, b) => a.offsetRatio - b.offsetRatio);
  if (ratio <= sorted[0].offsetRatio) return sorted[0].cents;
  if (ratio >= sorted[sorted.length - 1].offsetRatio) {
    return sorted[sorted.length - 1].cents;
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const p1 = sorted[i];
    const p2 = sorted[i + 1];
    if (ratio >= p1.offsetRatio && ratio <= p2.offsetRatio) {
      const span = p2.offsetRatio - p1.offsetRatio || 1;
      const t = (ratio - p1.offsetRatio) / span;
      // Smoothstep easing for natural vocal glide
      const smooth = t * t * (3 - 2 * t);
      return p1.cents + (p2.cents - p1.cents) * smooth;
    }
  }
  return 0;
}

export function evaluateNoteCentsAtRatio(note: VocalNote, ratio: number): number {
  const baseCents = interpolatePitchCents(note.pitchPoints, ratio);
  if (
    note.isBreath ||
    note.vibrato.depthCents <= 0 ||
    ratio < note.vibrato.onsetRatio
  ) {
    return baseCents;
  }

  const vibSpan = Math.max(0.01, 1 - note.vibrato.onsetRatio);
  const vibProgress = (ratio - note.vibrato.onsetRatio) / vibSpan;
  const envelope = Math.min(1, vibProgress * 2.4) * (1 - Math.max(0, vibProgress - 0.85) * 4);
  const cycles = note.durationBeats * 0.55 * note.vibrato.rateHz;
  const vibWave = Math.sin(vibProgress * cycles * Math.PI * 2);
  return baseCents + vibWave * note.vibrato.depthCents * Math.max(0, envelope);
}
