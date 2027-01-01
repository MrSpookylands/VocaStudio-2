import { AsyncLocalStorage } from 'node:async_hooks';
import dns from 'node:dns/promises';
import net from 'node:net';
import {
  applyConsensusToLrcLines,
  reconcileLyricsConsensus,
  type LyricConsensusInfo,
  type LyricSourceAttempt,
} from './lyricConsensus.ts';

export interface SongLinkRequestOptions {
  customFetch?: typeof fetch;
  runtime?: 'web' | 'desktop';
}

const requestCtx = new AsyncLocalStorage<SongLinkRequestOptions>();

export interface ResolvedSongPayload {
  input: string;
  providerId: string;
  providerName: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  bpm?: number;
  timeSignature?: '4/4' | '3/4' | '6/8';
  musicalKey?: string;
  lyricsSource?: string | null;
  syncedLyrics: string | null;
  plainLyrics: string | null;
  lrcLines: Array<{ startSec: number; endSec: number; text: string }>;
  lyricConsensus?: LyricConsensusInfo;
  directAudioUrl: string | null;
  previewAudioUrl: string | null;
  playableAudioProxyUrl: string | null;
  pitchSourceKind: 'direct-audio' | 'catalog-preview' | 'none';
  matchedPlatforms: string[];
  instrumental: boolean;
  notice?: string;
}

const REQUEST_TIMEOUT_MS = 11000;
const MAX_METADATA_BYTES = 1024 * 1024 * 2; // 2 MB HTML/JSON cap (Genius pages can exceed 1 MB)
const MAX_AUDIO_PROXY_BYTES = 15 * 1024 * 1024; // 15 MB audio stream cap
const USER_AGENT = 'VocaStudio/2.1.0 (+https://vocastudio.app)';

interface ItunesTrackItem {
  previewUrl?: string;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
}

interface DeezerTrackItem {
  id?: string | number;
  title?: string;
  preview?: string;
  duration?: number;
  artist?: { name?: string };
  album?: { title?: string };
}

interface ArchiveFileItem {
  name?: string;
  size?: string | number;
}

interface OdesliEntity {
  id?: string | number;
  apiProvider?: string;
  title?: string;
  artistName?: string;
}
const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BROWSER_NAV_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_USER_AGENT,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-CH-UA': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'Sec-CH-UA-Mobile': '?0',
  'Sec-CH-UA-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-Site': 'same-origin',
  'Sec-Fetch-User': '?1',
  'Upgrade-Insecure-Requests': '1',
};

const BROWSER_API_HEADERS: Record<string, string> = {
  'User-Agent': BROWSER_USER_AGENT,
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  'Sec-CH-UA': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
  'Sec-CH-UA-Mobile': '?0',
  'Sec-CH-UA-Platform': '"Windows"',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-origin',
};

function isBlockedResponse(status: number, bodyText: string): boolean {
  if (status === 403 || status === 429) return true;
  const sample = bodyText.slice(0, 12000);
  if (
    /just a moment\.\.\.|cf-browser-verification|challenge-platform|request\s+for\s+this\s+page\s+was\s+blocked|checking your browser before accessing/i.test(
      sample
    )
  ) {
    return true;
  }
  if (status === 503 && /cloudflare|attention required|ddos/i.test(sample)) {
    return true;
  }
  return false;
}

const AUDIO_EXTENSIONS = /\.(mp3|wav|ogg|oga|flac|m4a|aac|opus|webm)(\?.*)?$/i;
const LRC_EXTENSION = /\.lrc(\?.*)?$/i;

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip.split('%')[0].toLowerCase();
  const ver = net.isIP(cleaned);
  if (ver === 4) {
    return isPrivateOrReservedIpv4(cleaned);
  }
  if (ver === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('::ffff:')) {
      const mapped = cleaned.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
    }
    if (
      cleaned.startsWith('fc') ||
      cleaned.startsWith('fd') ||
      cleaned.startsWith('fe8') ||
      cleaned.startsWith('fe9') ||
      cleaned.startsWith('fea') ||
      cleaned.startsWith('feb') ||
      cleaned.startsWith('ff')
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Please enter a valid http or https URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https song links are supported.');
  }

  if (parsed.username || parsed.password) {
    throw new Error('URLs containing embedded credentials are not allowed.');
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('Local or internal network addresses cannot be queried.');
  }

  if (net.isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private or reserved IP addresses cannot be queried.');
    }
    return parsed;
  }

  const lookups = await dns.lookup(host, { all: true });
  if (!lookups || lookups.length === 0) {
    throw new Error(`Unable to resolve host "${host}".`);
  }
  for (const rec of lookups) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Resolved destination points to a private or restricted IP address.');
    }
  }

  return parsed;
}

async function readResponseWithCap(res: Response, maxBytes: number): Promise<Uint8Array> {
  const lenHeader = Number(res.headers.get('content-length') || 0);
  if (lenHeader > maxBytes) {
    throw new Error(`Upstream payload exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
  }
  if (!res.body) {
    return new Uint8Array(0);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Upstream payload exceeds ${Math.round(maxBytes / (1024 * 1024))}MB limit.`);
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export async function safeFetchText(
  rawUrl: string,
  headers: Record<string, string> = {},
  maxBytes = MAX_METADATA_BYTES
): Promise<{ ok: boolean; status: number; text: string; contentType: string; finalUrl: string }> {
  const activeFetch = requestCtx.getStore()?.customFetch ?? fetch;
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const res = await activeFetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json, text/plain, text/html;q=0.9',
        ...headers,
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) break;
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    const bytes = await readResponseWithCap(res, maxBytes);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return {
      ok: res.ok,
      status: res.status,
      text,
      contentType: res.headers.get('content-type') || '',
      finalUrl: validated.toString(),
    };
  }
  throw new Error('Too many upstream redirects while resolving link.');
}

export async function safeFetchBinary(
  rawUrl: string,
  maxBytes = MAX_AUDIO_PROXY_BYTES,
  customFetch?: typeof fetch
): Promise<{ status: number; contentType: string; data: Buffer }> {
  const activeFetch = customFetch ?? requestCtx.getStore()?.customFetch ?? fetch;
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const res = await activeFetch(validated.toString(), {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(12000),
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'audio/*,application/ogg,video/mp4;q=0.8,*/*;q=0.5',
      },
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error('Redirect response missing Location header.');
      }
      currentUrl = new URL(location, validated).toString();
      continue;
    }

    if (!res.ok) {
      throw new Error(`Audio stream returned status ${res.status}.`);
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const looksAudio =
      contentType.startsWith('audio/') ||
      contentType.includes('ogg') ||
      contentType.includes('mp4') ||
      contentType.includes('mpeg') ||
      contentType.includes('flac') ||
      contentType.includes('wav') ||
      (contentType.includes('octet-stream') && AUDIO_EXTENSIONS.test(validated.pathname));

    if (!looksAudio) {
      throw new Error('URL does not point to a direct audio stream.');
    }

    const bytes = await readResponseWithCap(res, maxBytes);
    return {
      status: res.status,
      contentType: contentType || 'audio/mpeg',
      data: Buffer.from(bytes),
    };
  }
  throw new Error('Too many redirects while fetching audio stream.');
}

