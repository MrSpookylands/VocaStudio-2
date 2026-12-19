import dns from 'node:dns/promises';
import net from 'node:net';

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
  syncedLyrics: string | null;
  plainLyrics: string | null;
  lrcLines: Array<{ startSec: number; endSec: number; text: string }>;
  directAudioUrl: string | null;
  previewAudioUrl: string | null;
  playableAudioProxyUrl: string | null;
  pitchSourceKind: 'direct-audio' | 'catalog-preview' | 'none';
  matchedPlatforms: string[];
  instrumental: boolean;
  notice?: string;
}

const REQUEST_TIMEOUT_MS = 8500;
const MAX_METADATA_BYTES = 1024 * 1024 * 1.5; // 1.5 MB HTML/JSON cap
const MAX_AUDIO_PROXY_BYTES = 15 * 1024 * 1024; // 15 MB audio stream cap
const USER_AGENT = 'VocaStudio/1.7.3 (+https://vocastudio.app)';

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
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const res = await fetch(validated.toString(), {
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
  maxBytes = MAX_AUDIO_PROXY_BYTES
): Promise<{ status: number; contentType: string; data: Buffer }> {
  let currentUrl = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const validated = await assertSafePublicUrl(currentUrl);
    const res = await fetch(validated.toString(), {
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
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, d) => String.fromCharCode(Number(d)))
    .trim();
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
    .replace(/\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|lyrics?|mv|hd|4k|audio)\s*[\)\]]/gi, '')
    .replace(/\s*\|\s*.*$/, '')
    .trim();
  let artist = rawArtist.replace(/\s*-\s*topic$/i, '').trim();

  if (!artist && title.includes(' - ')) {
    const [left, ...rest] = title.split(' - ');
    if (left.trim() && rest.join(' - ').trim()) {
      artist = left.trim();
      title = rest.join(' - ').trim();
    }
  }

  return { title, artist };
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
}> {
  if (!title && !artist) {
    return { syncedLyrics: null, plainLyrics: null };
  }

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
      if (res.ok && res.text) {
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
          };
        }
      }
    } catch {
      // Fallback to LRCLIB search
    }
  }

  try {
    const queryStr = [artist, title].filter(Boolean).join(' ');
    const qs = new URLSearchParams({ q: queryStr });
    const res = await safeFetchText(`https://lrclib.net/api/search?${qs.toString()}`);
    if (res.ok && res.text) {
      const list = JSON.parse(res.text);
      if (Array.isArray(list) && list.length > 0) {
        const sorted = [...list].sort((a, b) => {
          const syncScoreA = a.syncedLyrics ? 2 : a.plainLyrics ? 1 : 0;
          const syncScoreB = b.syncedLyrics ? 2 : b.plainLyrics ? 1 : 0;
          if (syncScoreB !== syncScoreA) return syncScoreB - syncScoreA;
          if (durationSec && typeof a.duration === 'number' && typeof b.duration === 'number') {
            return Math.abs(a.duration - durationSec) - Math.abs(b.duration - durationSec);
          }
          return 0;
        });
        const best = sorted[0];
        return {
          syncedLyrics: best.syncedLyrics || null,
          plainLyrics: best.plainLyrics || null,
          durationSec: typeof best.duration === 'number' ? best.duration : undefined,
          title: best.trackName || title,
          artist: best.artistName || artist,
          album: best.albumName || undefined,
          instrumental: Boolean(best.instrumental),
        };
      }
    }
  } catch {
    // Ignore search failure
  }

  return { syncedLyrics: null, plainLyrics: null };
}

