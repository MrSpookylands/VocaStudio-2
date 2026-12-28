import type {
  ArrangementProject,
  AutomationLane,
  BreathRule,
  LanguageMode,
  LrcTimedLine,
  MelodyContour,
  MidiGuideNote,
  OpenUtauMode,
  PitchPoint,
  RhythmicDensity,
  SynthEngine,
  TimeSignature,
  TuningRecommendation,
  VocalNote,
  VocalStyle,
} from '../types/studio';
import { SYNTH_PROFILES } from '../data/synthProfiles';
import { foldPitchToRange, resolveVoicebank } from '../data/voicebanks';
import { bakePitchCurveCentsFromNotes, getTimeSignatureParts } from './musicTheory';
import { getPhoneticTargetSpec, tokenizeLyricsForTarget } from './phonetics';
import { recalibrateProjectForTarget } from './recalibrate';
import type { ExtractedPitchNote } from './yinPitchTracker';
import {
  alignLineTokensToPitchNotes,
  findBestLrcWindowForPreview,
} from './previewAligner';

export interface MatchedWindowInfo {
  startSec: number;
  endSec: number;
  lineCount: number;
  totalLines?: number;
  exactLines?: number;
  adaptedLines?: number;
  isExcerpt: boolean;
  longestNoteBeats: number;
  score: number;
}

interface SyllableToken {
  lyric: string;
  phoneme: string;
  language: 'en' | 'jp';
  sourceWord: string;
  lineIndex: number;
  isLineStart: boolean;
  isLineEnd: boolean;
  onsetOffsetMs: number;
  isStressed: boolean;
}

export interface PlacementOptions {
  lyrics: string;
  languageMode: LanguageMode;
  bpm: number;
  timeSignature: TimeSignature;
  musicalKey: string;
  vocalStyle: VocalStyle;
  engine: SynthEngine;
  voicebankId?: string;
  openUtauMode?: OpenUtauMode;
  melodyContour?: MelodyContour;
  rhythmicDensity?: RhythmicDensity;
  breathRule?: BreathRule;
  midiGuideNotes?: MidiGuideNote[] | null;
  lrcLines?: LrcTimedLine[] | null;
  extractedPitchNotes?: ExtractedPitchNote[] | null;
  preserveExtractedPitches?: boolean;
  previewDurationSec?: number;
}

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

function buildVoicebankScalePitches(
  musicalKey: string,
  minMidi: number,
  maxMidi: number
): number[] {
  const [rootStr = 'C', modeStr = 'Major'] = musicalKey.split(/\s+/);
  const rootPc = KEY_ROOT_OFFSETS[rootStr] ?? 0;
  const intervals = modeStr.toLowerCase().includes('minor')
    ? [0, 2, 3, 5, 7, 8, 10]
    : [0, 2, 4, 5, 7, 9, 11];

  const pitches: number[] = [];
  for (let m = minMidi; m <= maxMidi; m++) {
    const rel = (((m - rootPc) % 12) + 12) % 12;
    if (intervals.includes(rel)) {
      pitches.push(m);
    }
  }
  if (pitches.length === 0) {
    for (let m = minMidi; m <= maxMidi; m += 2) pitches.push(m);
  }
  return pitches;
}

function pickContourDegreeIndex(
  contour: MelodyContour,
  progress: number,
  lineIndex: number,
  scaleLen: number,
  isLineEnd: boolean,
  isStressed: boolean
): number {
  const mid = Math.floor(scaleLen * 0.45);
  const low = Math.max(0, Math.floor(scaleLen * 0.22));
  const high = Math.min(scaleLen - 1, Math.floor(scaleLen * 0.78));

  if (contour === 'steady') {
    const anchor = Math.min(scaleLen - 1, mid);
    const stressLift = isStressed && !isLineEnd ? 1 : 0;
    return isLineEnd
      ? anchor
      : Math.min(scaleLen - 1, anchor + (progress > 0.45 && progress < 0.85 ? stressLift : 0));
  }

  if (contour === 'ascending') {
    const lineLift = lineIndex % 3;
    const raw = low + Math.round(progress * (high - low)) + lineLift;
    return Math.min(scaleLen - 1, Math.max(0, raw));
  }

  if (contour === 'stepwise') {
    const wave = Math.sin(progress * Math.PI + (lineIndex % 2) * 0.55);
    const span = Math.max(2, Math.floor((high - low) * 0.58));
    const stressBump = isStressed ? 1 : 0;
    const idx = mid + Math.round(wave * span * 0.58) + stressBump;
    return Math.min(scaleLen - 1, Math.max(0, idx));
  }

  if (contour === 'syncopated') {
    const pattern = [0, 2, 4, 2, 3, 5, 4, 2];
    const step = Math.floor(progress * (pattern.length - 1));
    const offset = pattern[step] ?? 0;
    const base = Math.max(0, low + (lineIndex % 2));
    return Math.min(scaleLen - 1, base + offset);
  }

  const archWave = Math.sin(progress * Math.PI);
  const raw = low + Math.round(archWave * (high - low)) + (lineIndex % 2) + (isStressed ? 1 : 0);
  const clamped = Math.min(scaleLen - 1, Math.max(0, raw));
  return isLineEnd ? Math.max(low, Math.min(scaleLen - 1, mid)) : clamped;
}

/**
 * VocaStudio Harmonic Prosody & Coarticulation Model:
 * Computes interval-aware F0 entry glides, overshoot peaks, and phrase-tail decays
 * deterministically from interval direction, consonant class, and vocal style.
 */