export function detectProvider(url: URL): { id: string; name: string } {
  const host = url.hostname.toLowerCase();
  const pathname = url.pathname.toLowerCase();

  if (LRC_EXTENSION.test(pathname)) return { id: 'lrc-file', name: 'Synced LRC File' };
  if (AUDIO_EXTENSIONS.test(pathname)) return { id: 'direct-audio', name: 'Direct Audio URL' };
  if (host.includes('spotify.com')) return { id: 'spotify', name: 'Spotify' };
  if (host.includes('music.apple.com') || host.includes('itunes.apple.com')) {
    return { id: 'appleMusic', name: 'Apple Music' };
  }
  if (host === 'music.youtube.com') return { id: 'youtubeMusic', name: 'YouTube Music' };
  if (host.includes('youtube.com') || host === 'youtu.be') return { id: 'youtube', name: 'YouTube' };
  if (host.includes('soundcloud.com') || host === 'snd.sc') {
    return { id: 'soundcloud', name: 'SoundCloud' };
  }
  if (host.endsWith('bandcamp.com')) return { id: 'bandcamp', name: 'Bandcamp' };
  if (host.includes('deezer.com') || host.includes('deezer.page.link')) {
    return { id: 'deezer', name: 'Deezer' };
  }
  if (host.includes('tidal.com')) return { id: 'tidal', name: 'Tidal' };
  if (host.includes('audiomack.com')) return { id: 'audiomack', name: 'Audiomack' };
  if (host.includes('music.amazon.')) return { id: 'amazonMusic', name: 'Amazon Music' };
  if (host.includes('pandora.com')) return { id: 'pandora', name: 'Pandora' };
  if (host.includes('napster.com')) return { id: 'napster', name: 'Napster' };
  if (host.includes('yandex.')) return { id: 'yandex', name: 'Yandex Music' };
  if (host.includes('vimeo.com')) return { id: 'vimeo', name: 'Vimeo' };
  if (host.includes('archive.org')) return { id: 'archive', name: 'Internet Archive' };
  if (host.includes('genius.com')) return { id: 'genius', name: 'Genius' };
  if (host.includes('lrclib.net')) return { id: 'lrclib', name: 'LRCLIB' };
  return { id: 'web-music', name: host.replace(/^www\./, '') };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&rsquo;|&lsquo;|&#x27;|&#8217;|&#8216;/gi, "'")
    .replace(/&ldquo;|&rdquo;|&#8220;|&#8221;/gi, '"')
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/&hellip;|&#8230;/gi, '...')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#(\d+);/g, (_m, d) => {
      const code = Number.parseInt(d, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/\u200b|\u200c|\u200d|\ufeff/g, '');
}

function estimateLineUnitsServer(text: string): number {
  const cjkMatches = text.match(/[\u3040-\u30ff\u3400-\u9faf]/g);
  const cjkUnits = cjkMatches ? Math.ceil(cjkMatches.length / 1.6) : 0;
  const latinWords = text
    .replace(/[\u3040-\u30ff\u3400-\u9faf]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  return Math.max(1, cjkUnits + latinWords);
}

function isNonLyricMarkerServer(text: string): boolean {
  const cleaned = text
    .replace(/[\u2669-\u266f\u266a\u266b\u266c.,!?;:\-–—_()[\]{}"'…·•*~`/\\|]+/g, '')
    .trim();
  if (!cleaned) return true;
  return /^(instrumental|intro|outro|interlude|music|break|solo)$/i.test(cleaned);
}

export function parseLrcLinesServer(
  lrcText: string | null | undefined,
  fallbackDurationSec?: number
): Array<{ startSec: number; endSec: number; text: string }> {
  if (!lrcText) return [];
  const rawEntries: Array<{ startSec: number; text: string }> = [];
  let offsetMs = 0;

  for (const rawLine of lrcText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const off = trimmed.match(/^\[offset:([+-]?\d+)\]$/i);
    if (off) {
      const parsedOff = Number(off[1]);
      if (Number.isFinite(parsedOff)) offsetMs = parsedOff;
      continue;
    }

    const tagMatches = [...trimmed.matchAll(/\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g)];
    if (tagMatches.length === 0) continue;

    const lyricText = trimmed
      .replace(/\[[^\]]+\]/g, '')
      .replace(/<\d{1,2}:\d{2}(?:\.\d{1,3})?>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!lyricText || isNonLyricMarkerServer(lyricText)) continue;

    for (const m of tagMatches) {
      const mins = Number(m[1]);
      const secs = Number(m[2]);
      const fracStr = m[3] || '0';
      const fracSec = Number(fracStr) / Math.pow(10, fracStr.length);
      const timeSec = Math.max(0, mins * 60 + secs + fracSec - offsetMs / 1000);
      rawEntries.push({ startSec: Number(timeSec.toFixed(3)), text: lyricText });
    }
  }

  rawEntries.sort((a, b) => a.startSec - b.startSec);
  const out: Array<{ startSec: number; endSec: number; text: string }> = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const curr = rawEntries[i];
    const next = rawEntries[i + 1];
    const units = estimateLineUnitsServer(curr.text);
    const maxLineSec = Math.min(8.0, Math.max(1.6, units * 0.68 + 0.85));
    const defaultEnd = next
      ? Math.min(
          Math.max(curr.startSec + 0.35, next.startSec - 0.08),
          curr.startSec + maxLineSec
        )
      : fallbackDurationSec && fallbackDurationSec > curr.startSec + 0.6
      ? Math.min(curr.startSec + maxLineSec, fallbackDurationSec)
      : curr.startSec + Math.min(4.2, maxLineSec);
    out.push({
      startSec: curr.startSec,
      endSec: Number(Math.max(curr.startSec + 0.35, defaultEnd).toFixed(3)),
      text: curr.text,
    });
  }
  return out;
}

function cleanSongTitleForSearch(rawTitle: string, rawArtist: string): { title: string; artist: string } {
  let title = rawTitle
    .replace(
      /\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|mv|hd|4k|audio|explicit|clean|single\s*version|album\s*version|radio\s*edit|visualizer|\d{4}\s*remaster(?:ed)?|remaster(?:ed)?(?:\s*\d{4})?)\s*[\)\]]/gi,
      ''
    )
    .replace(/\s*\|\s*.*$/, '')
    .replace(/\s*[-–—]\s*(?:remaster(?:ed)?(?:\s*\d{4})?|\d{4}\s*remaster(?:ed)?)\s*$/i, '')
    .trim();
  let artist = rawArtist
    .replace(/\s*-\s*topic$/i, '')
    .replace(/\s*,\s*.*$/, '')
    .trim();

  if (!artist) {
    const sepMatch = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (sepMatch && sepMatch[1].trim() && sepMatch[2].trim()) {
      artist = sepMatch[1].trim();
      title = sepMatch[2].trim();
    }
  }

  // Strip trailing "feat. ..." for cleaner cross-service lookup matching
  const strippedTitle = title
    .replace(/\s*[\(\[]?\s*(?:feat\.?|ft\.?|featuring)\s+[^)\]]+[\)\]]?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (strippedTitle) title = strippedTitle;

  return { title, artist };
}

function normalizeMatchToken(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u3040-\u30ff\u3400-\u9faf]+/g, ' ')
    .trim();
}

function scoreTrackSimilarity(
  candTitle: string,
  candArtist: string,
  targetTitle: string,
  targetArtist: string
): number {
  const ct = normalizeMatchToken(candTitle);
  const ca = normalizeMatchToken(candArtist);
  const tt = normalizeMatchToken(targetTitle);
  const ta = normalizeMatchToken(targetArtist);
  let score = 0;
  if (tt && ct === tt) score += 6;
  else if (tt && ct && (ct.includes(tt) || tt.includes(ct))) score += 3;
  if (ta && ca === ta) score += 5;
  else if (ta && ca && (ca.includes(ta) || ta.includes(ca))) score += 2.5;
  // Slightly penalize remixes/instrumentals unless explicitly requested
  if (/\b(instrumental|karaoke|tribute|cover|8-bit|lullaby|sped up|slowed)\b/i.test(candTitle) &&
      !/\b(instrumental|karaoke|tribute|cover|8-bit|lullaby|sped up|slowed)\b/i.test(targetTitle)) {
    score -= 4;
  }
  return score;
}

/**
 * Safely extracts plain-text lyrics from Genius HTML pages (`data-lyrics-container="true"`).
 * Uses a depth-tracking div scanner instead of fragile regexes, strips contributor/translation
 * banners (`data-exclude-from-selection="true"`), drops `[Verse]`/`[Chorus]` section headers so
 * VocaStudio does not synthesize them as sung lyrics, and outputs strictly decoded plain text.
 */
