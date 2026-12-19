import type { LrcTimedLine } from '../types/studio';

function estimateLineVocalUnits(text: string): number {
  const cjkMatches = text.match(/[\u3040-\u30ff\u3400-\u9faf]/g);
  const cjkUnits = cjkMatches ? Math.ceil(cjkMatches.length / 1.6) : 0;
  const latinWords = text
    .replace(/[\u3040-\u30ff\u3400-\u9faf]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, cjkUnits + latinWords);
}

function isNonLyricMarker(text: string): boolean {
  const cleaned = text
    .replace(/[\u2669-\u266f\u266a\u266b\u266c.,!?;:\-–—_()[\]{}"'…·•*~`/\\|]+/g, '')
    .trim();
  if (!cleaned) return true;
  if (/^(instrumental|intro|outro|interlude|music|break|solo)$/i.test(cleaned)) {
    return true;
  }
  return false;
}

export function stripLrcMarkup(text: string): string {
  return text
    .replace(/\[[^\]]+\]/g, '')
    .replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseLrcText(
  lrcText: string,
  fallbackDurationSec?: number
): {
  title?: string;
  artist?: string;
  album?: string;
  lines: LrcTimedLine[];
  plainLyrics: string;
} {
  let title: string | undefined;
  let artist: string | undefined;
  let album: string | undefined;
  let offsetMs = 0;
  const rawEntries: Array<{ startSec: number; text: string }> = [];

  for (const rawLine of lrcText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const ti = trimmed.match(/^\[ti:([^\]]+)\]$/i);
    if (ti) {
      title = ti[1].trim();
      continue;
    }
    const ar = trimmed.match(/^\[ar:([^\]]+)\]$/i);
    if (ar) {
      artist = ar[1].trim();
      continue;
    }
    const al = trimmed.match(/^\[al:([^\]]+)\]$/i);
    if (al) {
      album = al[1].trim();
      continue;
    }
    const off = trimmed.match(/^\[offset:([+-]?\d+)\]$/i);
    if (off) {
      const parsedOff = Number(off[1]);
      if (Number.isFinite(parsedOff)) offsetMs = parsedOff;
      continue;
    }

    const tags = [...trimmed.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (tags.length === 0) continue;

    const text = stripLrcMarkup(trimmed);
    if (!text || isNonLyricMarker(text)) continue;

    for (const m of tags) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = m[3] || '0';
      const frac = Number(fracStr) / Math.pow(10, fracStr.length);
      const adjusted = Math.max(0, mins * 60 + secs + frac - offsetMs / 1000);
      rawEntries.push({
        startSec: Number(adjusted.toFixed(3)),
        text,
      });
    }
  }

  rawEntries.sort((a, b) => a.startSec - b.startSec);

  const lines: LrcTimedLine[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const curr = rawEntries[i];
    const next = rawEntries[i + 1];
    const units = estimateLineVocalUnits(curr.text);
    const maxLineSec = Math.min(8.0, Math.max(1.6, units * 0.68 + 0.85));

    const endSec = next
      ? Math.min(
          Math.max(curr.startSec + 0.35, next.startSec - 0.08),
          curr.startSec + maxLineSec
        )
      : fallbackDurationSec && fallbackDurationSec > curr.startSec + 0.5
      ? Math.min(curr.startSec + maxLineSec, fallbackDurationSec)
      : curr.startSec + Math.min(4.2, maxLineSec);

    lines.push({
      startSec: curr.startSec,
      endSec: Number(Math.max(curr.startSec + 0.35, endSec).toFixed(3)),
      text: curr.text,
    });
  }

  const plainLyrics = lines.map((l) => l.text).join('\n');
  return { title, artist, album, lines, plainLyrics };
}
