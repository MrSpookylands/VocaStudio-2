export interface LyricSourceCandidate {
  source: string;
  text: string;
  priority: number;
  isEditorial?: boolean;
}

export interface LyricSourceAttempt {
  source: string;
  status: 'matched' | 'blocked' | 'empty' | 'error';
  text?: string | null;
  priority: number;
  isEditorial?: boolean;
}

export interface LyricSourceSummary {
  source: string;
  status: 'matched' | 'blocked' | 'empty' | 'error';
  lineCount: number;
  agreementPct?: number;
  fullLyrics?: string;
}

export interface LyricDisputedLine {
  lineIndex: number;
  chosenText: string;
  chosenSource: string;
  alternatives: Array<{ source: string; text: string }>;
}

export interface LyricConsensusInfo {
  sourcesChecked: number;
  sourcesMatched: number;
  agreementPct: number;
  disputedCount: number;
  sources: LyricSourceSummary[];
  disputedLines: LyricDisputedLine[];
}

export interface ConsensusReconcileResult {
  plainLyrics: string | null;
  lyricsSource: string | null;
  consensus: LyricConsensusInfo;
}

function cleanLyricLine(raw: string): string | null {
  let line = raw
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!line) return null;
  // Drop section labels like [Chorus], [Verse 1: Artist], (Bridge)
  if (/^\[[^\]]{1,80}\]$/.test(line)) return null;
  if (/^\((?:verse|chorus|bridge|intro|outro|pre-chorus|hook|instrumental|guitar solo|solo)(?:\s+\d+)?\)$/i.test(line)) {
    return null;
  }
  // Drop common aggregator boilerplate
  if (/^(?:paroles de la chanson|you might also like|read more|embed|translations|submit corrections|lyrics powered by)/i.test(line)) {
    return null;
  }
  if (/^\d+\s+contributors?$/i.test(line)) return null;
  // Drop bare multiplier tags left on their own line
  if (/^[x×]\s*\d+$/i.test(line)) return null;
  // Clean leading/trailing bullet or musical symbols
  line = line.replace(/^[\u2669-\u266f·•]+\s*/, '').replace(/\s*[\u2669-\u266f·•]+$/, '').trim();
  return line.length > 0 ? line : null;
}

export function splitLyricLines(rawText: string | null | undefined): string[] {
  if (!rawText) return [];
  const out: string[] = [];
  for (const raw of rawText.split(/\r?\n/)) {
    const cleaned = cleanLyricLine(raw);
    if (cleaned) out.push(cleaned);
  }
  return out;
}