export function extractGeniusLyricsFromHtml(html: string): string | null {
  if (!html || !html.includes('data-lyrics-container')) return null;

  const divOpenRe = /<div\b[^>]*data-lyrics-container=(["'])true\1[^>]*>/gi;
  const tagTokenRe = /<\/?div\b[^>]*>/gi;
  const blocks: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = divOpenRe.exec(html)) !== null) {
    const contentStart = match.index + match[0].length;
    tagTokenRe.lastIndex = contentStart;
    let depth = 1;
    let contentEnd = -1;
    let tok: RegExpExecArray | null;

    while ((tok = tagTokenRe.exec(html)) !== null) {
      const isClose = tok[0].startsWith('</');
      if (isClose) {
        depth--;
        if (depth === 0) {
          contentEnd = tok.index;
          break;
        }
      } else if (!tok[0].endsWith('/>')) {
        depth++;
      }
    }

    if (contentEnd > contentStart) {
      blocks.push(html.slice(contentStart, contentEnd));
      divOpenRe.lastIndex = contentEnd + 6;
    }
  }

  if (blocks.length === 0) return null;

  const stripExcludedDivs = (fragment: string): string => {
    let out = fragment;
    const exclRe = /<div\b[^>]*data-exclude-from-selection=(["'])true\1[^>]*>/i;
    for (let guard = 0; guard < 24; guard++) {
      const m = exclRe.exec(out);
      if (!m) break;
      const start = m.index;
      const innerStart = start + m[0].length;
      const innerTagRe = /<\/?div\b[^>]*>/gi;
      innerTagRe.lastIndex = innerStart;
      let depth = 1;
      let end = out.length;
      let t: RegExpExecArray | null;
      while ((t = innerTagRe.exec(out)) !== null) {
        if (t[0].startsWith('</')) {
          depth--;
          if (depth === 0) {
            end = t.index + t[0].length;
            break;
          }
        } else if (!t[0].endsWith('/>')) {
          depth++;
        }
      }
      out = out.slice(0, start) + out.slice(end);
    }
    return out;
  };

  const cleanedLines: string[] = [];
  for (const rawBlock of blocks) {
    const withoutHeader = stripExcludedDivs(rawBlock)
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '');

    const decoded = decodeHtmlEntities(withoutHeader);
    for (const line of decoded.split(/\r?\n/)) {
      const trimmed = line.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;
      // Drop structural headers like [Chorus], [Verse 1: Artist], [Outro]
      if (/^\[[^\]]{1,80}\]$/.test(trimmed)) continue;
      // Drop Genius footer/header artifacts if any slipped outside data-exclude-from-selection
      if (/^\d+\s+contributors?$/i.test(trimmed)) continue;
      if (/^(?:read more|you might also like|embed|translations)$/i.test(trimmed)) continue;
      if (/lyrics$/i.test(trimmed) && trimmed.length <= 60 && cleanedLines.length === 0) continue;
      cleanedLines.push(trimmed);
    }
  }

  const joined = cleanedLines.join('\n').trim();
  return joined.length >= 16 ? joined : null;
}

function parseGeniusPageTitleArtist(rawTitle: string): { title: string; artist: string } {
  const cleaned = rawTitle
    .replace(/\s*\|\s*Genius\s*(?:Lyrics)?\s*$/i, '')
    .replace(/\s+Lyrics\s*$/i, '')
    .trim();
  const split = cleaned.match(/^(.+?)\s+[–—-]\s+(.+)$/);
  if (split) {
    return cleanSongTitleForSearch(split[2].trim(), split[1].trim());
  }
  return cleanSongTitleForSearch(cleaned, '');
}

function isAllowedGeniusSongUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'genius.com' || parsed.hostname === 'www.genius.com') &&
      parsed.pathname.toLowerCase().endsWith('-lyrics')
    );
  } catch {
    return false;
  }
}

async function fetchGeniusPage(url: string): Promise<{
  lyrics: string | null;
  title: string;
  artist: string;
  status: number;
  blocked: boolean;
}> {
  const res = await safeFetchText(
    url,
    {
      ...BROWSER_NAV_HEADERS,
      Referer: 'https://genius.com/',
    },
    MAX_METADATA_BYTES
  );
  const blocked = isBlockedResponse(res.status, res.text);
  if (!res.ok || blocked) {
    return { lyrics: null, title: '', artist: '', status: res.status, blocked };
  }
  const lyrics = extractGeniusLyricsFromHtml(res.text);
  const meta = extractMetaFromHtml(res.text);
  const titleTagMatch = res.text.match(/<title[^>]*>([^<]+)<\/title>/i);
  const parsedFromTitle = titleTagMatch
    ? parseGeniusPageTitleArtist(decodeHtmlEntities(titleTagMatch[1]))
    : { title: '', artist: '' };
  return {
    lyrics,
    title: parsedFromTitle.title || meta.title,
    artist: parsedFromTitle.artist || meta.artist,
    status: res.status,
    blocked: false,
  };
}

async function searchAndFetchGeniusLyrics(
  title: string,
  artist: string
): Promise<{
  lyrics: string | null;
  url?: string;
  title?: string;
  artist?: string;
  blocked?: boolean;
}> {
  const query = [artist, title].filter(Boolean).join(' ').trim();
  if (!query) return { lyrics: null };

  const candidates: Array<{ url: string; title: string; artist: string; score: number }> = [];
  let wasBlocked = false;

  // 1. Optional official Genius API when configured on a server via env var
  const geniusToken = (process.env.GENIUS_ACCESS_TOKEN || '').trim();
  if (geniusToken) {
    try {
      const apiRes = await safeFetchText(
        `https://api.genius.com/search?q=${encodeURIComponent(query)}`,
        {
          Authorization: `Bearer ${geniusToken}`,
          Accept: 'application/json',
        }
      );
      if (apiRes.ok) {
        const data = JSON.parse(apiRes.text);
        const hits = Array.isArray(data?.response?.hits) ? data.response.hits : [];
        for (const h of hits) {
          const r = h?.result;
          if (!r || h?.type !== 'song' || typeof r.url !== 'string') continue;
          if (!isAllowedGeniusSongUrl(r.url)) continue;
          candidates.push({
            url: r.url,
            title: String(r.title || ''),
            artist: String(r.primary_artist?.name || ''),
            score: scoreTrackSimilarity(
              String(r.title || ''),
              String(r.primary_artist?.name || ''),
              title,
              artist
            ),
          });
        }
      }
    } catch {
      // Fall through to unauthenticated web search endpoint
    }
  }

  // 2. Public Genius web search endpoint (uses real browser headers & Chromium net on Desktop)
  if (candidates.length === 0) {
    try {
      const searchRes = await safeFetchText(
        `https://genius.com/api/search/multi?per_page=5&q=${encodeURIComponent(query)}`,
        {
          ...BROWSER_API_HEADERS,
          Referer: 'https://genius.com/',
        }
      );
      if (isBlockedResponse(searchRes.status, searchRes.text)) {
        wasBlocked = true;
      } else if (searchRes.ok) {
        const data = JSON.parse(searchRes.text);
        const sections = Array.isArray(data?.response?.sections)
          ? data.response.sections
          : [];
        for (const sec of sections) {
          if (sec?.type !== 'song' && sec?.type !== 'top_hit') continue;
          const hits = Array.isArray(sec?.hits) ? sec.hits : [];
          for (const h of hits) {
            const r = h?.result;
            if (!r || (h?.type && h.type !== 'song') || typeof r.url !== 'string') continue;
            if (!isAllowedGeniusSongUrl(r.url)) continue;
            candidates.push({
              url: r.url,
              title: String(r.title || ''),
              artist: String(r.primary_artist?.name || ''),
              score: scoreTrackSimilarity(
                String(r.title || ''),
                String(r.primary_artist?.name || ''),
                title,
                artist
              ),
            });
          }
        }
      }
    } catch {
      // Fall through to slug fallback
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates.find((c) => c.score >= 3) || candidates[0];
  if (top) {
    try {
      const page = await fetchGeniusPage(top.url);
      if (page.blocked) wasBlocked = true;
      if (page.lyrics) {
        return {
          lyrics: page.lyrics,
          url: top.url,
          title: top.title || page.title,
          artist: top.artist || page.artist,
        };
      }
    } catch {
      // Continue cleanly to direct slug fallback
    }
  }

  // 3. Direct Genius slug fallback (bypasses blocked/empty /api/search/multi endpoint)
  if (artist && title) {
    const tSlug = slugifyHyphen(title);
    const aSlugFull = slugifyHyphen(artist);
    const aSlugNoThe = slugifyHyphen(artist.replace(/^the\s+/i, ''));
    const slugArtists = aSlugNoThe && aSlugNoThe !== aSlugFull
      ? [aSlugFull, aSlugNoThe]
      : [aSlugFull];
    for (const aSlug of slugArtists) {
      if (!aSlug || !tSlug) continue;
      const slugUrl = `https://genius.com/${aSlug}-${tSlug}-lyrics`;
      if (!isAllowedGeniusSongUrl(slugUrl)) continue;
      try {
        const page = await fetchGeniusPage(slugUrl);
        if (page.blocked) wasBlocked = true;
        if (page.lyrics) {
          return {
            lyrics: page.lyrics,
            url: slugUrl,
            title: page.title || title,
            artist: page.artist || artist,
          };
        }
      } catch {
        // Ignore single slug error
      }
    }
  }

  return { lyrics: null, blocked: wasBlocked };
}

async function queryLyricsOvh(
  title: string,
  artist: string
): Promise<{ lyrics: string | null; status: 'matched' | 'blocked' | 'empty' | 'error' }> {
  if (!title || !artist) return { lyrics: null, status: 'empty' };
  const cleanTitle = title.replace(/[’‘]/g, "'").replace(/\s*\([^)]*\)\s*$/g, '').trim() || title;
  const artistVariants = [artist.replace(/[’‘]/g, "'").trim()];
  const noThe = artistVariants[0].replace(/^the\s+/i, '').trim();
  if (noThe && noThe !== artistVariants[0]) artistVariants.push(noThe);

  let sawBlocked = false;
  let sawError = false;
  for (const a of artistVariants) {
    try {
      const res = await safeFetchText(
        `https://api.lyrics.ovh/v1/${encodeURIComponent(a)}/${encodeURIComponent(cleanTitle)}`
      );
      if (isBlockedResponse(res.status, res.text)) {
        sawBlocked = true;
        continue;
      }
      if (res.ok && res.text) {
        const data = JSON.parse(res.text);
        const raw = typeof data?.lyrics === 'string' ? data.lyrics.trim() : '';
        if (raw.length >= 16) {
          return {
            lyrics: raw
              .replace(/\r\n/g, '\n')
              .replace(/^Paroles de la chanson[^\n]*\n+/i, '')
              .replace(/\n{3,}/g, '\n\n')
              .trim(),
            status: 'matched',
          };
        }
      }
    } catch {
      sawError = true;
    }
  }
  return {
    lyrics: null,
    status: sawBlocked ? 'blocked' : sawError ? 'error' : 'empty',
  };
}

function slugifyAlphaNum(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '');
}