async function lookupCatalogPreview(
  title: string,
  artist: string,
  deezerId?: string,
  itunesId?: string
): Promise<{
  previewUrl: string | null;
  durationSec?: number;
  bpm?: number;
  album?: string;
  foundTitle?: string;
  foundArtist?: string;
}> {
  const sanitizeBpm = (raw: unknown): number | undefined => {
    const n = typeof raw === 'number' ? Math.round(raw) : Number.NaN;
    return Number.isFinite(n) && n >= 45 && n <= 240 ? n : undefined;
  };

  if (deezerId) {
    try {
      const res = await safeFetchText(`https://api.deezer.com/track/${encodeURIComponent(deezerId)}`);
      if (res.ok) {
        const d = JSON.parse(res.text);
        if (d && !d.error) {
          return {
            previewUrl: d.preview || null,
            durationSec: typeof d.duration === 'number' ? d.duration : undefined,
            bpm: sanitizeBpm(d.bpm),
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

  if (itunesId) {
    try {
      const res = await safeFetchText(`https://itunes.apple.com/lookup?id=${encodeURIComponent(itunesId)}&entity=song`);
      if (res.ok) {
        const data = JSON.parse(res.text);
        const track = Array.isArray(data.results) ? data.results.find((r: any) => r.previewUrl || r.trackName) : null;
        if (track) {
          return {
            previewUrl: track.previewUrl || null,
            durationSec: typeof track.trackTimeMillis === 'number' ? Math.round(track.trackTimeMillis / 1000) : undefined,
            album: track.collectionName || undefined,
            foundTitle: track.trackName || undefined,
            foundArtist: track.artistName || undefined,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  if (title) {
    try {
      const q = artist ? `track:"${title}" artist:"${artist}"` : title;
      const res = await safeFetchText(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`);
      if (res.ok) {
        const data = JSON.parse(res.text);
        const item = Array.isArray(data?.data) ? data.data.find((t: any) => Boolean(t.preview)) : null;
        if (item) {
          let bpm: number | undefined;
          if (item.id) {
            try {
              const detailRes = await safeFetchText(
                `https://api.deezer.com/track/${encodeURIComponent(String(item.id))}`
              );
              if (detailRes.ok) {
                const detail = JSON.parse(detailRes.text);
                bpm = sanitizeBpm(detail?.bpm);
              }
            } catch {
              // BPM is optional enrichment
            }
          }
          return {
            previewUrl: item.preview || null,
            durationSec: typeof item.duration === 'number' ? item.duration : undefined,
            bpm,
            album: item.album?.title || undefined,
            foundTitle: item.title || undefined,
            foundArtist: item.artist?.name || undefined,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  if (title) {
    try {
      const term = [artist, title].filter(Boolean).join(' ');
      const res = await safeFetchText(
        `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&media=music&entity=song&limit=3`
      );
      if (res.ok) {
        const data = JSON.parse(res.text);
        const item = Array.isArray(data?.results) ? data.results.find((t: any) => Boolean(t.previewUrl)) : null;
        if (item) {
          return {
            previewUrl: item.previewUrl || null,
            durationSec: typeof item.trackTimeMillis === 'number' ? Math.round(item.trackTimeMillis / 1000) : undefined,
            album: item.collectionName || undefined,
            foundTitle: item.trackName || undefined,
            foundArtist: item.artistName || undefined,
          };
        }
      }
    } catch {
      // Fall through
    }
  }

  return { previewUrl: null };
}

export async function resolveSongLinkOrQuery(params: {
  url?: string;
  query?: string;
  title?: string;
  artist?: string;
}): Promise<ResolvedSongPayload> {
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
    const lrc = await queryLrclib(resolvedTitle, resolvedArtist, preview.durationSec);
    const finalTitle = lrc.title || resolvedTitle;
    const finalArtist = lrc.artist || resolvedArtist;
    const durationSec = lrc.durationSec || preview.durationSec;
    const previewUrl = preview.previewUrl;

    return {
      input: rawQuery || `${artist} - ${title}`.trim(),
      providerId: 'lrclib',
      providerName: 'Catalog Search + LRCLIB',
      title: finalTitle || 'Unknown Track',
      artist: finalArtist || '',
      album: lrc.album || preview.album,
      durationSec,
      syncedLyrics: lrc.syncedLyrics,
      plainLyrics: lrc.plainLyrics,
      lrcLines: parseLrcLinesServer(lrc.syncedLyrics, durationSec),
      directAudioUrl: null,
      previewAudioUrl: previewUrl,
      playableAudioProxyUrl: previewUrl
        ? `/api/song-link/audio-proxy?url=${encodeURIComponent(previewUrl)}`
        : null,
      pitchSourceKind: previewUrl ? 'catalog-preview' : 'none',
      matchedPlatforms: ['LRCLIB', ...(previewUrl ? ['Preview Stream'] : [])],
      instrumental: Boolean(lrc.instrumental),
      notice: previewUrl
        ? 'Matched 30s official catalog preview for YIN vocal pitch tracking; drop a local audio stem anytime for full-song tracking.'
        : 'Lyrics matched via LRCLIB. Drop a local audio file below to copy vocal pitch from audio.',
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
  const matchedPlatforms = new Set<string>([provider.name]);

  if (provider.id === 'deezer') {
    const idMatch = parsedUrl.pathname.match(/\/track\/(\d+)/);
    if (idMatch) deezerId = idMatch[1];
  }
  if (provider.id === 'appleMusic') {
    const trackParam = parsedUrl.searchParams.get('i');
    const pathId = parsedUrl.pathname.match(/\/(\d+)(?:$|\?)/)?.[1];
    itunesId = trackParam || pathId || undefined;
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
          const audioFile = files.find(
            (f: any) =>
              typeof f?.name === 'string' &&
              /\.(mp3|ogg|flac|wav|m4a)$/i.test(f.name) &&
              (!f.size || Number(f.size) < MAX_AUDIO_PROXY_BYTES)
          );
          if (audioFile) {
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
      const allEntities = Object.values(entities) as Array<any>;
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

  const [catalogPreview, lrc] = await Promise.all([
    lookupCatalogPreview(title, artist, deezerId, itunesId),
    queryLrclib(title, artist, durationSec),
  ]);

  const finalTitle = lrc.title || catalogPreview.foundTitle || title || 'Resolved Track';
  const finalArtist = lrc.artist || catalogPreview.foundArtist || artist || '';
  const finalDuration = lrc.durationSec || catalogPreview.durationSec || durationSec;
  const previewUrl = catalogPreview.previewUrl;
  const chosenAudio = directAudioUrl || previewUrl;

  if (lrc.syncedLyrics || lrc.plainLyrics) {
    matchedPlatforms.add('LRCLIB');
  }

  let notice: string | undefined;
  if (directAudioUrl) {
    notice = `${provider.name} exposes a direct open audio stream for full-track YIN vocal pitch tracking.`;
  } else if (previewUrl) {
    notice = `${provider.name} restricts raw full-track downloads; resolved official 30s catalog preview for YIN vocal pitch tracking (or load a local audio stem below).`;
  } else {
    notice = `${provider.name} restricts raw audio streams; lyrics are ready and you can load any local vocal/song audio file below to copy pitch.`;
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
    syncedLyrics: lrc.syncedLyrics,
    plainLyrics: lrc.plainLyrics,
    lrcLines: parseLrcLinesServer(lrc.syncedLyrics, finalDuration),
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
    notice,
  };
}