function buildHarmonicProsodyPitchPoints(
  durationBeats: number,
  prevMidi: number | null,
  currMidi: number,
  isLineStart: boolean,
  isLineEnd: boolean,
  isStressed: boolean,
  vocalStyle: VocalStyle
): PitchPoint[] {
  if (vocalStyle === 'rhythmic-rap') {
    return [
      { offsetRatio: 0, cents: isLineStart ? -22 : -10 },
      { offsetRatio: 0.18, cents: 0 },
      { offsetRatio: 1, cents: isLineEnd ? -12 : 0 },
    ];
  }

  const interval = prevMidi !== null ? currMidi - prevMidi : 0;
  let entryCents = isLineStart
    ? vocalStyle === 'intimate-ballad'
      ? -78
      : -56
    : -20;

  // Coarticulate entry glide direction based on melodic leap from preceding note
  if (!isLineStart && interval >= 4) {
    entryCents = -Math.min(95, 25 + interval * 7);
  } else if (!isLineStart && interval <= -3) {
    entryCents = Math.min(48, 12 + Math.abs(interval) * 4);
  }

  const styleOver =
    vocalStyle === 'crisp-rock'
      ? 26
      : vocalStyle === 'energetic-pop'
      ? 16
      : vocalStyle === 'ethereal-ambient'
      ? 8
      : 6;

  const leapOver = interval >= 4 ? Math.min(34, styleOver + interval * 2) : styleOver;
  const peakCents = isStressed || interval >= 3 ? leapOver : Math.round(leapOver * 0.45);
  const tailDrop =
    isLineEnd && durationBeats >= 0.9
      ? vocalStyle === 'intimate-ballad'
        ? -26
        : -18
      : 0;

  return [
    { offsetRatio: 0, cents: Math.round(entryCents) },
    { offsetRatio: 0.22, cents: Math.round(peakCents) },
    { offsetRatio: 0.56, cents: 0 },
    { offsetRatio: 1, cents: Math.round(tailDrop) },
  ];
}

function createBreathNote(
  id: string,
  startBeat: number,
  durationBeats: number,
  midiPitch: number,
  language: 'en' | 'jp'
): VocalNote {
  return {
    id,
    lyric: 'br',
    phoneme: 'br',
    language,
    startBeat: Number(Math.max(0, startBeat).toFixed(3)),
    durationBeats: Number(Math.max(0.15, durationBeats).toFixed(3)),
    midiPitch,
    velocity: 54,
    isBreath: true,
    onsetOffsetMs: 0,
    transitionStyle: 'crisp',
    vibrato: { depthCents: 0, rateHz: 5.0, onsetRatio: 1 },
    pitchPoints: [
      { offsetRatio: 0, cents: 0 },
      { offsetRatio: 1, cents: 0 },
    ],
    evecTag: 'Whisper',
    expressionHint: 'Breath pause',
  };
}

function getDensityStep(
  density: RhythmicDensity,
  style: VocalStyle,
  minNoteBeats: number
): { baseStep: number; lineEndMinHold: number; gapAfterLine: number } {
  const safeMin = Math.max(0.25, minNoteBeats);
  if (density === 'sparse') {
    return { baseStep: 1.0, lineEndMinHold: 2.0, gapAfterLine: 0.5 };
  }
  if (density === 'groove') {
    return {
      baseStep: Math.max(safeMin, 0.5),
      lineEndMinHold: 1.25,
      gapAfterLine: 0.25,
    };
  }
  if (density === 'dense') {
    return {
      baseStep: Math.max(
        minNoteBeats,
        style === 'rhythmic-rap' ? 0.25 : 0.375
      ),
      lineEndMinHold: 0.75,
      gapAfterLine: 0.25,
    };
  }
  return {
    baseStep: Math.max(safeMin, 0.5),
    lineEndMinHold: 1.5,
    gapAfterLine: 0.5,
  };
}

function deriveTitleFromLyrics(lyrics: string): string {
  const firstLine =
    lyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || '';
  const words = firstLine.split(/\s+/).slice(0, 4).join(' ');
  return words ? `${words}` : 'VocaStudio Arrangement';
}