export function normalizeForComparison(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[^a-z0-9'\u3040-\u30ff\u3400-\u9faf\s]+/g, ' ')
    .replace(/'+/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeWord(raw: string): string {
  return normalizeForComparison(raw).replace(/'/g, '');
}

function wordTokens(line: string): string[] {
  return line
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen > 120) {
    // Fast token overlap fallback for extraordinarily long lines
    const sa = new Set(a.split(' '));
    const sb = new Set(b.split(' '));
    let inter = 0;
    for (const tok of sa) if (sb.has(tok)) inter++;
    return Math.round((1 - (2 * inter) / Math.max(1, sa.size + sb.size)) * maxLen);
  }
  let prev = new Uint16Array(b.length + 1);
  let curr = new Uint16Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[b.length];
}

export function lineSimilarity(a: string, b: string): number {
  const na = normalizeForComparison(a);
  const nb = normalizeForComparison(b);
  if (!na && !nb) return 1;
  if (!na || !nb) return 0;
  if (na === nb) return 1;

  const dist = levenshtein(na, nb);
  const charSim = 1 - dist / Math.max(na.length, nb.length);

  const wa = na.split(' ').filter(Boolean);
  const wb = nb.split(' ').filter(Boolean);
  const setA = new Set(wa);
  const setB = new Set(wb);
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  const dice = (2 * inter) / Math.max(1, setA.size + setB.size);

  return Math.max(charSim, charSim * 0.55 + dice * 0.45);
}

/**
 * Aligns a candidate source's lines onto anchor lines using banded Needleman-Wunsch DP
 * so an extra header, repeated line, or missing line never shifts later comparisons.
 */
function alignLinesToAnchor(
  anchorLines: string[],
  candLines: string[]
): Array<number | null> {
  const n = anchorLines.length;
  const m = candLines.length;
  if (n === 0) return [];
  if (m === 0) return new Array<number | null>(n).fill(null);

  // Guard huge DP allocations
  if (n * m > 180000) {
    const map = new Array<number | null>(n).fill(null);
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      let bestJ = -1;
      let bestSim = 0.42;
      const hi = Math.min(m, cursor + 12);
      for (let j = cursor; j < hi; j++) {
        const s = lineSimilarity(anchorLines[i], candLines[j]);
        if (s > bestSim) {
          bestSim = s;
          bestJ = j;
        }
      }
      if (bestJ >= 0) {
        map[i] = bestJ;
        cursor = bestJ + 1;
      }
    }
    return map;
  }

  const gapPenalty = -0.35;
  const dp = new Float32Array((n + 1) * (m + 1));
  const trace = new Uint8Array((n + 1) * (m + 1)); // 1=diag, 2=up(skip anchor), 3=left(skip cand)
  const stride = m + 1;

  for (let i = 1; i <= n; i++) {
    dp[i * stride] = i * gapPenalty;
    trace[i * stride] = 2;
  }
  for (let j = 1; j <= m; j++) {
    dp[j] = j * gapPenalty;
    trace[j] = 3;
  }

  for (let i = 1; i <= n; i++) {
    const ai = anchorLines[i - 1];
    for (let j = 1; j <= m; j++) {
      const sim = lineSimilarity(ai, candLines[j - 1]);
      // Reward matches strongly above 0.36; allow weak-match substitution for misheard accented lines
      const matchScore = sim >= 0.36 ? sim * 1.4 - 0.15 : -0.6;
      const diag = dp[(i - 1) * stride + (j - 1)] + matchScore;
      const up = dp[(i - 1) * stride + j] + gapPenalty;
      const left = dp[i * stride + (j - 1)] + gapPenalty;

      const idx = i * stride + j;
      if (diag >= up && diag >= left) {
        dp[idx] = diag;
        trace[idx] = 1;
      } else if (up >= left) {
        dp[idx] = up;
        trace[idx] = 2;
      } else {
        dp[idx] = left;
        trace[idx] = 3;
      }
    }
  }

  const mapping = new Array<number | null>(n).fill(null);
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const t = trace[i * stride + j];
    if (i > 0 && j > 0 && t === 1) {
      const sim = lineSimilarity(anchorLines[i - 1], candLines[j - 1]);
      if (sim >= 0.34) {
        mapping[i - 1] = j - 1;
      }
      i--;
      j--;
    } else if (i > 0 && (j === 0 || t === 2)) {
      i--;
    } else {
      j--;
    }
  }
  return mapping;
}

function chooseWordLevelConsensus(
  variants: Array<{ source: string; text: string; priority: number; isEditorial: boolean }>
): string | null {
  if (variants.length < 3) return null;
  const tokenized = variants.map((v) => ({
    ...v,
    tokens: wordTokens(v.text),
  }));
  // Word-by-word voting is safe and clean when aligned lines have identical word count
  const counts = new Map<number, number>();
  for (const t of tokenized) {
    counts.set(t.tokens.length, (counts.get(t.tokens.length) ?? 0) + 1);
  }
  let modeLen = -1;
  let modeFreq = 0;
  for (const [len, freq] of counts.entries()) {
    if (freq > modeFreq) {
      modeFreq = freq;
      modeLen = len;
    }
  }
  if (modeLen <= 0 || modeFreq < 3) return null;

  const sameLen = tokenized.filter((t) => t.tokens.length === modeLen);
  const outTokens: string[] = [];

  for (let w = 0; w < modeLen; w++) {
    const buckets = new Map<
      string,
      { votes: number; weight: number; bestToken: string; bestPriority: number }
    >();
    for (const s of sameLen) {
      const rawTok = s.tokens[w];
      const key = normalizeWord(rawTok) || rawTok.toLowerCase();
      const prev = buckets.get(key);
      const srcWeight = 1 + s.priority * 0.08 + (s.isEditorial ? 0.12 : 0);
      if (prev) {
        prev.votes += 1;
        prev.weight += srcWeight;
        if (s.priority > prev.bestPriority) {
          prev.bestToken = rawTok;
          prev.bestPriority = s.priority;
        }
      } else {
        buckets.set(key, {
          votes: 1,
          weight: srcWeight,
          bestToken: rawTok,
          bestPriority: s.priority,
        });
      }
    }
    let best = { votes: -1, weight: -1, bestToken: sameLen[0].tokens[w] };
    for (const b of buckets.values()) {
      if (
        b.votes > best.votes ||
        (b.votes === best.votes && b.weight > best.weight)
      ) {
        best = b;
      }
    }
    outTokens.push(best.bestToken);
  }

  return outTokens.join(' ');
}