function slugifyHyphen(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’]/g, '')
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function htmlFragmentToPlainLyrics(fragment: string): string | null {
  const text = decodeHtmlEntities(
    fragment
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  );
  const cleaned = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0 && !/^\[[^\]]{1,80}\]$/.test(l))
    .join('\n')
    .trim();
  return cleaned.length >= 20 ? cleaned : null;
}

async function queryAzLyrics(
  title: string,
  artist: string
): Promise<{ lyrics: string | null; status: 'matched' | 'blocked' | 'empty' | 'error' }> {
  if (!title || !artist) return { lyrics: null, status: 'empty' };
  const artistCandidates = [slugifyAlphaNum(artist)];
  const strippedThe = slugifyAlphaNum(artist.replace(/^the\s+/i, ''));
  if (strippedThe && strippedThe !== artistCandidates[0]) {
    artistCandidates.push(strippedThe);
  }
  const titleSlug = slugifyAlphaNum(title);
  if (!titleSlug) return { lyrics: null, status: 'empty' };

  let sawBlocked = false;
  for (const aSlug of artistCandidates) {
    if (!aSlug) continue;
    try {
      const res = await safeFetchText(
        `https://www.azlyrics.com/lyrics/${encodeURIComponent(aSlug)}/${encodeURIComponent(titleSlug)}.html`,
        {
          ...BROWSER_NAV_HEADERS,
          Referer: 'https://www.azlyrics.com/',
        },
        MAX_METADATA_BYTES
      );
      if (isBlockedResponse(res.status, res.text)) {
        sawBlocked = true;
        continue;
      }
      if (!res.ok) continue;
      const marker = '<!-- Usage of azlyrics.com content by any third-party lyrics provider is prohibited by our licensing agreement. Sorry about that. -->';
      const markerIdx = res.text.indexOf(marker);
      if (markerIdx !== -1) {
        const after = res.text.slice(markerIdx + marker.length);
        const endIdx = after.indexOf('</div>');
        if (endIdx > 16) {
          const parsed = htmlFragmentToPlainLyrics(after.slice(0, endIdx));
          if (parsed) return { lyrics: parsed, status: 'matched' };
        }
      }
    } catch {
      return { lyrics: null, status: sawBlocked ? 'blocked' : 'error' };
    }
  }
  return { lyrics: null, status: sawBlocked ? 'blocked' : 'empty' };
}

