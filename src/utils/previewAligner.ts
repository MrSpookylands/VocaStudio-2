import type { LrcTimedLine, PitchPoint } from '../types/studio';
import type { ExtractedPitchNote } from './yinPitchTracker';

export interface LrcWindowMatch {
  matchedLines: LrcTimedLine[];
  windowStartSec: number;
  windowEndSec: number;
  isExcerpt: boolean;
  score: number;
}

const BIN_SEC = 0.25;

function estimateSyllableCountForLine(text: string): number {
  const words = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let total = 0;
  for (const raw of words) {
    const clean = raw.toLowerCase().replace(/[^a-z0-9'\u3040-\u30ff\u4e00-\u9faf]/g, '');
    if (!clean) continue;
    // Japanese / CJK characters roughly map 1 char -> 1 mora
    if (/[\u3040-\u30ff\u4e00-\u9faf]/.test(clean)) {
      total += Math.max(1, clean.replace(/[ーッっん]/g, '').length || clean.length);
      continue;
    }
    const groups = clean.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').match(/[aeiouy]{1,2}/g);
    total += Math.max(1, groups ? groups.length : 1);
  }
  return Math.max(1, total);
}

function getNoteTimingSec(
  note: ExtractedPitchNote,
  beatsPerSec: number
): { startSec: number; endSec: number; durationSec: number } {
  if (
    typeof note.startSec === 'number' &&
    Number.isFinite(note.startSec) &&
    typeof note.durationSec === 'number' &&
    Number.isFinite(note.durationSec) &&
    note.durationSec > 0
  ) {
    const startSec = Math.max(0, note.startSec);
    const durationSec = Math.max(0.05, note.durationSec);
    return { startSec, endSec: startSec + durationSec, durationSec };
  }
  const safeBps = Math.max(0.5, beatsPerSec);
  const startSec = Math.max(0, note.startBeat / safeBps);
  const durationSec = Math.max(0.05, note.durationBeats / safeBps);
  return { startSec, endSec: startSec + durationSec, durationSec };
}

function buildActivityBins(
  intervals: Array<{ start: number; end: number }>,
  binCount: number,
  windowDurationSec: number
): Float32Array {
  const bins = new Float32Array(binCount);
  if (binCount <= 0 || windowDurationSec <= 0) return bins;
  for (const iv of intervals) {
    const s = Math.max(0, Math.min(windowDurationSec, iv.start));
    const e = Math.max(0, Math.min(windowDurationSec, iv.end));
    if (e <= s) continue;
    const i0 = Math.max(0, Math.floor(s / BIN_SEC));
    const i1 = Math.min(binCount - 1, Math.floor((e - 1e-4) / BIN_SEC));
    for (let i = i0; i <= i1; i++) {
      bins[i] = 1;
    }
  }
  return bins;
}

function findLargeGapStarts(
  intervals: Array<{ start: number; end: number }>,
  minGapSec: number
): number[] {
  const gaps: number[] = [];
  for (let i = 1; i < intervals.length; i++) {
    const gap = intervals[i].start - intervals[i - 1].end;
    if (gap >= minGapSec) {
      gaps.push((intervals[i - 1].end + intervals[i].start) * 0.5);
    }
  }
  return gaps;
}

export function findBestLrcWindowForPreview(
  lrcLines: LrcTimedLine[],
  pitchNotes: ExtractedPitchNote[],
  previewDurationSec: number,
  bpm = 120
): LrcWindowMatch {
  const sorted = [...lrcLines]
    .filter(
      (l) =>
        l &&
        typeof l.text === 'string' &&
        l.text.trim().length > 0 &&
        Number.isFinite(l.startSec) &&
        Number.isFinite(l.endSec) &&
        l.endSec > l.startSec
    )
    .sort((a, b) => a.startSec - b.startSec);

  if (sorted.length === 0) {
    return {
      matchedLines: [],
      windowStartSec: 0,
      windowEndSec: Math.max(0, previewDurationSec),
      isExcerpt: false,
      score: 0,
    };
  }

  const beatsPerSec = Math.max(40, bpm) / 60;
  const noteIntervals = pitchNotes
    .map((n) => {
      const t = getNoteTimingSec(n, beatsPerSec);
      return { start: t.startSec, end: t.endSec };
    })
    .sort((a, b) => a.start - b.start);

  const inferredPreviewEnd =
    noteIntervals.length > 0 ? noteIntervals[noteIntervals.length - 1].end + 0.5 : 0;
  const safePreviewDur = Math.max(
    previewDurationSec > 0 ? previewDurationSec : 0,
    inferredPreviewEnd
  );

  const lrcStart = sorted[0].startSec;
  const lrcEnd = sorted[sorted.length - 1].endSec;
  const lrcSpan = lrcEnd - lrcStart;

  // If the full LRC fits within the audio duration (plus a small buffer), use the whole song.
  if (safePreviewDur <= 0 || lrcSpan <= safePreviewDur + 8) {
    return {
      matchedLines: sorted,
      windowStartSec: lrcStart,
      windowEndSec: lrcEnd,
      isExcerpt: false,
      score: 1,
    };
  }

  const binCount = Math.max(8, Math.ceil(safePreviewDur / BIN_SEC));
  const noteBins = buildActivityBins(noteIntervals, binCount, safePreviewDur);
  const previewVocalStart = noteIntervals.length > 0 ? noteIntervals[0].start : 0;
  const previewGapMids = findLargeGapStarts(noteIntervals, 0.75);
  const noteCount = Math.max(1, pitchNotes.length);

  let bestMatch: LrcWindowMatch = {
    matchedLines: sorted.slice(0, Math.min(sorted.length, 6)),
    windowStartSec: lrcStart,
    windowEndSec: Math.min(lrcEnd, lrcStart + safePreviewDur),
    isExcerpt: true,
    score: -Infinity,
  };

  const offsets = previewVocalStart >= 0.4 ? [0, previewVocalStart] : [0];

  for (let i = 0; i < sorted.length; i++) {
    for (const leadOffset of offsets) {
      const wStart = Math.max(0, sorted[i].startSec - leadOffset);
      const wEnd = wStart + safePreviewDur;

      // Include lines that meaningfully overlap the preview window
      const candidates = sorted.filter((line) => {
        const overlap = Math.min(line.endSec, wEnd + 0.4) - Math.max(line.startSec, wStart - 0.35);
        return overlap >= Math.min(0.45, (line.endSec - line.startSec) * 0.35);
      });
      if (candidates.length === 0) continue;

      const candIntervals = candidates.map((l) => ({
        start: l.startSec - wStart,
        end: l.endSec - wStart,
      }));
      const candBins = buildActivityBins(candIntervals, binCount, safePreviewDur);

      let bothActive = 0;
      let bothSilent = 0;
      let noteActive = 0;
      let candActive = 0;
      for (let b = 0; b < binCount; b++) {
        const na = noteBins[b] > 0.5;
        const ca = candBins[b] > 0.5;
        if (na) noteActive++;
        if (ca) candActive++;
        if (na && ca) bothActive++;
        if (!na && !ca) bothSilent++;
      }

      const dice = (2 * bothActive) / Math.max(1, noteActive + candActive);
      const silentRatio = bothSilent / Math.max(1, binCount);

      // Phrase start alignment against the first detected vocal onset
      const firstShiftStart = candidates[0].startSec - wStart;
      const onsetDiff = Math.abs(firstShiftStart - previewVocalStart);
      const onsetScore = Math.max(0, 1 - onsetDiff / 3.0);

      // Compare internal breath/instrumental breaks against LRC line gaps
      let gapMatchScore = 0.5;
      if (previewGapMids.length > 0) {
        const candGapMids = findLargeGapStarts(candIntervals, 0.75);
        if (candGapMids.length > 0) {
          let hits = 0;
          for (const gm of previewGapMids) {
            const closest = candGapMids.reduce(
              (best, c) => Math.min(best, Math.abs(c - gm)),
              Infinity
            );
            if (closest <= 1.1) hits++;
          }
          gapMatchScore = hits / previewGapMids.length;
        } else {
          gapMatchScore = 0.15;
        }
      }

      // Check syllable count plausibility versus detected vocal notes
      const estSyllables = candidates.reduce(
        (sum, line) => sum + estimateSyllableCountForLine(line.text),
        0
      );
      const ratio = estSyllables / noteCount;
      let densityScore = 0;
      if (ratio >= 0.55 && ratio <= 1.85) {
        densityScore = 1 - Math.abs(Math.log2(ratio)) * 0.45;
      } else {
        densityScore = Math.max(0, 0.5 - Math.abs(Math.log2(Math.max(0.15, ratio))) * 0.35);
      }

      // Small deterministic tie-breaker preferring earlier chorus occurrences
      const earlierBonus = 0.02 * (1 - i / Math.max(1, sorted.length));

      const score =
        dice * 0.44 +
        silentRatio * 0.16 +
        onsetScore * 0.16 +
        gapMatchScore * 0.12 +
        Math.max(0, densityScore) * 0.12 +
        earlierBonus;

      if (score > bestMatch.score) {
        bestMatch = {
          matchedLines: candidates,
          windowStartSec: Number(wStart.toFixed(2)),
          windowEndSec: Number(wEnd.toFixed(2)),
          isExcerpt: true,
          score: Number(score.toFixed(4)),
        };
      }
    }
  }

  return bestMatch;
}

function interpCentsAtRatio(pts: PitchPoint[], ratio: number): number {
  if (pts.length === 0) return 0;
  if (ratio <= pts[0].offsetRatio) return pts[0].cents;
  if (ratio >= pts[pts.length - 1].offsetRatio) return pts[pts.length - 1].cents;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (ratio <= b.offsetRatio) {
      const span = Math.max(1e-6, b.offsetRatio - a.offsetRatio);
      const t = (ratio - a.offsetRatio) / span;
      return a.cents + (b.cents - a.cents) * t;
    }
  }
  return pts[pts.length - 1].cents;
}

/**
 * Slices a note's pitch bend contour cleanly over [startRatio, endRatio]
 * and remaps the extracted slice to [0..1] without losing scoops, slides, or vibrato.
 */
export function slicePitchContour(
  points: PitchPoint[] | undefined,
  startRatio: number,
  endRatio: number
): PitchPoint[] {
  const s = Math.max(0, Math.min(1, startRatio));
  const e = Math.max(s + 0.001, Math.min(1, endRatio));
  const span = e - s;
  if (!points || points.length < 2) {
    return [
      { offsetRatio: 0, cents: 0 },
      { offsetRatio: 1, cents: 0 },
    ];
  }
  const sorted = [...points]
    .filter((p) => Number.isFinite(p.offsetRatio) && Number.isFinite(p.cents))
    .sort((a, b) => a.offsetRatio - b.offsetRatio);
  if (sorted.length < 2) {
    return [
      { offsetRatio: 0, cents: 0 },
      { offsetRatio: 1, cents: 0 },
    ];
  }

  const out: PitchPoint[] = [
    { offsetRatio: 0, cents: Math.round(Math.max(-240, Math.min(240, interpCentsAtRatio(sorted, s)))) },
  ];
  for (const pt of sorted) {
    if (pt.offsetRatio > s + 0.002 && pt.offsetRatio < e - 0.002) {
      out.push({
        offsetRatio: Number(((pt.offsetRatio - s) / span).toFixed(3)),
        cents: Math.round(Math.max(-240, Math.min(240, pt.cents))),
      });
    }
  }
  out.push({
    offsetRatio: 1,
    cents: Math.round(Math.max(-240, Math.min(240, interpCentsAtRatio(sorted, e)))),
  });
  return out;
}

export function mergePitchContours(
  group: ExtractedPitchNote[],
  dominantMidi: number
): PitchPoint[] {
  if (group.length === 1) {
    return group[0].pitchPoints && group[0].pitchPoints.length >= 2
      ? group[0].pitchPoints.map((pt) => ({
          offsetRatio: Math.max(0, Math.min(1, pt.offsetRatio)),
          cents: Math.round(Math.max(-240, Math.min(240, pt.cents))),
        }))
      : [
          { offsetRatio: 0, cents: 0 },
          { offsetRatio: 1, cents: 0 },
        ];
  }

  const startBeat = group[0].startBeat;
  const endBeat =
    group[group.length - 1].startBeat + group[group.length - 1].durationBeats;
  const span = Math.max(0.05, endBeat - startBeat);
  const rawPts: PitchPoint[] = [];

  for (const n of group) {
    const semiOffsetCents = (n.midiPitch - dominantMidi) * 100;
    const pts =
      n.pitchPoints && n.pitchPoints.length >= 2
        ? n.pitchPoints
        : [
            { offsetRatio: 0, cents: 0 },
            { offsetRatio: 1, cents: 0 },
          ];
    for (const pt of pts) {
      const absBeat = n.startBeat + pt.offsetRatio * n.durationBeats;
      const ratio = Math.max(0, Math.min(1, (absBeat - startBeat) / span));
      const cents = Math.round(
        Math.max(-240, Math.min(240, semiOffsetCents + pt.cents))
      );
      rawPts.push({ offsetRatio: Number(ratio.toFixed(3)), cents });
    }
  }

  rawPts.sort((a, b) => a.offsetRatio - b.offsetRatio);

  // Downsample to at most 24 cleanly spaced contour control points
  if (rawPts.length <= 24) return rawPts;
  const out: PitchPoint[] = [];
  for (let i = 0; i < 24; i++) {
    const idx = Math.round((i / 23) * (rawPts.length - 1));
    out.push(rawPts[idx]);
  }
  out[0].offsetRatio = 0;
  out[out.length - 1].offsetRatio = 1;
  return out;
}

function collapseGroup(group: ExtractedPitchNote[], minNoteBeats: number): ExtractedPitchNote {
  if (group.length === 1) return { ...group[0] };

  const startBeat = group[0].startBeat;
  const endBeat =
    group[group.length - 1].startBeat + group[group.length - 1].durationBeats;
  const durationBeats = Math.max(minNoteBeats, endBeat - startBeat);

  const pitchWeights = new Map<number, number>();
  let totalDur = 0;
  let velWeighted = 0;
  let confWeighted = 0;
  let bestVibrato = group[0].vibrato;
  let bestVibWeight = -1;

  for (const n of group) {
    const w = Math.max(0.05, n.durationBeats);
    totalDur += w;
    velWeighted += n.velocity * w;
    confWeighted += n.confidence * w;
    const rounded = Math.round(n.midiPitch);
    pitchWeights.set(rounded, (pitchWeights.get(rounded) ?? 0) + w);
    const vibScore = n.vibrato.depthCents * Math.min(2, w);
    if (vibScore > bestVibWeight) {
      bestVibWeight = vibScore;
      bestVibrato = n.vibrato;
    }
  }

  let dominantMidi = group[0].midiPitch;
  let bestPitchW = -1;
  for (const [midi, w] of pitchWeights.entries()) {
    if (w > bestPitchW) {
      bestPitchW = w;
      dominantMidi = midi;
    }
  }

  const startSec = group[0].startSec;
  const lastSec = group[group.length - 1];
  const durationSec =
    typeof startSec === 'number' &&
    typeof lastSec.startSec === 'number' &&
    typeof lastSec.durationSec === 'number'
      ? Math.max(0.05, lastSec.startSec + lastSec.durationSec - startSec)
      : undefined;

  return {
    startBeat: Number(startBeat.toFixed(3)),
    durationBeats: Number(durationBeats.toFixed(3)),
    startSec,
    durationSec,
    midiPitch: dominantMidi,
    velocity: Math.round(velWeighted / Math.max(0.05, totalDur)),
    pitchPoints: mergePitchContours(group, dominantMidi),
    vibrato: { ...bestVibrato },
    confidence: Number((confWeighted / Math.max(0.05, totalDur)).toFixed(3)),
  };
}

/**
 * Aligns a lyric line's syllable count strictly onto that line's extracted vocal notes.
 * Never compacts internal pauses and never imposes an artificial upper duration cap.
 */
export function alignLineTokensToPitchNotes(
  lineNotes: ExtractedPitchNote[],
  tokenCount: number,
  minNoteBeats = 0.125
): ExtractedPitchNote[] {
  if (tokenCount <= 0 || lineNotes.length === 0) return [];
  const sorted = [...lineNotes].sort((a, b) => a.startBeat - b.startBeat);

  if (sorted.length === tokenCount) {
    return sorted.map((n) => ({ ...n }));
  }

  // More detected notes than syllables: merge adjacent shortest/closest-pitch pairs
  // so sustained melismas stretch into long accurate blocks across [first.start, last.end].
  if (sorted.length > tokenCount) {
    const groups: ExtractedPitchNote[][] = sorted.map((n) => [n]);
    while (groups.length > tokenCount) {
      let bestMergeIdx = 0;
      let bestCost = Infinity;

      for (let i = 0; i < groups.length - 1; i++) {
        const left = groups[i];
        const right = groups[i + 1];
        const leftLast = left[left.length - 1];
        const rightFirst = right[0];
        const leftDur = leftLast.startBeat + leftLast.durationBeats - left[0].startBeat;
        const rightDur = rightFirst.startBeat + rightFirst.durationBeats - rightFirst.startBeat;
        const gap = Math.max(
          0,
          rightFirst.startBeat - (leftLast.startBeat + leftLast.durationBeats)
        );
        const pitchDiff = Math.abs(rightFirst.midiPitch - leftLast.midiPitch);

        // Prefer absorbing short passing notes and near-pitch melismas; resist bridging long rests
        const shortBonus = Math.min(leftDur, rightDur);
        const gapPenalty = gap > 0.75 ? 4.0 + gap * 2.0 : gap * 1.4;
        const pitchPenalty = pitchDiff * 0.28;
        const durPenalty = (leftDur + rightDur) * 0.22;
        const cost = shortBonus * 0.65 + gapPenalty + pitchPenalty + durPenalty;

        if (cost < bestCost) {
          bestCost = cost;
          bestMergeIdx = i;
        }
      }

      const merged = [...groups[bestMergeIdx], ...groups[bestMergeIdx + 1]];
      groups.splice(bestMergeIdx, 2, merged);
    }

    return groups.map((g) => collapseGroup(g, minNoteBeats));
  }

  // Fewer detected notes than syllables: split ONLY the longest sustained notes
  // proportionally within their exact original span (no flat pattern tiling).
  const splitCounts = new Array<number>(sorted.length).fill(1);
  let totalSlots = sorted.length;
  const hardMinDur = Math.max(0.08, minNoteBeats * 0.55);

  while (totalSlots < tokenCount) {
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < sorted.length; i++) {
      const nextCount = splitCounts[i] + 1;
      const nextDur = sorted[i].durationBeats / nextCount;
      if (nextDur < hardMinDur) continue;
      const score = sorted[i].durationBeats / splitCounts[i];
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) {
      // Last resort if the line is ultra-fast: split the longest slot anyway
      let longestIdx = 0;
      for (let i = 1; i < sorted.length; i++) {
        if (
          sorted[i].durationBeats / splitCounts[i] >
          sorted[longestIdx].durationBeats / splitCounts[longestIdx]
        ) {
          longestIdx = i;
        }
      }
      splitCounts[longestIdx]++;
      totalSlots++;
      continue;
    }
    splitCounts[bestIdx]++;
    totalSlots++;
  }

  const out: ExtractedPitchNote[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const base = sorted[i];
    const count = splitCounts[i];
    const subDur = base.durationBeats / count;
    const subSec =
      typeof base.durationSec === 'number' ? base.durationSec / count : undefined;
    for (let s = 0; s < count; s++) {
      out.push({
        ...base,
        startBeat: Number((base.startBeat + s * subDur).toFixed(3)),
        durationBeats: Number(Math.max(0.06, subDur).toFixed(3)),
        startSec:
          typeof base.startSec === 'number' && typeof subSec === 'number'
            ? base.startSec + s * subSec
            : undefined,
        durationSec: subSec,
        pitchPoints:
          count === 1
            ? base.pitchPoints
            : slicePitchContour(base.pitchPoints, s / count, (s + 1) / count),
        vibrato:
          s === count - 1
            ? { ...base.vibrato }
            : { ...base.vibrato, depthCents: 0 },
      });
    }
  }
  return out;
}