function chooseAnchorSource(
  matched: Array<{ source: string; lines: string[]; priority: number; isEditorial: boolean }>
): number {
  const counts = matched.map((m) => m.lines.length).sort((a, b) => a - b);
  const medianLen = counts[Math.floor(counts.length / 2)] ?? 0;

  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < matched.length; i++) {
    const m = matched[i];
    const lenRatio =
      medianLen > 0
        ? Math.min(m.lines.length, medianLen) / Math.max(m.lines.length, medianLen)
        : 1;
    const score =
      (m.isEditorial ? 3.0 : 0) +
      m.priority * 0.8 +
      lenRatio * 2.5 +
      (m.lines.length >= 6 ? 0.5 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Reconciles lyrics across multiple independent sources using DP line alignment,
 * majority voting, word-level voting on 3+ matching-length lines, and editorial tie-breaking.
 * Never skips or truncates opening lines.
 */
export function reconcileLyricsConsensus(
  attempts: LyricSourceAttempt[]
): ConsensusReconcileResult {
  const matchedRaw = attempts
    .map((a) => ({
      ...a,
      lines: a.status === 'matched' ? splitLyricLines(a.text) : [],
    }))
    .filter((a) => a.lines.length > 0 && a.text);

  if (matchedRaw.length === 0) {
    return {
      plainLyrics: null,
      lyricsSource: null,
      consensus: {
        sourcesChecked: attempts.length,
        sourcesMatched: 0,
        agreementPct: 0,
        disputedCount: 0,
        sources: attempts.map((a) => ({
          source: a.source,
          status: a.status === 'matched' ? 'empty' : a.status,
          lineCount: 0,
        })),
        disputedLines: [],
      },
    };
  }

  const matched = matchedRaw.map((m) => ({
    source: m.source,
    lines: m.lines,
    priority: m.priority,
    isEditorial: Boolean(m.isEditorial),
    fullLyrics: m.lines.join('\n'),
  }));

  if (matched.length === 1) {
    const only = matched[0];
    return {
      plainLyrics: only.fullLyrics,
      lyricsSource: only.source,
      consensus: {
        sourcesChecked: attempts.length,
        sourcesMatched: 1,
        agreementPct: 100,
        disputedCount: 0,
        sources: attempts.map((a) => {
          if (a.source === only.source) {
            return {
              source: a.source,
              status: 'matched',
              lineCount: only.lines.length,
              agreementPct: 100,
              fullLyrics: only.fullLyrics,
            };
          }
          return {
            source: a.source,
            status: a.status === 'matched' ? 'empty' : a.status,
            lineCount: 0,
          };
        }),
        disputedLines: [],
      },
    };
  }

  const anchorIdx = chooseAnchorSource(matched);
  const anchor = matched[anchorIdx];
  const alignments = matched.map((src, idx) =>
    idx === anchorIdx
      ? anchor.lines.map((_, li) => li)
      : alignLinesToAnchor(anchor.lines, src.lines)
  );

  const finalLines: string[] = [];
  const disputedLines: LyricDisputedLine[] = [];
  const agreedCounts = new Array<number>(matched.length).fill(0);
  const comparableCounts = new Array<number>(matched.length).fill(0);
  let agreedLineTotal = 0;

  for (let li = 0; li < anchor.lines.length; li++) {
    const variants: Array<{
      sourceIdx: number;
      source: string;
      text: string;
      norm: string;
      priority: number;
      isEditorial: boolean;
    }> = [];

    for (let si = 0; si < matched.length; si++) {
      const candIdx = alignments[si][li];
      if (candIdx === null || candIdx === undefined) continue;
      const text = matched[si].lines[candIdx];
      if (!text) continue;
      variants.push({
        sourceIdx: si,
        source: matched[si].source,
        text,
        norm: normalizeForComparison(text),
        priority: matched[si].priority,
        isEditorial: matched[si].isEditorial,
      });
    }

    if (variants.length === 0) {
      finalLines.push(anchor.lines[li]);
      agreedLineTotal++;
      continue;
    }

    // Group identical normalized variants for majority voting
    const groups = new Map<
      string,
      {
        votes: number;
        weight: number;
        bestText: string;
        bestSource: string;
        bestPriority: number;
        sources: string[];
      }
    >();

    for (const v of variants) {
      const prev = groups.get(v.norm);
      const srcWeight = 1 + v.priority * 0.08 + (v.isEditorial ? 0.14 : 0);
      if (prev) {
        prev.votes += 1;
        prev.weight += srcWeight;
        prev.sources.push(v.source);
        if (v.priority > prev.bestPriority) {
          prev.bestText = v.text;
          prev.bestSource = v.source;
          prev.bestPriority = v.priority;
        }
      } else {
        groups.set(v.norm, {
          votes: 1,
          weight: srcWeight,
          bestText: v.text,
          bestSource: v.source,
          bestPriority: v.priority,
          sources: [v.source],
        });
      }
    }

    let winner = {
      votes: -1,
      weight: -1,
      bestText: variants[0].text,
      bestSource: variants[0].source,
      bestPriority: variants[0].priority,
      norm: variants[0].norm,
    };
    for (const [norm, g] of groups.entries()) {
      if (
        g.votes > winner.votes ||
        (g.votes === winner.votes && g.weight > winner.weight)
      ) {
        winner = { ...g, norm };
      }
    }

    let chosenText = winner.bestText;
    let chosenSource = winner.bestSource;

    // If every source disagreed on the full line and 3+ sources have the same word count,
    // combine per-word majority votes to eliminate isolated single-word accent mishearings.
    if (groups.size > 1 && variants.length >= 3 && winner.votes < Math.ceil(variants.length / 2) + 1) {
      const wordConsensus = chooseWordLevelConsensus(variants);
      if (wordConsensus) {
        const wcNorm = normalizeForComparison(wordConsensus);
        if (wcNorm && wcNorm !== winner.norm) {
          chosenText = wordConsensus;
          chosenSource = `${variants.length}-source consensus`;
        }
      }
    }

    const chosenNorm = normalizeForComparison(chosenText);
    finalLines.push(chosenText);

    if (groups.size === 1) {
      agreedLineTotal++;
    } else if (winner.votes > 1 && winner.votes >= variants.length / 2) {
      agreedLineTotal += winner.votes / variants.length;
    }

    for (const v of variants) {
      comparableCounts[v.sourceIdx]++;
      if (v.norm === chosenNorm || lineSimilarity(v.text, chosenText) >= 0.92) {
        agreedCounts[v.sourceIdx]++;
      }
    }

    // Track meaningful wording differences so the user can swap disputed lines in 1 click
    const altMap = new Map<string, { source: string; text: string }>();
    for (const v of variants) {
      if (v.norm !== chosenNorm && !altMap.has(v.norm)) {
        altMap.set(v.norm, { source: v.source, text: v.text });
      }
    }
    if (altMap.size > 0) {
      disputedLines.push({
        lineIndex: li,
        chosenText,
        chosenSource,
        alternatives: Array.from(altMap.values()),
      });
    }
  }

  const totalAnchorLines = Math.max(1, anchor.lines.length);
  const agreementPct = Math.round(
    Math.max(0, Math.min(100, (agreedLineTotal / totalAnchorLines) * 100))
  );

  const sources: LyricSourceSummary[] = attempts.map((a) => {
    const mIdx = matched.findIndex((m) => m.source === a.source);
    if (mIdx === -1) {
      return {
        source: a.source,
        status: a.status === 'matched' ? 'empty' : a.status,
        lineCount: 0,
      };
    }
    const comp = Math.max(1, comparableCounts[mIdx]);
    const pct = Math.round((agreedCounts[mIdx] / comp) * 100);
    return {
      source: a.source,
      status: 'matched',
      lineCount: matched[mIdx].lines.length,
      agreementPct: pct,
      fullLyrics: matched[mIdx].fullLyrics,
    };
  });

  const lyricsSource =
    matched.length >= 2
      ? `Consensus (${matched.map((m) => m.source).join(' + ')})`
      : matched[0].source;

  return {
    plainLyrics: finalLines.join('\n'),
    lyricsSource,
    consensus: {
      sourcesChecked: attempts.length,
      sourcesMatched: matched.length,
      agreementPct,
      disputedCount: disputedLines.length,
      sources,
      disputedLines,
    },
  };
}

/**
 * Maps consensus-verified lyrics back onto synced LRC timestamps line-by-line
 * so users keep accurate timing AND verified words without skipping opening lines.
 */
export function applyConsensusToLrcLines<
  T extends { startSec: number; endSec: number; text: string }
>(lrcLines: T[], consensusPlainLyrics: string | null | undefined): T[] {
  if (!lrcLines.length) return lrcLines;
  const consensusLines = splitLyricLines(consensusPlainLyrics);
  if (consensusLines.length === 0) return lrcLines;

  const lrcTexts = lrcLines.map((l) => l.text);
  const alignment = alignLinesToAnchor(lrcTexts, consensusLines);

  return lrcLines.map((entry, idx) => {
    const mappedIdx = alignment[idx];
    if (mappedIdx === null || mappedIdx === undefined) return entry;
    const verified = consensusLines[mappedIdx];
    if (!verified) return entry;
    const sim = lineSimilarity(entry.text, verified);
    // Replace misheard words while guarding against unrelated misaligned lines
    if (sim >= 0.42) {
      return { ...entry, text: verified };
    }
    return entry;
  });
}