async function querySongLyrics(
  title: string,
  artist: string
): Promise<{ lyrics: string | null; status: 'matched' | 'blocked' | 'empty' | 'error' }> {
  if (!title || !artist) return { lyrics: null, status: 'empty' };
  const tSlug = slugifyHyphen(title);
  const aFull = slugifyHyphen(artist);
  const aNoThe = slugifyHyphen(artist.replace(/^the\s+/i, ''));
  const artistSlugs = aNoThe && aNoThe !== aFull ? [aFull, aNoThe] : [aFull];
  if (!tSlug) return { lyrics: null, status: 'empty' };

  let sawBlocked = false;
  let sawError = false;
  for (const aSlug of artistSlugs) {
    if (!aSlug) continue;
    try {
      const res = await safeFetchText(
        `https://www.songlyrics.com/${encodeURIComponent(aSlug)}/${encodeURIComponent(tSlug)}-lyrics/`,
        {
          ...BROWSER_NAV_HEADERS,
          Referer: 'https://www.songlyrics.com/',
        },
        MAX_METADATA_BYTES
      );
      if (isBlockedResponse(res.status, res.text)) {
        sawBlocked = true;
        continue;
      }
      if (!res.ok) continue;
      const m = res.text.match(/<p\b[^>]*id=(["'])songLyricsDiv\1[^>]*>([\s\S]*?)<\/p>/i);
      if (m && m[2]) {
        const lower = m[2].toLowerCase();
        if (lower.includes('we do not have the lyrics for') || lower.includes('sorry, we have no')) {
          continue;
        }
        const parsed = htmlFragmentToPlainLyrics(m[2]);
        if (parsed) return { lyrics: parsed, status: 'matched' };
      }
    } catch {
      sawError = true;
    }
  }
  return {
    lyrics: null,
    status: sawBlocked ? 'blocked' : sawError ? 'error' : 'empty',
  };
}

async function fetchMultiSourceLyricsConsensus(
  title: string,
  artist: string,
  durationSec?: number,
  options?: {
    directGeniusLyrics?: string | null;
    directGeniusBlocked?: boolean;
    prefetchedLrc?: Awaited<ReturnType<typeof queryLrclib>>;
  }
) {
  const [geniusSettled, lrcSettled, azSettled, songLyricsSettled, ovhSettled] =
    await Promise.allSettled([
      options?.directGeniusLyrics
        ? Promise.resolve({
            lyrics: options.directGeniusLyrics,
            blocked: false,
            title,
            artist,
          })
        : searchAndFetchGeniusLyrics(title, artist),
      options?.prefetchedLrc
        ? Promise.resolve(options.prefetchedLrc)
        : queryLrclib(title, artist, durationSec),
      queryAzLyrics(title, artist),
      querySongLyrics(title, artist),
      queryLyricsOvh(title, artist),
    ]);

  const geniusRes =
    geniusSettled.status === 'fulfilled'
      ? geniusSettled.value
      : { lyrics: null, blocked: Boolean(options?.directGeniusBlocked), title: undefined, artist: undefined };
  const lrcRes =
    lrcSettled.status === 'fulfilled'
      ? lrcSettled.value
      : {
          syncedLyrics: null,
          plainLyrics: null,
          durationSec: undefined,
          title: undefined,
          artist: undefined,
          album: undefined,
          instrumental: false,
          status: 'error' as const,
        };
  const azRes =
    azSettled.status === 'fulfilled'
      ? azSettled.value
      : { lyrics: null, status: 'error' as const };
  const slRes =
    songLyricsSettled.status === 'fulfilled'
      ? songLyricsSettled.value
      : { lyrics: null, status: 'error' as const };
  const ovhRes =
    ovhSettled.status === 'fulfilled'
      ? ovhSettled.value
      : { lyrics: null, status: 'error' as const };

  const lrcPlain =
    lrcRes.plainLyrics ||
    (lrcRes.syncedLyrics
      ? parseLrcLinesServer(lrcRes.syncedLyrics, lrcRes.durationSec || durationSec)
          .map((l) => l.text)
          .join('\n')
      : null);

  const attempts: LyricSourceAttempt[] = [
    {
      source: 'Genius',
      status: geniusRes.lyrics
        ? 'matched'
        : geniusRes.blocked || options?.directGeniusBlocked
        ? 'blocked'
        : geniusSettled.status === 'rejected'
        ? 'error'
        : 'empty',
      text: geniusRes.lyrics,
      priority: 4,
      isEditorial: true,
    },
    {
      source: 'AZLyrics',
      status: azRes.status,
      text: azRes.lyrics,
      priority: 3,
      isEditorial: true,
    },
    {
      source: 'LRCLIB',
      status: lrcPlain ? 'matched' : lrcRes.status,
      text: lrcPlain,
      priority: 2,
      isEditorial: false,
    },
    {
      source: 'SongLyrics',
      status: slRes.status,
      text: slRes.lyrics,
      priority: 2,
      isEditorial: false,
    },
    {
      source: 'lyrics.ovh',
      status: ovhRes.status,
      text: ovhRes.lyrics,
      priority: 1,
      isEditorial: false,
    },
  ];

  const reconciled = reconcileLyricsConsensus(attempts);
  const rawLrcLines = parseLrcLinesServer(
    lrcRes.syncedLyrics,
    lrcRes.durationSec || durationSec
  );
  const verifiedLrcLines = applyConsensusToLrcLines(
    rawLrcLines,
    reconciled.plainLyrics
  );
  const blockedSources = attempts
    .filter((a) => a.status === 'blocked')
    .map((a) => a.source);

  return {
    geniusRes,
    lrcRes,
    reconciled,
    verifiedLrcLines,
    blockedSources,
    geniusBlocked: Boolean(geniusRes.blocked || options?.directGeniusBlocked),
  };
}

function extractMetaFromHtml(html: string): {
  title: string;
  artist: string;
  album?: string;
  audioUrl?: string;
} {
  const getMeta = (attr: string, name: string): string => {
    const r1 = new RegExp(
      `<meta[^>]+${attr}=["']${name}["'][^>]+content=["']([^"']+)["']`,
      'i'
    );
    const r2 = new RegExp(
      `<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${name}["']`,
      'i'
    );
    const m = html.match(r1) || html.match(r2);
    return m ? decodeHtmlEntities(m[1]) : '';
  };

  let ogTitle =
    getMeta('property', 'og:title') ||
    getMeta('name', 'twitter:title') ||
    '';
  const titleTagMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const fullHtmlTitle = titleTagMatch ? decodeHtmlEntities(titleTagMatch[1]) : '';
  if (!ogTitle) {
    ogTitle = fullHtmlTitle;
  }

  let artist =
    getMeta('property', 'music:musician_description') ||
    getMeta('name', 'twitter:audio:artist_name') ||
    getMeta('name', 'author') ||
    '';

  let album = '';
  const ogDesc =
    getMeta('property', 'og:description') ||
    getMeta('name', 'description') ||
    '';

  if (!artist && ogDesc) {
    if (ogDesc.includes(' · ')) {
      const parts = ogDesc
        .split(' · ')
        .map((p) => p.trim())
        .filter(Boolean);
      const firstPart = parts[0]?.replace(/^Listen to .+?\son Spotify\.?\s*/i, '').trim();
      if (firstPart && !/^(song|single|album|track|ep|\d{4})$/i.test(firstPart)) {
        artist = firstPart;
        if (parts[1] && !/^(song|single|album|track|ep|\d{4})$/i.test(parts[1])) {
          album = parts[1];
        }
      }
    }
    if (!artist) {
      const byMatch = ogDesc.match(/(?:by|from)\s+([^·•|\n,]+)/i);
      if (byMatch) artist = byMatch[1].trim();
    }
  }

  if (!artist && fullHtmlTitle) {
    const spotTitle = fullHtmlTitle.match(
      /^(.+?)\s*-\s*(?:song(?:\s+and\s+lyrics)?|single|track)\s+by\s+([^|]+?)(?:\s*\|\s*Spotify)?$/i
    );
    if (spotTitle) {
      if (!ogTitle) ogTitle = spotTitle[1].trim();
      artist = spotTitle[2].trim();
    } else {
      const appleTitle = fullHtmlTitle.match(/^(.+?)\s+by\s+([^|–-]+?)(?:\s+on\s+Apple Music)?$/i);
      if (appleTitle) {
        if (!ogTitle) ogTitle = appleTitle[1].trim();
        artist = appleTitle[2].trim();
      }
    }
  }

  let audioUrl = getMeta('property', 'og:audio') || '';
  if (!audioUrl) {
    const mp3Match = html.match(/https:\/\/[^"'\s<>]+\.mp3(?:\?[^"'\s<>]*)?/i);
    if (mp3Match) {
      audioUrl = decodeHtmlEntities(mp3Match[0]);
    }
  }

  const bcBy = ogTitle.match(/^(.+?),\s*by\s+(.+)$/i);
  if (bcBy) {
    ogTitle = bcBy[1].trim();
    artist = artist || bcBy[2].trim();
  }

  const cleaned = cleanSongTitleForSearch(ogTitle, artist);
  return {
    title: cleaned.title,
    artist: cleaned.artist,
    album: album || undefined,
    audioUrl: audioUrl || undefined,
  };
}

async function queryLrclib(
  title: string,
  artist: string,
  durationSec?: number
): Promise<{
  syncedLyrics: string | null;
  plainLyrics: string | null;
  durationSec?: number;
  title?: string;
  artist?: string;
  album?: string;
  instrumental?: boolean;
  status: 'matched' | 'blocked' | 'empty' | 'error';
}> {
  if (!title && !artist) {
    return { syncedLyrics: null, plainLyrics: null, status: 'empty' };
  }

  let sawBlocked = false;
  let sawError = false;

  if (title && artist) {
    try {
      const qs = new URLSearchParams({
        track_name: title,
        artist_name: artist,
      });
      if (durationSec && durationSec > 10) {
        qs.set('duration', String(Math.round(durationSec)));
      }
      const res = await safeFetchText(`https://lrclib.net/api/get?${qs.toString()}`);
      if (isBlockedResponse(res.status, res.text)) {
        sawBlocked = true;
      } else if (res.ok && res.text) {
        const data = JSON.parse(res.text);
        if (data && (data.syncedLyrics || data.plainLyrics)) {
          return {
            syncedLyrics: data.syncedLyrics || null,
            plainLyrics: data.plainLyrics || null,
            durationSec: typeof data.duration === 'number' ? data.duration : undefined,
            title: data.trackName || title,
            artist: data.artistName || artist,
            album: data.albumName || undefined,
            instrumental: Boolean(data.instrumental),
            status: 'matched',
          };
        }
      }
    } catch {
      sawError = true;
    }
  }

  const cleanTitle = title.replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}\s'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const cleanArtist = artist.replace(/^the\s+/i, '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const searchQueries = Array.from(
    new Set(
      [
        [artist, title].filter(Boolean).join(' ').trim(),
        [cleanArtist, cleanTitle].filter(Boolean).join(' ').trim(),
        cleanTitle || title,
      ].filter(Boolean)
    )
  );

  for (const queryStr of searchQueries) {
    try {
      const qs = new URLSearchParams({ q: queryStr });
      const res = await safeFetchText(`https://lrclib.net/api/search?${qs.toString()}`);
      if (isBlockedResponse(res.status, res.text)) {
        sawBlocked = true;
        continue;
      }
      if (!res.ok || !res.text) continue;
      const list = JSON.parse(res.text);
      if (!Array.isArray(list) || list.length === 0) continue;

      const ranked = (list as Array<{
        syncedLyrics?: string;
        plainLyrics?: string;
        duration?: number;
        trackName?: string;
        artistName?: string;
        albumName?: string;
        instrumental?: boolean;
      }>)
        .filter((item) => Boolean(item?.syncedLyrics || item?.plainLyrics))
        .map((item) => {
          const sim = scoreTrackSimilarity(
            String(item.trackName || ''),
            String(item.artistName || ''),
            title,
            artist
          );
          const syncBonus = item.syncedLyrics ? 0.6 : 0;
          const durPenalty =
            durationSec && typeof item.duration === 'number'
              ? Math.min(2.0, Math.abs(item.duration - durationSec) / 25)
              : 0;
          return {
            item,
            sim,
            rank: sim + syncBonus - durPenalty,
          };
        })
        .sort((a, b) => b.rank - a.rank);

      const best = ranked[0];
      const minSim = artist && title ? 2.5 : 1.0;
      if (best && best.sim >= minSim) {
        return {
          syncedLyrics: best.item.syncedLyrics || null,
          plainLyrics: best.item.plainLyrics || null,
          durationSec: typeof best.item.duration === 'number' ? best.item.duration : undefined,
          title: best.item.trackName || title,
          artist: best.item.artistName || artist,
          album: best.item.albumName || undefined,
          instrumental: Boolean(best.item.instrumental),
          status: 'matched',
        };
      }
    } catch {
      sawError = true;
    }
  }

  return {
    syncedLyrics: null,
    plainLyrics: null,
    status: sawBlocked ? 'blocked' : sawError ? 'error' : 'empty',
  };
}

const SPOTIFY_PITCH_CLASS_NAMES = [
  'C',
  'C#',
  'D',
  'Eb',
  'E',
  'F',
  'F#',
  'G',
  'Ab',
  'A',
  'Bb',
  'B',
];

function sanitizeExactBpm(raw: unknown): number | undefined {
  const n = typeof raw === 'number' ? raw : Number.NaN;
  if (!Number.isFinite(n) || n < 45 || n > 240) return undefined;
  const rounded1 = Math.round(n * 10) / 10;
  return Math.abs(rounded1 - Math.round(rounded1)) < 0.06
    ? Math.round(rounded1)
    : rounded1;
}

async function lookupReccoBeatsFeatures(
  spotifyIdOrIsrc: string | undefined
): Promise<{ bpm?: number; musicalKey?: string }> {
  const cleaned = (spotifyIdOrIsrc || '').trim();
  if (!cleaned || !/^[A-Za-z0-9]{10,24}$/.test(cleaned)) {
    return {};
  }
  try {
    const res = await safeFetchText(
      `https://api.reccobeats.com/v1/audio-features?ids=${encodeURIComponent(cleaned)}`
    );
    if (res.ok && res.text) {
      const data = JSON.parse(res.text);
      const item = Array.isArray(data?.content) ? data.content[0] : null;
      if (item) {
        const bpm = sanitizeExactBpm(item.tempo);
        let musicalKey: string | undefined;
        if (
          typeof item.key === 'number' &&
          item.key >= 0 &&
          item.key <= 11 &&
          (item.mode === 0 || item.mode === 1)
        ) {
          const root = SPOTIFY_PITCH_CLASS_NAMES[item.key];
          musicalKey = `${root} ${item.mode === 1 ? 'Major' : 'Minor'}`;
        }
        return { bpm, musicalKey };
      }
    }
  } catch {
    // ReccoBeats enrichment is optional
  }
  return {};
}

async function lookupCatalogPreview(
  title: string,
  artist: string,
  deezerId?: string,
  itunesId?: string,
  spotifyId?: string
): Promise<{
  previewUrl: string | null;
  durationSec?: number;
  bpm?: number;
  musicalKey?: string;
  isrc?: string;
  album?: string;
  foundTitle?: string;
  foundArtist?: string;
}> {
  let result: {
    previewUrl: string | null;
    durationSec?: number;
    bpm?: number;
    musicalKey?: string;
    isrc?: string;
    album?: string;
    foundTitle?: string;
    foundArtist?: string;
  } = { previewUrl: null };

  if (deezerId) {
    try {
      const res = await safeFetchText(`https://api.deezer.com/track/${encodeURIComponent(deezerId)}`);
      if (res.ok) {
        const d = JSON.parse(res.text);
        if (d && !d.error) {
          result = {
            previewUrl: d.preview || null,
            durationSec: typeof d.duration === 'number' ? d.duration : undefined,
            bpm: sanitizeExactBpm(d.bpm),
            isrc: typeof d.isrc === 'string' ? d.isrc : undefined,
            album: d.album?.title || undefined,
            foundTitle: d.title || undefined,
            foundArtist: d.artist?.name || undefined,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  if (!result.previewUrl && itunesId) {
    try {
      const res = await safeFetchText(`https://itunes.apple.com/lookup?id=${encodeURIComponent(itunesId)}&entity=song`);
      if (res.ok) {
        const data = JSON.parse(res.text);
        const track = Array.isArray(data.results)
          ? (data.results as ItunesTrackItem[]).find((r) => r.previewUrl || r.trackName)
          : null;
        if (track) {
          result = {
            ...result,
            previewUrl: track.previewUrl || null,
            durationSec: typeof track.trackTimeMillis === 'number' ? Math.round(track.trackTimeMillis / 1000) : result.durationSec,
            album: track.collectionName || result.album,
            foundTitle: track.trackName || result.foundTitle,
            foundArtist: track.artistName || result.foundArtist,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  if ((!result.previewUrl || !result.isrc) && title) {
    const queries = artist
      ? [`track:"${title}" artist:"${artist}"`, `${artist} ${title}`]
      : [title];
    for (const q of queries) {
      try {
        const res = await safeFetchText(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=6`);
        if (res.ok) {
          const data = JSON.parse(res.text);
          const list = Array.isArray(data?.data) ? data.data : [];
          if (list.length > 0) {
            const ranked = [...(list as DeezerTrackItem[])]
              .map((t) => ({
                t,
                score:
                  scoreTrackSimilarity(
                    String(t.title || ''),
                    String(t.artist?.name || ''),
                    title,
                    artist
                  ) + (t.preview ? 1 : 0),
              }))
              .sort((a, b) => b.score - a.score);
            const item = ranked[0]?.t;
            if (item && (ranked[0].score >= 2 || !artist)) {
              let bpm = result.bpm;
              let isrc = result.isrc;
              if (item.id) {
                try {
                  const detailRes = await safeFetchText(
                    `https://api.deezer.com/track/${encodeURIComponent(String(item.id))}`
                  );
                  if (detailRes.ok) {
                    const detail = JSON.parse(detailRes.text);
                    bpm = bpm ?? sanitizeExactBpm(detail?.bpm);
                    isrc = isrc || (typeof detail?.isrc === 'string' ? detail.isrc : undefined);
                  }
                } catch {
                  // Optional detail enrichment
                }
              }
              result = {
                previewUrl: result.previewUrl || item.preview || null,
                durationSec:
                  result.durationSec ?? (typeof item.duration === 'number' ? item.duration : undefined),
                bpm,
                isrc,
                album: result.album || item.album?.title || undefined,
                foundTitle: result.foundTitle || item.title || undefined,
                foundArtist: result.foundArtist || item.artist?.name || undefined,
              };
              break;
            }
          }
        }
      } catch {
        // Try next query
      }
    }
  }

  if (!result.previewUrl && title) {
    try {
      const term = [artist, title].filter(Boolean).join(' ');
      const res = await safeFetchText(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=5`
      );
      if (res.ok) {
        const data = JSON.parse(res.text);
        const list = Array.isArray(data?.results)
          ? (data.results as ItunesTrackItem[]).filter((t) => Boolean(t.previewUrl))
          : [];
        if (list.length > 0) {
          const ranked = [...list]
            .map((t) => ({
              t,
              score: scoreTrackSimilarity(
                String(t.trackName || ''),
                String(t.artistName || ''),
                title,
                artist
              ),
            }))
            .sort((a, b) => b.score - a.score);
          const item = ranked[0].t;
          result = {
            ...result,
            previewUrl: item.previewUrl || null,
            durationSec:
              result.durationSec ??
              (typeof item.trackTimeMillis === 'number' ? Math.round(item.trackTimeMillis / 1000) : undefined),
            album: result.album || item.collectionName || undefined,
            foundTitle: result.foundTitle || item.trackName || undefined,
            foundArtist: result.foundArtist || item.artistName || undefined,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  // Enrich exact studio BPM and key via ReccoBeats (accepts Spotify Track ID or ISRC)
  // because Deezer frequently returns bpm: 0 on commercial releases.
  const audioFeaturesId = spotifyId || result.isrc;
  if (audioFeaturesId) {
    const features = await lookupReccoBeatsFeatures(audioFeaturesId);
    if (features.bpm) result.bpm = features.bpm;
    if (features.musicalKey) result.musicalKey = features.musicalKey;
  }

  return result;
}

export async function resolveSongLinkOrQuery(
  params: {
    url?: string;
    query?: string;
    title?: string;
    artist?: string;
  },
  options?: SongLinkRequestOptions
): Promise<ResolvedSongPayload> {
  return requestCtx.run(options ?? {}, async () =>
    resolveSongLinkOrQueryInner(params, options?.runtime ?? 'web')
  );
}

async function resolveSongLinkOrQueryInner(
  params: {
    url?: string;
    query?: string;
    title?: string;
    artist?: string;
  },
  runtime: 'web' | 'desktop'
): Promise<ResolvedSongPayload> {
  let rawUrl = (params.url || '').trim();
  let rawQuery = (params.query || '').trim();

  if (rawUrl && !rawQuery) {
    const isUrlOrHostAttempt =
      /^[a-z][a-z0-9+.-]*:/i.test(rawUrl) ||
      /^localhost(?:[:/]|$)/i.test(rawUrl) ||
      net.isIP(rawUrl.split(':')[0]) !== 0 ||
      (!rawUrl.includes(' ') && /\.[a-z]{2,}(?:[/:?#]|$)/i.test(rawUrl));
    if (!isUrlOrHostAttempt) {
      rawQuery = rawUrl;
      rawUrl = '';
    }
  }

  if (!rawUrl) {
    let title = (params.title || '').trim();
    let artist = (params.artist || '').trim();
    if (!title && rawQuery) {
      const parsed = cleanSongTitleForSearch(rawQuery, '');
      title = parsed.title;
      artist = parsed.artist;
    }
    if (!title && !artist) {
      throw new Error('Provide a song URL or "Artist - Track Title" search query.');
    }

    const preview = await lookupCatalogPreview(title, artist);
    const resolvedTitle = preview.foundTitle || title;
    const resolvedArtist = preview.foundArtist || artist;

    const multi = await fetchMultiSourceLyricsConsensus(
      resolvedTitle,
      resolvedArtist,
      preview.durationSec
    );
    const lrc = multi.lrcRes;
    const finalPlainLyrics = multi.reconciled.plainLyrics;
    const lyricsSource = multi.reconciled.lyricsSource;
    const consensus = multi.reconciled.consensus;

    const finalTitle = lrc.title || multi.geniusRes.title || resolvedTitle;
    const finalArtist = lrc.artist || multi.geniusRes.artist || resolvedArtist;
    const durationSec = lrc.durationSec || preview.durationSec;
    const previewUrl = preview.previewUrl;
    const matchedSources = consensus.sources
      .filter((s) => s.status === 'matched')
      .map((s) => s.source);
    const matchedPlatforms = [
      ...matchedSources,
      ...(previewUrl ? ['Preview Stream'] : []),
      ...(preview.bpm ? ['Exact BPM'] : []),
    ];

    const noticeParts: string[] = [];
    if (consensus.sourcesMatched >= 2) {
      noticeParts.push(
        `Cross-checked ${consensus.sourcesMatched} lyric sources (${consensus.agreementPct}% agreement${
          consensus.disputedCount > 0 ? ` · ${consensus.disputedCount} lines with alternates` : ''
        }).`
      );
    } else if (consensus.sourcesMatched === 1) {
      noticeParts.push(
        `Lyrics loaded from ${matchedSources[0] || lyricsSource || 'single source'} (other sites unavailable or blocked).`
      );
    } else if (multi.blockedSources.length > 0) {
      noticeParts.push(
        runtime === 'desktop'
          ? `Lyric sites blocked this request (${multi.blockedSources.join(', ')}). Paste lyrics manually or load a local .lrc/.txt file below.`
          : `Lyric sites blocked this cloud IP (${multi.blockedSources.join(', ')}). Paste lyrics manually, load a local .lrc/.txt file, or try the Desktop app.`
      );
    }
    if (preview.bpm) {
      noticeParts.push(`Exact tempo: ${preview.bpm} BPM${preview.musicalKey ? ` · ${preview.musicalKey}` : ''}.`);
    }
    if (previewUrl) {
      noticeParts.push('30s preview ready for pitch tracking (or load a full local audio file below).');
    } else {
      noticeParts.push('Load a local audio file below to copy full-song vocal pitch.');
    }

    return {
      input: rawQuery || `${artist} - ${title}`.trim(),
      providerId: matchedSources[0]?.toLowerCase() || 'catalog',
      providerName:
        consensus.sourcesMatched >= 2
          ? `${consensus.sourcesMatched}-Site Lyric Consensus`
          : matchedSources[0]
          ? `${matchedSources[0]} + Catalog`
          : 'Catalog Search',
      title: finalTitle || 'Unknown Track',
      artist: finalArtist || '',
      album: lrc.album || preview.album,
      durationSec,
      bpm: preview.bpm,
      musicalKey: preview.musicalKey,
      lyricsSource,
      syncedLyrics: lrc.syncedLyrics,
      plainLyrics: finalPlainLyrics,
      lrcLines: multi.verifiedLrcLines,
      lyricConsensus: consensus,
      directAudioUrl: null,
      previewAudioUrl: previewUrl,
      playableAudioProxyUrl: previewUrl
        ? `/api/song-link/audio-proxy?url=${encodeURIComponent(previewUrl)}`
        : null,
      pitchSourceKind: previewUrl ? 'catalog-preview' : 'none',
      matchedPlatforms: matchedPlatforms.length > 0 ? matchedPlatforms : ['Catalog'],
      instrumental: Boolean(lrc.instrumental),
      notice: noticeParts.join(' '),
    };
  }

  const parsedUrl = await assertSafePublicUrl(rawUrl);
  const provider = detectProvider(parsedUrl);

  if (provider.id === 'lrc-file') {
    const lrcRes = await safeFetchText(parsedUrl.toString(), {}, 512 * 1024);
    if (!lrcRes.ok) {
      throw new Error(`Unable to load LRC file (HTTP ${lrcRes.status}).`);
    }
    const ti = lrcRes.text.match(/\[ti:([^\]]+)\]/i)?.[1]?.trim() || 'Imported LRC';
    const ar = lrcRes.text.match(/\[ar:([^\]]+)\]/i)?.[1]?.trim() || '';
    const al = lrcRes.text.match(/\[al:([^\]]+)\]/i)?.[1]?.trim() || undefined;
    const lrcLines = parseLrcLinesServer(lrcRes.text);
    const plain = lrcLines.map((l) => l.text).join('\n');
    return {
      input: rawUrl,
      providerId: provider.id,
      providerName: provider.name,
      title: ti,
      artist: ar,
      album: al,
      syncedLyrics: lrcRes.text,
      plainLyrics: plain || null,
      lrcLines,
      directAudioUrl: null,
      previewAudioUrl: null,
      playableAudioProxyUrl: null,
      pitchSourceKind: 'none',
      matchedPlatforms: ['LRC'],
      instrumental: false,
    };
  }

  if (provider.id === 'direct-audio') {
    const fileSeg = decodeURIComponent(parsedUrl.pathname.split('/').pop() || 'Audio Track')
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ');
    const cleaned = cleanSongTitleForSearch(fileSeg, '');
    const lrc = await queryLrclib(cleaned.title, cleaned.artist);
    return {
      input: rawUrl,
      providerId: provider.id,
      providerName: provider.name,
      title: lrc.title || cleaned.title || 'Direct Audio Track',
      artist: lrc.artist || cleaned.artist || '',
      album: lrc.album,
      durationSec: lrc.durationSec,
      syncedLyrics: lrc.syncedLyrics,
      plainLyrics: lrc.plainLyrics,
      lrcLines: parseLrcLinesServer(lrc.syncedLyrics, lrc.durationSec),
      directAudioUrl: parsedUrl.toString(),
      previewAudioUrl: null,
      playableAudioProxyUrl: `/api/song-link/audio-proxy?url=${encodeURIComponent(parsedUrl.toString())}`,
      pitchSourceKind: 'direct-audio',
      matchedPlatforms: ['Direct Audio', ...(lrc.syncedLyrics || lrc.plainLyrics ? ['LRCLIB'] : [])],
      instrumental: Boolean(lrc.instrumental),
      notice: 'Direct audio stream ready for full-track YIN DSP vocal pitch tracking.',
    };
  }

  let directAudioUrl: string | null = null;
  let title = '';
  let artist = '';
  let album: string | undefined;
  let durationSec: number | undefined;
  let deezerId: string | undefined;
  let itunesId: string | undefined;
  let spotifyId: string | undefined;
  let directGeniusLyrics: string | null = null;
  let geniusWasBlocked = false;
  const matchedPlatforms = new Set<string>([provider.name]);

  if (provider.id === 'spotify') {
    const spMatch = parsedUrl.pathname.match(/\/track\/([A-Za-z0-9]{15,28})/);
    if (spMatch) spotifyId = spMatch[1];
  }
  if (provider.id === 'deezer') {
    const idMatch = parsedUrl.pathname.match(/\/track\/(\d+)/);
    if (idMatch) deezerId = idMatch[1];
  }
  if (provider.id === 'appleMusic') {
    const trackParam = parsedUrl.searchParams.get('i');
    const pathId = parsedUrl.pathname.match(/\/(\d+)(?:$|\?)/)?.[1];
    itunesId = trackParam || pathId || undefined;
  }
  if (provider.id === 'genius') {
    try {
      const gPage = await fetchGeniusPage(parsedUrl.toString());
      if (gPage.blocked) geniusWasBlocked = true;
      if (gPage.lyrics) directGeniusLyrics = gPage.lyrics;
      if (!title && gPage.title) title = gPage.title;
      if (!artist && gPage.artist) artist = gPage.artist;
    } catch {
      // Fallback to slug metadata
    }
    if (!title) {
      const slug = decodeURIComponent(parsedUrl.pathname.replace(/^\/+|-lyrics\/?$/gi, ''))
        .replace(/-/g, ' ')
        .trim();
      if (slug) title = slug;
    }
  }
  if (provider.id === 'archive') {
    const idMatch = parsedUrl.pathname.match(/\/details\/([^/]+)/);
    if (idMatch) {
      try {
        const metaRes = await safeFetchText(`https://archive.org/metadata/${encodeURIComponent(idMatch[1])}`);
        if (metaRes.ok) {
          const data = JSON.parse(metaRes.text);
          title = data?.metadata?.title || '';
          artist = Array.isArray(data?.metadata?.creator)
            ? data.metadata.creator[0]
            : data?.metadata?.creator || '';
          const files = Array.isArray(data?.files) ? data.files : [];
          const audioFile = (files as ArchiveFileItem[]).find(
            (f) =>
              typeof f?.name === 'string' &&
              /\.(mp3|ogg|flac|wav|m4a)$/i.test(f.name) &&
              (!f.size || Number(f.size) < MAX_AUDIO_PROXY_BYTES)
          );
          if (audioFile?.name) {
            directAudioUrl = `https://archive.org/download/${encodeURIComponent(idMatch[1])}/${encodeURIComponent(audioFile.name)}`;
          }
        }
      } catch {
        // Fallback to HTML meta
      }
    }
  }

  const oembedUrl =
    provider.id === 'spotify'
      ? `https://open.spotify.com/oembed?url=${encodeURIComponent(parsedUrl.toString())}`
      : provider.id === 'youtube' || provider.id === 'youtubeMusic'
      ? `https://www.youtube.com/oembed?url=${encodeURIComponent(parsedUrl.toString())}&format=json`
      : provider.id === 'soundcloud'
      ? `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(parsedUrl.toString())}`
      : provider.id === 'vimeo'
      ? `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(parsedUrl.toString())}`
      : null;

  const odesliReq = safeFetchText(
    `https://api.odesli.co/v1-alpha.1/links?url=${encodeURIComponent(parsedUrl.toString())}`
  ).catch(() => null);

  const oembedReq = oembedUrl
    ? safeFetchText(oembedUrl).catch(() => null)
    : Promise.resolve(null);

  const [odesliRes, oembedRes] = await Promise.all([odesliReq, oembedReq]);

  if (odesliRes?.ok) {
    try {
      const oData = JSON.parse(odesliRes.text);
      const entities = oData?.entitiesByUniqueId || {};
      const allEntities = Object.values(entities) as OdesliEntity[];
      const preferred =
        allEntities.find((e) => e.apiProvider === 'spotify') ||
        allEntities.find((e) => e.apiProvider === 'itunes') ||
        allEntities.find((e) => e.apiProvider === 'deezer') ||
        allEntities[0];
      if (preferred) {
        if (!title && preferred.title) title = String(preferred.title);
        if (!artist && preferred.artistName) artist = String(preferred.artistName);
      }
      if (oData?.linksByPlatform) {
        for (const p of Object.keys(oData.linksByPlatform)) {
          matchedPlatforms.add(p);
          const entId = oData.linksByPlatform[p]?.entityUniqueId;
          const ent = entId ? entities[entId] : null;
          if (p === 'deezer' && ent?.id && !deezerId) deezerId = String(ent.id);
          if (p === 'itunes' && ent?.id && !itunesId) itunesId = String(ent.id);
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  if ((!title || !artist) && oembedRes?.ok) {
    try {
      const oe = JSON.parse(oembedRes.text);
      const cleaned = cleanSongTitleForSearch(
        oe.title || title || '',
        oe.author_name || artist || ''
      );
      if (!title) title = cleaned.title;
      if (!artist) artist = cleaned.artist;
    } catch {
      // Ignore
    }
  }

  if (!title || !artist || (!directAudioUrl && (provider.id === 'bandcamp' || provider.id === 'audiomack'))) {
    try {
      const pageRes = await safeFetchText(parsedUrl.toString());
      if (pageRes.ok && pageRes.contentType.includes('text/html')) {
        const meta = extractMetaFromHtml(pageRes.text);
        if (!title && meta.title) title = meta.title;
        if (!artist && meta.artist) artist = meta.artist;
        if (!album && meta.album) album = meta.album;
        if (!directAudioUrl && meta.audioUrl && AUDIO_EXTENSIONS.test(meta.audioUrl)) {
          directAudioUrl = meta.audioUrl;
        }
      }
    } catch {
      // Keep whatever metadata we resolved
    }
  }

  const cleanedFinal = cleanSongTitleForSearch(title, artist);
  title = cleanedFinal.title;
  artist = cleanedFinal.artist;

  const [catalogPreview, multi] = await Promise.all([
    lookupCatalogPreview(title, artist, deezerId, itunesId, spotifyId),
    fetchMultiSourceLyricsConsensus(title, artist, durationSec, {
      directGeniusLyrics,
      directGeniusBlocked: geniusWasBlocked,
    }),
  ]);

  const lrc = multi.lrcRes;
  const finalPlainLyrics = multi.reconciled.plainLyrics;
  const lyricsSource = multi.reconciled.lyricsSource;
  const consensus = multi.reconciled.consensus;

  const finalTitle = lrc.title || catalogPreview.foundTitle || title || 'Resolved Track';
  const finalArtist = lrc.artist || catalogPreview.foundArtist || artist || '';
  const finalDuration = lrc.durationSec || catalogPreview.durationSec || durationSec;
  const previewUrl = catalogPreview.previewUrl;
  const chosenAudio = directAudioUrl || previewUrl;

  for (const s of consensus.sources) {
    if (s.status === 'matched') matchedPlatforms.add(s.source);
  }
  if (catalogPreview.bpm) {
    matchedPlatforms.add('Exact BPM');
  }

  const noticeParts: string[] = [];
  if (consensus.sourcesMatched >= 2) {
    noticeParts.push(
      `Cross-checked ${consensus.sourcesMatched} lyric sources (${consensus.agreementPct}% agreement${
        consensus.disputedCount > 0 ? ` · ${consensus.disputedCount} lines with alternates` : ''
      }).`
    );
  } else if (consensus.sourcesMatched === 1) {
    noticeParts.push(
      `Lyrics loaded from ${lyricsSource || 'single source'} (other sites unavailable or blocked).`
    );
  } else if (multi.blockedSources.length > 0) {
    noticeParts.push(
      runtime === 'desktop'
        ? `Lyric sites blocked this request (${multi.blockedSources.join(', ')}). Paste lyrics manually or load a local .lrc/.txt file below.`
        : `Lyric sites blocked this cloud IP (${multi.blockedSources.join(', ')}). Paste lyrics manually, load a local .lrc/.txt file, or try the Desktop app.`
    );
  }
  if (catalogPreview.bpm) {
    noticeParts.push(
      `Exact tempo: ${catalogPreview.bpm} BPM${catalogPreview.musicalKey ? ` · ${catalogPreview.musicalKey}` : ''}.`
    );
  }
  if (directAudioUrl) {
    noticeParts.push(`${provider.name} exposes a direct open audio stream for full-track vocal pitch tracking.`);
  } else if (previewUrl) {
    noticeParts.push(`${provider.name} restricts raw full-track downloads; resolved official 30s preview for pitch tracking (or load a local audio file below).`);
  } else {
    noticeParts.push(`${provider.name} restricts raw audio streams; load any local vocal/song audio file below to copy pitch.`);
  }

  return {
    input: rawUrl,
    providerId: provider.id,
    providerName: provider.name,
    title: finalTitle,
    artist: finalArtist,
    album: lrc.album || catalogPreview.album || album,
    durationSec: finalDuration,
    bpm: catalogPreview.bpm,
    musicalKey: catalogPreview.musicalKey,
    lyricsSource,
    syncedLyrics: lrc.syncedLyrics,
    plainLyrics: finalPlainLyrics,
    lrcLines: multi.verifiedLrcLines,
    lyricConsensus: consensus,
    directAudioUrl,
    previewAudioUrl: previewUrl,
    playableAudioProxyUrl: chosenAudio
      ? `/api/song-link/audio-proxy?url=${encodeURIComponent(chosenAudio)}`
      : null,
    pitchSourceKind: directAudioUrl
      ? 'direct-audio'
      : previewUrl
      ? 'catalog-preview'
      : 'none',
    matchedPlatforms: Array.from(matchedPlatforms),
    instrumental: Boolean(lrc.instrumental),
    notice: noticeParts.join(' '),
  };
}