export function placeVocalArrangement(options: PlacementOptions): {
  title: string;
  notes: VocalNote[];
  lanes: AutomationLane[];
  recommendation: TuningRecommendation;
  usedMidiGuide: boolean;
  matchedWindow?: MatchedWindowInfo | null;
} {
  const {
    lyrics,
    languageMode,
    bpm,
    timeSignature,
    musicalKey,
    vocalStyle,
    engine,
    voicebankId,
    openUtauMode = 'continuous',
    melodyContour = 'arch',
    rhythmicDensity = 'balanced',
    breathRule = 'line-break',
    midiGuideNotes,
    lrcLines,
    extractedPitchNotes,
    preserveExtractedPitches = false,
    previewDurationSec,
  } = options;

  const vb = resolveVoicebank(engine, voicebankId);
  const spec = getPhoneticTargetSpec(engine, vb, openUtauMode);
  const lineTokenGroups = tokenizeLyricsForTarget(lyrics, languageMode, spec);

  const tokens: SyllableToken[] = [];
  for (const group of lineTokenGroups) {
    group.tokens.forEach((tok, idx) => {
      tokens.push({
        lyric: tok.lyric,
        phoneme: tok.phoneme,
        language: tok.language,
        sourceWord: tok.sourceWord,
        lineIndex: group.lineIndex,
        isLineStart: idx === 0,
        isLineEnd: idx === group.tokens.length - 1,
        onsetOffsetMs: tok.onsetOffsetMs,
        isStressed: tok.isStressed,
      });
    });
  }

  if (tokens.length === 0) {
    throw new Error('Please enter lyrics before placing vocal blocks.');
  }

  const { beatsPerBar } = getTimeSignatureParts(timeSignature);
  const baseTs = Date.now();
  const placedNotes: VocalNote[] = [];

  const clampDurForVoicebank = (rawDur: number): number => {
    const floored = Math.max(spec.minNoteBeats, rawDur);
    const capped = spec.maxNoteBeats ? Math.min(spec.maxNoteBeats, floored) : floored;
    return Number(capped.toFixed(3));
  };

  const useExtractedPitch = Boolean(
    extractedPitchNotes && extractedPitchNotes.length > 0
  );
  const usedMidiGuide = Boolean(
    !useExtractedPitch && midiGuideNotes && midiGuideNotes.length > 0
  );

  const normalizeStreamTiming = <
    T extends { startBeat: number; durationBeats: number }
  >(
    stream: T[]
  ): T[] => {
    if (stream.length === 0) return [];
    const sorted = [...stream].sort((a, b) => a.startBeat - b.startBeat);
    const leadShift = sorted[0].startBeat > 2.0 ? sorted[0].startBeat : 0;
    let extraCompactShift = 0;
    let prevEnd = 0;
    return sorted.map((item, idx) => {
      const shiftedStart = Math.max(0, item.startBeat - leadShift - extraCompactShift);
      if (idx > 0) {
        const gap = shiftedStart - prevEnd;
        if (gap > 4.0) {
          extraCompactShift += gap - 1.5;
        }
      }
      const startBeat = Number(
        Math.max(0, item.startBeat - leadShift - extraCompactShift).toFixed(3)
      );
      const durationBeats = Number(
        Math.min(6.0, Math.max(0.125, item.durationBeats)).toFixed(3)
      );
      prevEnd = startBeat + durationBeats;
      return {
        ...item,
        startBeat,
        durationBeats,
      };
    });
  };

  const beatsPerSecGlobal = Math.max(40, bpm) / 60;
  let matchedWindow: MatchedWindowInfo | null = null;

  const toExactBpmNotes = (stream: ExtractedPitchNote[]): ExtractedPitchNote[] =>
    [...stream]
      .sort((a, b) => {
        const sa = typeof a.startSec === 'number' ? a.startSec : a.startBeat / beatsPerSecGlobal;
        const sb = typeof b.startSec === 'number' ? b.startSec : b.startBeat / beatsPerSecGlobal;
        return sa - sb;
      })
      .map((item) => {
        if (
          typeof item.startSec === 'number' &&
          Number.isFinite(item.startSec) &&
          typeof item.durationSec === 'number' &&
          Number.isFinite(item.durationSec) &&
          item.durationSec > 0
        ) {
          return {
            ...item,
            startBeat: Number((item.startSec * beatsPerSecGlobal).toFixed(3)),
            durationBeats: Number(Math.max(0.08, item.durationSec * beatsPerSecGlobal).toFixed(3)),
          };
        }
        return {
          ...item,
          startBeat: Number(Math.max(0, item.startBeat).toFixed(3)),
          durationBeats: Number(Math.max(0.08, item.durationBeats).toFixed(3)),
        };
      });

  // Keep exact real timing from the audio (zero intro skipping, zero gap compaction, zero duration cap).
  const preserveExactTiming = <
    T extends { startBeat: number; durationBeats: number }
  >(
    stream: T[]
  ): T[] => {
    if (stream.length === 0) return [];
    const sorted = [...stream].sort((a, b) => a.startBeat - b.startBeat);
    return sorted.map((item) => ({
      ...item,
      startBeat: Number(Math.max(0, item.startBeat).toFixed(3)),
      durationBeats: Number(Math.max(0.08, item.durationBeats).toFixed(3)),
    }));
  };

  // Builds a melodic motif-adapted line from the real extracted preview notes so surrounding
  // verses/outro keep a natural sung contour & sustained rhythm without ever dropping a word.
  const buildMotifAdaptedLineSlots = (
    motifNotes: ExtractedPitchNote[],
    tokenCount: number,
    lineStartBeat: number,
    lineEndBeat: number,
    verseShiftSemitones: number,
    minDurBeats: number
  ): ExtractedPitchNote[] => {
    if (tokenCount <= 0) return [];
    const spanBeats = Math.max(tokenCount * minDurBeats, lineEndBeat - lineStartBeat);
    if (motifNotes.length === 0) {
      const step = spanBeats / tokenCount;
      return Array.from({ length: tokenCount }, (_, idx) => ({
        startBeat: Number((lineStartBeat + idx * step).toFixed(3)),
        durationBeats: Number(Math.max(minDurBeats, step * 0.94).toFixed(3)),
        midiPitch: 60,
        velocity: 84,
        pitchPoints: [
          { offsetRatio: 0, cents: idx === 0 ? -24 : -8 },
          { offsetRatio: 0.35, cents: 0 },
          { offsetRatio: 1, cents: idx === tokenCount - 1 ? -14 : 0 },
        ],
        vibrato: { depthCents: idx === tokenCount - 1 ? 18 : 6, rateHz: 5.2, onsetRatio: 0.45 },
        confidence: 0.55,
      }));
    }

    // Pull a real melodic contour phrase from the preview (up to tokenCount+2 notes)
    const rawPhrase: ExtractedPitchNote[] = [];
    for (let i = 0; i < tokenCount; i++) {
      rawPhrase.push(motifNotes[i % motifNotes.length]);
    }
    const totalWeight = rawPhrase.reduce(
      (sum, n) => sum + Math.max(0.25, Math.min(2.6, n.durationBeats)),
      0
    );

    const slots: ExtractedPitchNote[] = [];
    let cursor = lineStartBeat;
    for (let i = 0; i < tokenCount; i++) {
      const ref = rawPhrase[i];
      const w = Math.max(0.25, Math.min(2.6, ref.durationBeats));
      const remaining = Math.max(minDurBeats, lineStartBeat + spanBeats - cursor);
      const rawDur =
        i === tokenCount - 1
          ? remaining
          : Math.min(remaining, (w / Math.max(0.25, totalWeight)) * spanBeats);
      // Slight lyrical sustain on phrase-final syllable
      const dur = Math.max(minDurBeats, rawDur);
      const shiftedPitch = Math.max(
        40,
        Math.min(88, Math.round(ref.midiPitch + verseShiftSemitones))
      );

      slots.push({
        startBeat: Number(cursor.toFixed(3)),
        durationBeats: Number(dur.toFixed(3)),
        midiPitch: shiftedPitch,
        velocity: Math.max(58, Math.min(118, Math.round(ref.velocity * 0.92))),
        pitchPoints:
          ref.pitchPoints && ref.pitchPoints.length >= 2
            ? ref.pitchPoints.map((pt) => ({ ...pt }))
            : [
                { offsetRatio: 0, cents: i === 0 ? -24 : -8 },
                { offsetRatio: 0.4, cents: 0 },
                { offsetRatio: 1, cents: 0 },
              ],
        vibrato:
          i === tokenCount - 1
            ? { ...ref.vibrato, depthCents: Math.max(14, ref.vibrato.depthCents) }
            : { ...ref.vibrato, depthCents: Math.min(14, ref.vibrato.depthCents) },
        confidence: ref.confidence,
      });
      cursor += dur;
    }
    return slots;
  };

  // Mode 1: Copy Vocal Pitch (pYIN + Viterbi Extracted Pitch, Zero Skip-Ahead, 100% Lyrics Kept)
  if (useExtractedPitch && extractedPitchNotes) {
    const rawBpmNotes = preserveExactTiming(toExactBpmNotes(extractedPitchNotes));
    const copyMinDur = Math.max(0.125, spec.minNoteBeats * 0.72);
    const inferredPreviewDur =
      previewDurationSec && previewDurationSec > 0
        ? previewDurationSec
        : rawBpmNotes.reduce((maxEnd, n) => {
            const endSec =
              typeof n.startSec === 'number' && typeof n.durationSec === 'number'
                ? n.startSec + n.durationSec
                : (n.startBeat + n.durationBeats) / beatsPerSecGlobal;
            return Math.max(maxEnd, endSec);
          }, 0);

    let activeTokens: SyllableToken[] = [];
    let alignedSlots: ExtractedPitchNote[] = [];
    let slotOrigins: Array<'exact-audio' | 'motif-adapted'> = [];
    let usedLrcAlignment = false;

    if (lrcLines && lrcLines.length > 0 && rawBpmNotes.length > 0) {
      const sortedLrc = [...lrcLines]
        .filter((l) => l && l.text.trim().length > 0 && Number.isFinite(l.startSec) && Number.isFinite(l.endSec) && l.endSec > l.startSec)
        .sort((a, b) => a.startSec - b.startSec);

      const windowMatch = findBestLrcWindowForPreview(
        sortedLrc,
        rawBpmNotes,
        inferredPreviewDur,
        bpm
      );

      // Identify exact matched indices inside the FULL sorted LRC list (never drop surrounding lines!)
      const matchedSet = new Set<number>();
      for (const ml of windowMatch.matchedLines) {
        const idx = sortedLrc.findIndex(
          (l) => Math.abs(l.startSec - ml.startSec) < 0.02 && l.text === ml.text
        );
        if (idx >= 0) matchedSet.add(idx);
      }

      // Build bucket of extracted notes strictly for the matched window
      const matchedIndices = Array.from(matchedSet).sort((a, b) => a - b);
      const lineBuckets = new Map<number, ExtractedPitchNote[]>();
      matchedIndices.forEach((idx) => lineBuckets.set(idx, []));

      const matchRanges = matchedIndices.map((lIdx) => ({
        lIdx,
        startSec: sortedLrc[lIdx].startSec - windowMatch.windowStartSec,
        endSec: sortedLrc[lIdx].endSec - windowMatch.windowStartSec,
      }));

      let minRangePos = 0;
      for (const note of rawBpmNotes) {
        const nStart =
          typeof note.startSec === 'number'
            ? note.startSec
            : note.startBeat / beatsPerSecGlobal;
        const nDur =
          typeof note.durationSec === 'number'
            ? note.durationSec
            : note.durationBeats / beatsPerSecGlobal;
        const mid = nStart + nDur * 0.5;

        let bestPos = -1;
        let bestDist = Infinity;
        for (let r = minRangePos; r < matchRanges.length; r++) {
          const rng = matchRanges[r];
          if (mid >= rng.startSec - 0.14 && mid <= rng.endSec + 0.14) {
            bestPos = r;
            bestDist = 0;
            break;
          }
          const dist = mid < rng.startSec ? rng.startSec - mid : mid - rng.endSec;
          const tol = windowMatch.isExcerpt ? 1.25 : Infinity;
          if (dist <= tol && dist < bestDist) {
            bestDist = dist;
            bestPos = r;
          }
        }
        if (bestPos !== -1) {
          const targetLineIdx = matchRanges[bestPos].lIdx;
          lineBuckets.get(targetLineIdx)?.push(note);
          minRangePos = bestPos;
        }
      }

      // Tokenize EVERY single LRC line starting strictly at index 0 (Line 1, Word 1!)
      const allLyricsText = sortedLrc.map((l) => l.text).join('\n');
      const fullTokenGroups = tokenizeLyricsForTarget(allLyricsText, languageMode, spec);

      let exactLineCount = 0;
      let adaptedLineCount = 0;
      let longestBeat = 0;

      for (let gIdx = 0; gIdx < fullTokenGroups.length; gIdx++) {
        const group = fullTokenGroups[gIdx];
        const lrcLine = sortedLrc[group.lineIndex];
        if (!lrcLine || group.tokens.length === 0) continue;

        const bucket = lineBuckets.get(group.lineIndex) || [];
        let lineSlots: ExtractedPitchNote[] = [];
        let origin: 'exact-audio' | 'motif-adapted' = 'exact-audio';

        if (bucket.length > 0) {
          // Shift exact preview note times onto this line's true position in the full song
          const anchored = bucket.map((n) => {
            const rawStartSec =
              typeof n.startSec === 'number' ? n.startSec : n.startBeat / beatsPerSecGlobal;
            const rawDurSec =
              typeof n.durationSec === 'number' ? n.durationSec : n.durationBeats / beatsPerSecGlobal;
            const absStartSec = Math.max(0, windowMatch.windowStartSec + rawStartSec);
            return {
              ...n,
              startSec: absStartSec,
              durationSec: rawDurSec,
              startBeat: Number((absStartSec * beatsPerSecGlobal).toFixed(3)),
              durationBeats: Number(Math.max(0.08, rawDurSec * beatsPerSecGlobal).toFixed(3)),
            };
          });
          lineSlots = alignLineTokensToPitchNotes(
            anchored,
            group.tokens.length,
            copyMinDur
          );
          origin = 'exact-audio';
          exactLineCount++;
        } else {
          // Preserve this verse/pre-chorus/outro line on its exact LRC window using
          // a real melodic motif derived from the preview's extracted singing contour!
          const lStartBeat = Math.max(0, lrcLine.startSec * beatsPerSecGlobal);
          const lEndBeat = Math.max(
            lStartBeat + group.tokens.length * copyMinDur,
            lrcLine.endSec * beatsPerSecGlobal
          );
          const isChorusOrWindow = matchedSet.has(group.lineIndex);
          // Subtle natural lift: verses sit 2 semitones calmer than the extracted chorus peak
          const shift = isChorusOrWindow ? 0 : -2;
          const motifSliceOffset = (group.lineIndex * 3) % Math.max(1, rawBpmNotes.length);
          const rotatedMotif = [
            ...rawBpmNotes.slice(motifSliceOffset),
            ...rawBpmNotes.slice(0, motifSliceOffset),
          ];
          lineSlots = buildMotifAdaptedLineSlots(
            rotatedMotif,
            group.tokens.length,
            lStartBeat,
            lEndBeat,
            shift,
            copyMinDur
          );
          origin = 'motif-adapted';
          adaptedLineCount++;
        }

        const pairCount = Math.min(group.tokens.length, lineSlots.length);
        for (let tIdx = 0; tIdx < pairCount; tIdx++) {
          const tok = group.tokens[tIdx];
          const sl = lineSlots[tIdx];
          if (sl.durationBeats > longestBeat) longestBeat = sl.durationBeats;
          activeTokens.push({
            lyric: tok.lyric,
            phoneme: tok.phoneme,
            language: tok.language,
            sourceWord: tok.sourceWord,
            lineIndex: group.lineIndex,
            isLineStart: tIdx === 0,
            isLineEnd: tIdx === pairCount - 1,
            onsetOffsetMs: tok.onsetOffsetMs,
            isStressed: tok.isStressed,
          });
          alignedSlots.push(sl);
          slotOrigins.push(origin);
        }
      }

      if (activeTokens.length > 0 && alignedSlots.length === activeTokens.length) {
        usedLrcAlignment = true;
        matchedWindow = {
          startSec: windowMatch.windowStartSec,
          endSec: windowMatch.windowEndSec,
          lineCount: sortedLrc.length,
          totalLines: sortedLrc.length,
          exactLines: exactLineCount,
          adaptedLines: adaptedLineCount,
          isExcerpt: windowMatch.isExcerpt,
          longestNoteBeats: Number(longestBeat.toFixed(2)),
          score: windowMatch.score,
        };
      }
    }

    // Fallback when no LRC timestamps exist: preserve ALL lyrics from line 1, word 1
    // and keep exact real audio timing without intro skipping or truncation.
    if (!usedLrcAlignment) {
      const pitchStream = rawBpmNotes;
      if (tokens.length > 0 && tokens.length <= 2 && pitchStream.length > tokens.length) {
        alignedSlots = pitchStream.map((n) => ({ ...n }));
        slotOrigins = alignedSlots.map(() => 'exact-audio');
        activeTokens = pitchStream.map((_, idx) => ({
          ...tokens[idx % tokens.length],
          isLineStart: idx === 0,
          isLineEnd: idx === pitchStream.length - 1,
        }));
      } else if (tokens.length <= pitchStream.length) {
        alignedSlots = pitchStream.slice(0, tokens.length).map((n) => ({ ...n }));
        slotOrigins = alignedSlots.map(() => 'exact-audio');
        activeTokens = tokens;
      } else {
        // Place exact extracted notes on the first matched section and continue with
        // motif-adapted sustained phrases so NO lyrics are ever dropped.
        const exactCount = pitchStream.length;
        const tailNeeded = tokens.length - exactCount;
        const exactPart = pitchStream.map((n) => ({ ...n }));
        const lastExact = exactPart[exactPart.length - 1];
        let cursorBeat = lastExact ? lastExact.startBeat + lastExact.durationBeats + 0.35 : 0;
        const avgLineBeats = Math.max(
          2.0,
          exactPart.reduce((s, n) => s + n.durationBeats, 0) / Math.max(1, exactPart.length)
        );
        const tailPart = buildMotifAdaptedLineSlots(
          pitchStream,
          tailNeeded,
          cursorBeat,
          cursorBeat + tailNeeded * Math.min(1.1, Math.max(0.45, avgLineBeats)),
          0,
          copyMinDur
        );
        alignedSlots = [...exactPart, ...tailPart];
        slotOrigins = [
          ...exactPart.map(() => 'exact-audio' as const),
          ...tailPart.map(() => 'motif-adapted' as const),
        ];
        activeTokens = tokens;
      }

      const longestBeat = alignedSlots.reduce(
        (mx, s) => Math.max(mx, s.durationBeats),
        0
      );
      matchedWindow = {
        startSec: 0,
        endSec: inferredPreviewDur,
        lineCount: new Set(activeTokens.map((t) => t.lineIndex)).size,
        totalLines: new Set(activeTokens.map((t) => t.lineIndex)).size,
        exactLines: slotOrigins.filter((o) => o === 'exact-audio').length,
        adaptedLines: slotOrigins.filter((o) => o === 'motif-adapted').length,
        isExcerpt: false,
        longestNoteBeats: Number(longestBeat.toFixed(2)),
        score: 0,
      };
    }

    for (let i = 0; i < activeTokens.length; i++) {
      const tok = activeTokens[i];
      const slot = alignedSlots[i];
      const origin = slotOrigins[i] ?? 'exact-audio';
      const prev = placedNotes[placedNotes.length - 1];

      let startBeat = Math.max(0, slot.startBeat);
      if (prev && !prev.isBreath && prev.startBeat + prev.durationBeats > startBeat) {
        const maxPrevDur = startBeat - prev.startBeat;
        if (maxPrevDur >= 0.125) {
          prev.durationBeats = Number(maxPrevDur.toFixed(3));
        } else {
          startBeat = Number((prev.startBeat + prev.durationBeats).toFixed(3));
        }
      }

      if (
        prev &&
        breathRule !== 'off' &&
        (tok.isLineStart || breathRule === 'minimal') &&
        startBeat - (prev.startBeat + prev.durationBeats) >= 0.42
      ) {
        const brDur = Math.min(
          0.42,
          startBeat - (prev.startBeat + prev.durationBeats)
        );
        placedNotes.push(
          createBreathNote(
            `note-${baseTs}-br-${placedNotes.length}`,
            startBeat - brDur,
            brDur,
            prev.midiPitch,
            tok.language
          )
        );
      }

      const safePitch = preserveExtractedPitches
        ? Math.max(40, Math.min(88, Math.round(slot.midiPitch)))
        : foldPitchToRange(slot.midiPitch, vb.minMidi, vb.maxMidi);
      const dur = Number(Math.max(copyMinDur, slot.durationBeats).toFixed(3));
      const cleanPitchPoints: PitchPoint[] =
        slot.pitchPoints && slot.pitchPoints.length >= 2
          ? slot.pitchPoints.map((pt) => ({
              offsetRatio: Math.max(0, Math.min(1, pt.offsetRatio)),
              cents: Math.round(Math.max(-240, Math.min(240, pt.cents))),
            }))
          : [
              { offsetRatio: 0, cents: 0 },
              { offsetRatio: 1, cents: 0 },
            ];

      placedNotes.push({
        id: `note-${baseTs}-${placedNotes.length}`,
        lyric: tok.lyric,
        phoneme: tok.phoneme,
        language: tok.language,
        startBeat: Number(startBeat.toFixed(3)),
        durationBeats: dur,
        midiPitch: safePitch,
        velocity: Math.min(127, Math.max(45, Math.round(slot.velocity))),
        isBreath: false,
        onsetOffsetMs: tok.onsetOffsetMs,
        transitionStyle: tok.isLineStart ? 'scoop' : 'legato',
        vibrato: slot.vibrato,
        pitchPoints: cleanPitchPoints,
        evecTag: 'Normal',
        placementOrigin: origin,
        expressionHint:
          origin === 'motif-adapted'
            ? `${tok.sourceWord} -> ${tok.lyric} [${tok.phoneme}] · Motif-Adapted · LRC`
            : usedLrcAlignment
            ? `${tok.sourceWord} -> ${tok.lyric} [${tok.phoneme}] · Exact Audio Pitch · LRC`
            : `${tok.sourceWord} -> ${tok.lyric} [${tok.phoneme}] · Exact Audio Pitch`,
      });
    }
  } else if (usedMidiGuide && midiGuideNotes) {
    // Mode 2: Standard MIDI Guide Alignment
    const guide = normalizeStreamTiming(midiGuideNotes);
    const totalTokens = tokens.length;
    const slots: MidiGuideNote[] = [];

    if (totalTokens <= guide.length) {
      for (let i = 0; i < totalTokens; i++) {
        slots.push(guide[i]);
      }
    } else {
      const extraNeeded = totalTokens - guide.length;
      const splitCounts = new Array<number>(guide.length).fill(1);
      for (let k = 0; k < extraNeeded; k++) {
        let bestIdx = 0;
        let bestScore = -1;
        for (let g = 0; g < guide.length; g++) {
          const score = guide[g].durationBeats / splitCounts[g];
          if (score > bestScore) {
            bestScore = score;
            bestIdx = g;
          }
        }
        splitCounts[bestIdx]++;
      }
      for (let g = 0; g < guide.length; g++) {
        const count = splitCounts[g];
        const subDur = guide[g].durationBeats / count;
        for (let s = 0; s < count; s++) {
          slots.push({
            startBeat: guide[g].startBeat + s * subDur,
            durationBeats: subDur,
            midiPitch: guide[g].midiPitch,
            velocity: guide[g].velocity,
          });
        }
      }
    }

    let prevSungMidi: number | null = null;
    for (let i = 0; i < totalTokens; i++) {
      const tok = tokens[i];
      const slot = slots[i];
      const prev = placedNotes[placedNotes.length - 1];

      if (
        prev &&
        breathRule !== 'off' &&
        (tok.isLineStart || breathRule === 'minimal') &&
        slot.startBeat - (prev.startBeat + prev.durationBeats) >= 0.4
      ) {
        const brDur = Math.min(
          0.42,
          slot.startBeat - (prev.startBeat + prev.durationBeats)
        );
        placedNotes.push(
          createBreathNote(
            `note-${baseTs}-br-${placedNotes.length}`,
            slot.startBeat - brDur,
            brDur,
            prev.midiPitch,
            tok.language
          )
        );
      }

      const safePitch = foldPitchToRange(slot.midiPitch, vb.minMidi, vb.maxMidi);
      const dur = clampDurForVoicebank(slot.durationBeats);
      const vibDepth =
        tok.isLineEnd && dur >= 0.85 && vocalStyle !== 'rhythmic-rap'
          ? 28
          : dur >= 1.25
          ? 22
          : 0;

      placedNotes.push({
        id: `note-${baseTs}-${placedNotes.length}`,
        lyric: tok.lyric,
        phoneme: tok.phoneme,
        language: tok.language,
        startBeat: Number(slot.startBeat.toFixed(3)),
        durationBeats: dur,
        midiPitch: safePitch,
        velocity: Math.min(127, Math.max(40, Math.round(slot.velocity))),
        isBreath: false,
        onsetOffsetMs: tok.onsetOffsetMs,
        transitionStyle: tok.isLineStart ? 'scoop' : 'legato',
        vibrato: {
          depthCents: vibDepth,
          rateHz: 5.3,
          onsetRatio: 0.55,
        },
        pitchPoints: buildHarmonicProsodyPitchPoints(
          dur,
          prevSungMidi,
          safePitch,
          tok.isLineStart,
          tok.isLineEnd,
          tok.isStressed,
          vocalStyle
        ),
        evecTag: 'Normal',
        expressionHint: `${tok.sourceWord} -> ${tok.lyric} [${tok.phoneme}] · MIDI Guide`,
      });
      prevSungMidi = safePitch;
    }
  } else {
    // Mode 3: Harmonic Prosody & Contour (with optional synced LRC line timestamps)
    const scale = buildVoicebankScalePitches(musicalKey, vb.minMidi, vb.maxMidi);
    const { baseStep, lineEndMinHold, gapAfterLine } = getDensityStep(
      rhythmicDensity,
      vocalStyle,
      spec.minNoteBeats
    );

    const lineGroups = new Map<number, SyllableToken[]>();
    for (const tok of tokens) {
      const list = lineGroups.get(tok.lineIndex) || [];
      list.push(tok);
      lineGroups.set(tok.lineIndex, list);
    }

    const sortedLines = Array.from(lineGroups.entries()).sort(
      (a, b) => a[0] - b[0]
    );
    const hasLrcTiming = Boolean(lrcLines && lrcLines.length > 0);
    const beatsPerSec = Math.max(40, bpm) / 60;

    // Match tokenized lyric lines to LRC timestamps cleanly without index shift
    const rawTextLines = lyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const normalizeLineForMatch = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

    const matchedLrcByLine = new Map<number, LrcTimedLine>();
    if (hasLrcTiming && lrcLines) {
      let lrcSearchIdx = 0;
      sortedLines.forEach(([lineNum], sIdx) => {
        const rawText = rawTextLines[lineNum] || '';
        const normTarget = normalizeLineForMatch(rawText);
        if (normTarget) {
          for (let j = lrcSearchIdx; j < lrcLines.length; j++) {
            const normCand = normalizeLineForMatch(lrcLines[j].text);
            if (
              normCand === normTarget ||
              (normTarget.length >= 6 &&
                (normCand.includes(normTarget) || normTarget.includes(normCand)))
            ) {
              matchedLrcByLine.set(lineNum, lrcLines[j]);
              lrcSearchIdx = j + 1;
              return;
            }
          }
        }
        if (sIdx < lrcLines.length && sortedLines.length === lrcLines.length) {
          matchedLrcByLine.set(lineNum, lrcLines[sIdx]);
        }
      });
    }

    const firstMatchedLrc =
      sortedLines.length > 0 ? matchedLrcByLine.get(sortedLines[0][0]) : undefined;
    const lrcOffsetSec = firstMatchedLrc ? firstMatchedLrc.startSec : 0;

    const maxAvgBeatsPerSyl =
      rhythmicDensity === 'dense'
        ? 0.52
        : rhythmicDensity === 'groove'
        ? 0.68
        : rhythmicDensity === 'sparse'
        ? 0.98
        : 0.76;
    const maxInnerSylBeats =
      rhythmicDensity === 'sparse' ? 1.1 : rhythmicDensity === 'dense' ? 0.7 : 0.9;
    const maxEndSylBeats =
      rhythmicDensity === 'sparse' ? 2.2 : rhythmicDensity === 'dense' ? 1.25 : 1.75;

    let cursorBeat = 0;
    let lrcWarpShiftBeats = 0;
    let lastBreathBeat = -10;
    let prevSungMidi: number | null = null;

    for (let lIdx = 0; lIdx < sortedLines.length; lIdx++) {
      const [lineNum, lineToks] = sortedLines[lIdx];
      const matchedLrc = matchedLrcByLine.get(lineNum) || null;

      if (matchedLrc) {
        const rawTargetStartBeat =
          (matchedLrc.startSec - lrcOffsetSec) * beatsPerSec - lrcWarpShiftBeats;
        const rawGap = rawTargetStartBeat - cursorBeat;

        // Compact huge instrumental intros/breaks so lyrics stay musically playable
        const maxGapAllowed = rawGap > 8.0 ? 3.0 : 2.0;
        let targetStartBeat = rawTargetStartBeat;
        if (lIdx > 0 && rawGap > maxGapAllowed) {
          const trim = rawGap - maxGapAllowed;
          lrcWarpShiftBeats += trim;
          targetStartBeat = cursorBeat + maxGapAllowed;
        } else if (lIdx === 0 && rawTargetStartBeat > 1.5) {
          lrcWarpShiftBeats += rawTargetStartBeat;
          targetStartBeat = 0;
        } else if (rawTargetStartBeat < cursorBeat) {
          targetStartBeat = cursorBeat + (lIdx > 0 && breathRule !== 'off' ? 0.25 : 0);
        }

        targetStartBeat = Number(Math.max(cursorBeat, targetStartBeat).toFixed(3));

        if (
          lIdx > 0 &&
          breathRule !== 'off' &&
          targetStartBeat - cursorBeat >= 0.32
        ) {
          const brDur = Math.min(0.4, targetStartBeat - cursorBeat);
          const prevPitch =
            prevSungMidi ?? scale[Math.floor(scale.length / 2)];
          placedNotes.push(
            createBreathNote(
              `note-${baseTs}-br-${placedNotes.length}`,
              targetStartBeat - brDur,
              brDur,
              prevPitch,
              lineToks[0]?.language || 'en'
            )
          );
        }
        cursorBeat = targetStartBeat;
      } else if (lIdx > 0 && breathRule !== 'off') {
        const shouldBreath =
          breathRule === 'line-break' ||
          (breathRule === 'two-bars' &&
            cursorBeat - lastBreathBeat >= beatsPerBar * 2 - 0.5) ||
          (breathRule === 'minimal' && lIdx % 2 === 0);

        if (shouldBreath) {
          const brDur = 0.38;
          const prevPitch =
            placedNotes[placedNotes.length - 1]?.midiPitch ??
            scale[Math.floor(scale.length / 2)];
          placedNotes.push(
            createBreathNote(
              `note-${baseTs}-br-${placedNotes.length}`,
              cursorBeat,
              brDur,
              prevPitch,
              lineToks[0]?.language || 'en'
            )
          );
          cursorBeat = Number((cursorBeat + brDur).toFixed(3));
          lastBreathBeat = cursorBeat;
        }
      }

      if (!matchedLrc) {
        cursorBeat = Number((Math.ceil(cursorBeat * 4) / 4).toFixed(3));
      }

      // Compute stress-weighted syllable durations capped to a natural singing range
      const rawLrcSpanBeats = matchedLrc
        ? Math.max(0.4, (matchedLrc.endSec - matchedLrc.startSec) * beatsPerSec)
        : 0;
      const naturalMaxSpan = lineToks.length * maxAvgBeatsPerSyl + 0.55;
      const lrcSpanBeats = matchedLrc
        ? Math.max(
            lineToks.length * spec.minNoteBeats,
            Math.min(rawLrcSpanBeats, naturalMaxSpan)
          )
        : 0;
      const weights = lineToks.map((t) =>
        t.isLineEnd ? 1.55 : t.isStressed ? 1.2 : 0.85
      );
      const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;

      for (let tIdx = 0; tIdx < lineToks.length; tIdx++) {
        const tok = lineToks[tIdx];
        const progress =
          lineToks.length <= 1 ? 0.5 : tIdx / (lineToks.length - 1);

        let dur = baseStep;
        if (matchedLrc) {
          const weighted = (weights[tIdx] / totalWeight) * lrcSpanBeats;
          const perSylCap = tok.isLineEnd ? maxEndSylBeats : maxInnerSylBeats;
          dur = Math.min(perSylCap, weighted);
        } else if (tok.isLineEnd) {
          const nextBar =
            Math.ceil((cursorBeat + lineEndMinHold) / beatsPerBar) * beatsPerBar;
          const distToBar = nextBar - cursorBeat;
          dur =
            distToBar >= lineEndMinHold && distToBar <= lineEndMinHold + 1.25
              ? Math.max(0.5, distToBar - (breathRule === 'off' ? 0.25 : 0.4))
              : lineEndMinHold;
        } else if (rhythmicDensity === 'groove') {
          dur =
            tIdx % 3 === 0
              ? 0.75
              : tIdx % 3 === 1
              ? Math.max(spec.minNoteBeats, 0.25)
              : 0.5;
        } else if (tok.isStressed && baseStep <= 0.5 && lineToks.length > 3) {
          dur = Number((baseStep * 1.25).toFixed(3));
        }

        dur = clampDurForVoicebank(dur);

        const degreeIdx = pickContourDegreeIndex(
          melodyContour,
          progress,
          lineNum,
          scale.length,
          tok.isLineEnd,
          tok.isStressed
        );
        const midiPitch = scale[degreeIdx] ?? scale[0];
        const velBase = tok.isStressed ? 94 : tok.isLineEnd ? 84 : 78;
        const vibDepth =
          vocalStyle === 'rhythmic-rap'
            ? 0
            : tok.isLineEnd && dur >= 0.85
            ? vocalStyle === 'intimate-ballad'
              ? 34
              : 28
            : 0;

        placedNotes.push({
          id: `note-${baseTs}-${placedNotes.length}`,
          lyric: tok.lyric,
          phoneme: tok.phoneme,
          language: tok.language,
          startBeat: Number(cursorBeat.toFixed(3)),
          durationBeats: dur,
          midiPitch,
          velocity: velBase,
          isBreath: false,
          onsetOffsetMs: tok.onsetOffsetMs,
          transitionStyle: tok.isLineStart
            ? 'scoop'
            : prevSungMidi !== null && midiPitch - prevSungMidi >= 4
            ? 'overshoot'
            : tok.isLineEnd
            ? 'legato'
            : rhythmicDensity === 'dense'
            ? 'crisp'
            : 'legato',
          vibrato: {
            depthCents: vibDepth,
            rateHz: vocalStyle === 'intimate-ballad' ? 5.0 : 5.5,
            onsetRatio: dur >= 1.2 ? 0.45 : 0.6,
          },
          pitchPoints: buildHarmonicProsodyPitchPoints(
            dur,
            prevSungMidi,
            midiPitch,
            tok.isLineStart,
            tok.isLineEnd,
            tok.isStressed,
            vocalStyle
          ),
          evecTag: 'Normal',
          expressionHint: matchedLrc
            ? `"${tok.sourceWord}" -> ${tok.lyric} [${tok.phoneme}] · LRC Synced`
            : tok.sourceWord !== tok.lyric
            ? `"${tok.sourceWord}" -> ${tok.lyric} [${tok.phoneme}]`
            : `${melodyContour} · ${spec.displayLabel}`,
        });

        prevSungMidi = midiPitch;
        cursorBeat = Number((cursorBeat + dur).toFixed(3));
      }

      if (!matchedLrc && lIdx < sortedLines.length - 1 && breathRule === 'off') {
        cursorBeat = Number((cursorBeat + gapAfterLine).toFixed(3));
      }
    }
  }

  const maxBeat = placedNotes.reduce(
    (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
    8
  );
  const profile = SYNTH_PROFILES[engine];
  const bakedPitchCurve = bakePitchCurveCentsFromNotes(placedNotes, 600);
  const baseLanes: AutomationLane[] = profile.lanes.map((tmpl) => {
    const key = tmpl.paramKey.toLowerCase();
    // Populate pitch lanes directly from per-note pitchPoints so copied & edited contours
    // are immediately visible, editable in the lane, and exported faithfully to Synth V / OpenUTAU / VOCALOID.
    if (key.includes('pit')) {
      const is14BitBend = key === 'pitchbend' || key === 'pit';
      const pitchPts = bakedPitchCurve.map((bp) => {
        const rawVal = is14BitBend ? (bp.cents / 400) * 8191 : bp.cents;
        return {
          beat: Number(Math.max(0, bp.beat).toFixed(3)),
          value: Number(Math.min(tmpl.max, Math.max(tmpl.min, rawVal)).toFixed(1)),
        };
      });
      return {
        id: `${engine}-${tmpl.paramKey}`,
        paramKey: tmpl.paramKey,
        label: tmpl.label,
        unit: tmpl.unit,
        min: tmpl.min,
        max: tmpl.max,
        defaultValue: tmpl.defaultValue,
        description: tmpl.description,
        points:
          pitchPts.length >= 2
            ? pitchPts
            : [
                { beat: 0, value: tmpl.defaultValue },
                { beat: Math.ceil(maxBeat), value: tmpl.defaultValue },
              ],
      };
    }

    const pts: Array<{ beat: number; value: number }> = [
      { beat: 0, value: tmpl.defaultValue },
    ];
    const span = tmpl.max - tmpl.min;
    const sung = placedNotes.filter((n) => !n.isBreath);
    const step = Math.max(1, Math.floor(sung.length / 12));

    for (let i = 0; i < sung.length; i += step) {
      const n = sung[i];
      const normPitch =
        (n.midiPitch - vb.minMidi) / Math.max(1, vb.maxMidi - vb.minMidi);
      const isBreathAdj = placedNotes.some(
        (b) =>
          b.isBreath &&
          (Math.abs(b.startBeat - (n.startBeat + n.durationBeats)) < 0.25 ||
            Math.abs(b.startBeat + b.durationBeats - n.startBeat) < 0.25)
      );

      let val = tmpl.defaultValue;
      if (key.includes('dyn') || key === 'loudness') {
        const velBias = ((n.velocity - 82) / 45) * span * 0.1;
        val = tmpl.defaultValue + (normPitch - 0.35) * span * 0.18 + velBias;
      } else if (key.includes('bre') || key === 'air') {
        val = tmpl.defaultValue + (isBreathAdj ? span * 0.18 : -span * 0.04);
      } else if (
        key.includes('ten') ||
        key === 'exciter' ||
        key === 'cle' ||
        key === 'clearness'
      ) {
        val = tmpl.defaultValue + (normPitch - 0.5) * span * 0.18;
      } else if (key === 'gwl') {
        val =
          (vocalStyle === 'crisp-rock' || vb.id === 'v4-flower') &&
          normPitch > 0.7
            ? 24
            : 0;
      } else {
        val = tmpl.defaultValue + (normPitch - 0.5) * span * 0.08;
      }

      pts.push({
        beat: Number(Math.max(0.1, n.startBeat).toFixed(2)),
        value: Number(Math.min(tmpl.max, Math.max(tmpl.min, val)).toFixed(1)),
      });
    }
    pts.push({ beat: Math.ceil(maxBeat), value: tmpl.defaultValue });
    return {
      id: `${engine}-${tmpl.paramKey}`,
      paramKey: tmpl.paramKey,
      label: tmpl.label,
      unit: tmpl.unit,
      min: tmpl.min,
      max: tmpl.max,
      defaultValue: tmpl.defaultValue,
      description: tmpl.description,
      points: pts,
    };
  });

  const draftProject: ArrangementProject = {
    id: `placed-${baseTs}`,
    title: deriveTitleFromLyrics(lyrics),
    lyrics,
    languageMode,
    bpm,
    timeSignature,
    musicalKey,
    vocalStyle,
    engine,
    voicebankId: vb.id,
    openUtauMode,
    melodyContour,
    rhythmicDensity,
    breathRule,
    notes: placedNotes,
    lanes: baseLanes,
    recommendation: {
      engine,
      voicebankArchetype: vb.name,
      summary: vb.promptGuidance,
      globalSettings: [],
      phrasingTips: [],
    },
    updatedAt: new Date().toISOString(),
  };

  const calibrated = recalibrateProjectForTarget(draftProject, vb, {
    skipPhoneticAdapt: true,
    preserveUserPitch: preserveExtractedPitches,
  });

  return {
    title: draftProject.title,
    notes: calibrated.notes,
    lanes: calibrated.lanes,
    recommendation: calibrated.recommendation,
    usedMidiGuide,
    matchedWindow,
  };
}
