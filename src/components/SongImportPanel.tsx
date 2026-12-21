import { useRef, useState } from 'react';
import {
  AlertCircle,
  AudioWaveform,
  FileText,
  Link2,
  Loader2,
  Music,
  Search,
  Upload,
} from 'lucide-react';
import type {
  LrcTimedLine,
  SongResolveResult,
  SynthEngine,
  TimeSignature,
  VoicebankProfile,
} from '../types/studio';
import { SYNTH_PROFILES } from '../data/synthProfiles';
import { parseLrcText, stripLrcMarkup } from '../utils/lrcParser';
import { midiToNoteName } from '../utils/musicTheory';
import {
  decodeAndTrackAudioBufferSource,
  type PitchTrackingResult,
} from '../utils/yinPitchTracker';
import { findBestLrcWindowForPreview } from '../utils/previewAligner';
import {
  fetchResolvedSongAudioBuffer,
  isDesktopApp,
  openSongImportFileWithPlatform,
  resolveSongWithPlatform,
} from '../utils/platform';

export interface ApplySongLyricsPayload {
  title: string;
  artist?: string;
  lyrics: string;
  lrcLines: LrcTimedLine[];
  bpm?: number;
  timeSignature?: TimeSignature;
  musicalKey?: string;
}

export interface ApplySongPitchPayload {
  title: string;
  lyrics?: string;
  lrcLines?: LrcTimedLine[];
  pitchResult: PitchTrackingResult;
  preserveRange: boolean;
  detectedBpm?: number;
  detectedTimeSignature?: TimeSignature;
  musicalKey?: string;
  previewDurationSec?: number;
}

interface SongImportPanelProps {
  lyrics: string;
  bpm: number;
  musicalKey: string;
  engine: SynthEngine;
  activeVoicebank: VoicebankProfile;
  ecoMode: boolean;
  onApplyExtractedLyrics: (payload: ApplySongLyricsPayload) => void;
  onApplyExtractedPitch: (payload: ApplySongPitchPayload) => void;
  onApplyLyricsAndPitch: (payload: ApplySongPitchPayload & ApplySongLyricsPayload) => void;
}

function formatDuration(sec?: number): string {
  if (!sec || !Number.isFinite(sec) || sec <= 0) return '—';
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}:${rem.toString().padStart(2, '0')}`;
}

export function SongImportPanel({
  lyrics,
  bpm,
  musicalKey,
  engine,
  activeVoicebank,
  ecoMode,
  onApplyExtractedLyrics,
  onApplyExtractedPitch,
  onApplyLyricsAndPitch,
}: SongImportPanelProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [resolving, setResolving] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [trackProgress, setTrackProgress] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [resolved, setResolved] = useState<SongResolveResult | null>(null);
  const [localAudioFile, setLocalAudioFile] = useState<File | null>(null);
  const [localLrcOverride, setLocalLrcOverride] = useState<{
    title?: string;
    plainLyrics: string;
    lines: LrcTimedLine[];
  } | null>(null);

  const [autoDetectBpm, setAutoDetectBpm] = useState(true);
  const [snapToKey, setSnapToKey] = useState(false);
  const [foldToVoicebank, setFoldToVoicebank] = useState(false);
  const [alignWithLrc, setAlignWithLrc] = useState(true);
  const [lastPitchResult, setLastPitchResult] = useState<PitchTrackingResult | null>(
    null
  );
  const [lastWindowSummary, setLastWindowSummary] = useState<string | null>(null);

  const resolvedCleanSynced =
    resolved?.lrcLines && resolved.lrcLines.length > 0
      ? resolved.lrcLines.map((l) => l.text).join('\n')
      : resolved?.syncedLyrics
      ? resolved.syncedLyrics
          .split(/\r?\n/)
          .map((line) => stripLrcMarkup(line))
          .filter(Boolean)
          .join('\n')
      : '';
  const effectiveLyrics =
    localLrcOverride?.plainLyrics ||
    resolved?.plainLyrics ||
    resolvedCleanSynced ||
    '';
  const effectiveLrcLines =
    localLrcOverride?.lines || resolved?.lrcLines || [];
  const effectiveTitle =
    localLrcOverride?.title ||
    resolved?.title ||
    (localAudioFile
      ? localAudioFile.name.replace(/\.[^.]+$/, '')
      : 'Imported Song');

  const hasLyricsSource = effectiveLyrics.trim().length > 0;
  const hasAudioSource = Boolean(
    localAudioFile ||
      resolved?.playableAudioProxyUrl ||
      resolved?.directAudioUrl ||
      resolved?.previewAudioUrl
  );

  const handleResolveSong = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleaned = queryInput.trim();
    if (!cleaned) {
      setErrorMsg('Paste a song link or enter "Artist - Title" to resolve.');
      return;
    }

    setErrorMsg(null);
    setResolving(true);
    setLastPitchResult(null);
    setLastWindowSummary(null);
    setLocalLrcOverride(null);
    setLocalAudioFile(null);

    try {
      const data = await resolveSongWithPlatform(cleaned);
      setResolved(data);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to resolve song metadata and lyrics.'
      );
    } finally {
      setResolving(false);
    }
  };

  const handleLocalFileChange = async (file: File) => {
    setErrorMsg(null);
    setLastPitchResult(null);
    setLastWindowSummary(null);
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.lrc') || lower.endsWith('.txt')) {
      try {
        const text = await file.text();
        const parsed = parseLrcText(text);
        if (parsed.lines.length > 0) {
          setLocalLrcOverride({
            title: parsed.title || file.name.replace(/\.[^.]+$/, ''),
            plainLyrics: parsed.plainLyrics,
            lines: parsed.lines,
          });
        } else {
          setLocalLrcOverride({
            title: file.name.replace(/\.[^.]+$/, ''),
            plainLyrics: text.trim(),
            lines: [],
          });
        }
      } catch {
        setErrorMsg('Unable to read the selected .lrc or text lyric file.');
      }
      return;
    }

    setLocalAudioFile(file);
  };

  const runYinPitchExtraction = async (): Promise<PitchTrackingResult> => {
    setTracking(true);
    setTrackProgress(5);
    setErrorMsg(null);
    try {
      let arrayBuf: ArrayBuffer;
      if (localAudioFile) {
        arrayBuf = await localAudioFile.arrayBuffer();
      } else if (resolved) {
        arrayBuf = await fetchResolvedSongAudioBuffer(resolved);
      } else {
        throw new Error(
          'No downloadable audio stream found for this provider. Upload a local audio file below to copy its vocal pitch.'
        );
      }

      setTrackProgress(18);
      const lockedTargetBpm = autoDetectBpm
        ? localAudioFile
          ? undefined
          : resolved?.bpm
        : bpm;
      const result = await decodeAndTrackAudioBufferSource(arrayBuf, {
        targetBpm: lockedTargetBpm,
        autoDetectBpm: autoDetectBpm && !lockedTargetBpm,
        snapScaleKey: snapToKey ? musicalKey : null,
        lowSpecFast: ecoMode,
        onProgress: (pct) => {
          setTrackProgress(Math.max(18, Math.min(100, pct)));
        },
      });

      if (result.notes.length === 0) {
        throw new Error(
          'No clear monophonic vocal melody was detected in this audio source.'
        );
      }

      setLastPitchResult(result);
      return result;
    } finally {
      setTracking(false);
    }
  };

  const handleExtractLyricsOnly = () => {
    if (!hasLyricsSource) return;
    setErrorMsg(null);
    onApplyExtractedLyrics({
      title: effectiveTitle,
      artist: resolved?.artist,
      lyrics: effectiveLyrics,
      lrcLines: effectiveLrcLines,
      bpm: resolved?.bpm,
      timeSignature: resolved?.timeSignature,
      musicalKey: resolved?.musicalKey,
    });
  };

  const buildWindowSummary = (
    pitchResult: PitchTrackingResult,
    usedLrc: LrcTimedLine[] | undefined,
    activeBpm: number
  ): string | null => {
    const longestHold =
      typeof pitchResult.longestNoteBeats === 'number'
        ? pitchResult.longestNoteBeats
        : pitchResult.notes.reduce((mx, n) => Math.max(mx, n.durationBeats), 0);
    const holdLabel = `Max hold ${longestHold.toFixed(1)} beats`;
    if (usedLrc && usedLrc.length > 0) {
      const match = findBestLrcWindowForPreview(
        usedLrc,
        pitchResult.notes,
        pitchResult.analyzedSec,
        activeBpm
      );
      if (match.matchedLines.length > 0) {
        return `Aligned ${formatDuration(match.windowStartSec)}–${formatDuration(match.windowEndSec)} · ${match.matchedLines.length} lines · ${holdLabel}`;
      }
    }
    return `Exact timing (intro skipped) · ${holdLabel}`;
  };

  const handleCopyPitchOnly = async () => {
    if (!hasAudioSource) return;
    const useSongLrc = alignWithLrc && effectiveLrcLines.length > 0 && hasLyricsSource;
    const lyricsToUse = useSongLrc
      ? effectiveLyrics
      : lyrics.trim()
      ? undefined
      : hasLyricsSource
      ? effectiveLyrics
      : undefined;
    const lrcToUse = useSongLrc ? effectiveLrcLines : undefined;

    if (!lyrics.trim() && !lyricsToUse) {
      setErrorMsg(
        'Enter lyrics in the left rail first (or resolve a song with lyrics and use "Match Lyrics & Pitch").'
      );
      return;
    }
    try {
      const pitchResult = await runYinPitchExtraction();
      const chosenBpm = autoDetectBpm
        ? localAudioFile
          ? pitchResult.detectedBpm
          : resolved?.bpm || pitchResult.detectedBpm
        : undefined;
      const effectiveBpm = chosenBpm || bpm;
      const chosenKey = localAudioFile ? undefined : resolved?.musicalKey;
      setLastWindowSummary(buildWindowSummary(pitchResult, lrcToUse, effectiveBpm));
      onApplyExtractedPitch({
        title: effectiveTitle,
        lyrics: lyricsToUse,
        lrcLines: lrcToUse,
        pitchResult,
        preserveRange: !foldToVoicebank,
        detectedBpm: chosenBpm,
        detectedTimeSignature: autoDetectBpm
          ? localAudioFile
            ? pitchResult.detectedTimeSignature
            : resolved?.timeSignature || pitchResult.detectedTimeSignature
          : undefined,
        musicalKey: chosenKey,
        previewDurationSec: pitchResult.analyzedSec,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Vocal pitch extraction failed.'
      );
    }
  };

  const handleMatchBoth = async () => {
    if (!hasAudioSource || !hasLyricsSource) return;
    try {
      const pitchResult = await runYinPitchExtraction();
      const chosenBpm = autoDetectBpm
        ? localAudioFile
          ? pitchResult.detectedBpm
          : resolved?.bpm || pitchResult.detectedBpm
        : undefined;
      const effectiveBpm = chosenBpm || bpm;
      const lrcToUse = alignWithLrc ? effectiveLrcLines : [];
      setLastWindowSummary(buildWindowSummary(pitchResult, lrcToUse, effectiveBpm));
      onApplyLyricsAndPitch({
        title: effectiveTitle,
        artist: resolved?.artist,
        lyrics: effectiveLyrics,
        lrcLines: lrcToUse,
        pitchResult,
        preserveRange: !foldToVoicebank,
        bpm: localAudioFile ? undefined : resolved?.bpm,
        timeSignature: localAudioFile ? undefined : resolved?.timeSignature,
        detectedBpm: chosenBpm,
        detectedTimeSignature: autoDetectBpm
          ? localAudioFile
            ? pitchResult.detectedTimeSignature
            : resolved?.timeSignature || pitchResult.detectedTimeSignature
          : undefined,
        musicalKey: localAudioFile ? undefined : resolved?.musicalKey,
        previewDurationSec: pitchResult.analyzedSec,
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to match lyrics and vocal pitch.'
      );
    }
  };

  const busy = resolving || tracking;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-[#F1F5F9]">
            Song Link & Audio Import
          </h2>
          <span className="text-[10px] font-mono text-[#38BDF8] uppercase tracking-wider">
            Local DSP
          </span>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Paste a song link or search &quot;Artist - Title&quot; to extract synced lyrics or copy vocal pitch via local YIN F0 tracking.
        </p>
      </div>

      {/* URL / Search Form */}
      <form onSubmit={handleResolveSong} className="space-y-2">
        <label
          htmlFor="song-link-input"
          className="block text-[11px] font-medium text-[#CBD5E1]"
        >
          Song URL or Artist – Title
        </label>
        <div className="relative">
          <Link2 className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            id="song-link-input"
            type="text"
            value={queryInput}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder="https://open.spotify.com/track/... or Artist - Song"
            disabled={busy}
            className="w-full pl-8 pr-2.5 py-2 text-xs rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] placeholder-[#475569] focus:outline-none focus:border-[#38BDF8]"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !queryInput.trim()}
          className="w-full py-2 px-3 rounded-md bg-[#1E293B] border border-[#334155] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] flex items-center justify-center gap-2 disabled:opacity-50 transition-colors cursor-pointer whitespace-nowrap"
        >
          {resolving ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
              <span>Resolving Song...</span>
            </>
          ) : (
            <>
              <Search className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Resolve Song</span>
            </>
          )}
        </button>
      </form>

      {/* Supported Providers */}
      <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] text-[10px] text-[#64748B] leading-relaxed">
        <span className="text-[#94A3B8] font-medium">Supported links: </span>
        Spotify, Apple Music, YouTube / YT Music, SoundCloud, Bandcamp, Deezer, Tidal, Audiomack, Amazon Music, Vimeo, Archive.org, Genius, LRCLIB, or direct audio / .lrc URLs.
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div
          role="alert"
          className="p-2.5 rounded-md bg-[#450A0A]/70 border border-[#DC2626]/70 text-[11px] text-[#FECACA] flex items-start gap-2"
        >
          <AlertCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* Resolved Song Card */}
      {resolved && (
        <div className="p-3 rounded-md bg-[#161C28] border border-[#242D3D] space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#F1F5F9] truncate">
                {resolved.title}
              </div>
              <div className="text-[11px] text-[#94A3B8] truncate">
                {resolved.artist}
                {resolved.album ? ` · ${resolved.album}` : ''}
              </div>
            </div>
            <span className="px-1.5 py-0.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[10px] font-mono text-[#38BDF8] shrink-0">
              {resolved.providerName}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums pt-1 border-t border-[#242D3D]/80">
            <div className="p-1.5 rounded bg-[#0B0E14]">
              <div className="text-[#64748B]">TEMPO / KEY</div>
              <div className="text-[#F1F5F9] mt-0.5 truncate">
                {resolved.bpm
                  ? `${resolved.bpm} BPM${resolved.musicalKey ? ` · ${resolved.musicalKey.split(' ')[0]}` : ''}`
                  : formatDuration(resolved.durationSec)}
              </div>
            </div>
            <div className="p-1.5 rounded bg-[#0B0E14]">
              <div className="text-[#64748B]">LYRICS</div>
              <div
                className={`mt-0.5 truncate ${
                  resolved.lyricsSource === 'Genius'
                    ? 'text-[#22C55E]'
                    : resolved.lrcLines.length > 0
                    ? 'text-[#22C55E]'
                    : resolved.plainLyrics
                    ? 'text-[#38BDF8]'
                    : 'text-[#64748B]'
                }`}
              >
                {resolved.lyricsSource === 'Genius'
                  ? resolved.lrcLines.length > 0
                    ? `Genius + ${resolved.lrcLines.length} LRC`
                    : 'Genius.com'
                  : resolved.lrcLines.length > 0
                  ? `${resolved.lrcLines.length} LRC lines`
                  : resolved.plainLyrics
                  ? resolved.lyricsSource || 'Plain text'
                  : 'None'}
              </div>
            </div>
            <div className="p-1.5 rounded bg-[#0B0E14]">
              <div className="text-[#64748B]">AUDIO</div>
              <div
                className={`mt-0.5 ${
                  resolved.pitchSourceKind === 'direct-audio'
                    ? 'text-[#22C55E]'
                    : resolved.pitchSourceKind === 'catalog-preview'
                    ? 'text-[#F59E0B]'
                    : 'text-[#64748B]'
                }`}
              >
                {resolved.pitchSourceKind === 'direct-audio'
                  ? 'Full stream'
                  : resolved.pitchSourceKind === 'catalog-preview'
                  ? '30s preview'
                  : 'Local needed'}
              </div>
            </div>
          </div>

          {resolved.notice && (
            <p className="text-[11px] text-[#94A3B8] leading-snug">
              {resolved.notice}
            </p>
          )}
        </div>
      )}

      {/* Local Audio / .lrc Fallback */}
      <div className="space-y-1.5">
        <input
          ref={fileInputRef}
          type="file"
          accept=".mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,.lrc,.txt"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void handleLocalFileChange(file);
            }
            e.target.value = '';
          }}
        />
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (isDesktopApp()) {
              void openSongImportFileWithPlatform()
                .then((res) => {
                  if (!res.canceled && res.file) {
                    void handleLocalFileChange(res.file);
                  }
                })
                .catch((err) => {
                  setErrorMsg(
                    err instanceof Error
                      ? err.message
                      : 'Unable to open selected file.'
                  );
                });
            } else {
              fileInputRef.current?.click();
            }
          }}
          className="w-full py-2 px-3 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-medium text-[#CBD5E1] flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <Upload className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>
            {localAudioFile
              ? `Audio: ${localAudioFile.name}`
              : 'Load Local Audio or .lrc File'}
          </span>
        </button>

        {localLrcOverride && (
          <div className="px-2.5 py-1.5 rounded bg-[#0B0E14] border border-[#22C55E]/40 text-[11px] text-[#CBD5E1] flex items-center justify-between gap-2">
            <span className="truncate">
              Loaded {localLrcOverride.lines.length > 0 ? `${localLrcOverride.lines.length} timed LRC lines` : 'local text lyrics'}
            </span>
            <button
              type="button"
              onClick={() => setLocalLrcOverride(null)}
              className="text-[10px] text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
            >
              Clear
            </button>
          </div>
        )}
      </div>

      {/* YIN DSP Pitch Tracking Settings */}
      <div className="p-3 rounded-md bg-[#161C28] border border-[#242D3D] space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#F1F5F9]">
            YIN Pitch Tracker Options
          </span>
          <span className="text-[10px] font-mono text-[#64748B]">
            {ecoMode ? '9.6kHz Eco' : '11kHz Wide'}
          </span>
        </div>

        <label className="flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={autoDetectBpm}
            onChange={(e) => setAutoDetectBpm(e.target.checked)}
            className="accent-[#38BDF8]"
          />
          <span>Auto-detect song tempo (BPM)</span>
        </label>

        <label className="flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={snapToKey}
            onChange={(e) => setSnapToKey(e.target.checked)}
            className="accent-[#38BDF8]"
          />
          <span>Snap extracted notes to {musicalKey}</span>
        </label>

        <label className="flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer select-none">
          <input
            type="checkbox"
            checked={foldToVoicebank}
            onChange={(e) => setFoldToVoicebank(e.target.checked)}
            className="accent-[#38BDF8]"
          />
          <span>
            Fold octaves into {activeVoicebank.name} (
            {midiToNoteName(activeVoicebank.minMidi)}–
            {midiToNoteName(activeVoicebank.maxMidi)})
          </span>
        </label>

        {effectiveLrcLines.length > 0 && (
          <label className="flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={alignWithLrc}
              onChange={(e) => setAlignWithLrc(e.target.checked)}
              className="accent-[#38BDF8]"
            />
            <span>Align lyrics to song timestamps (LRC)</span>
          </label>
        )}
      </div>

      {/* Live YIN Tracking Progress */}
      {tracking && (
        <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#38BDF8]/50 space-y-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-[#38BDF8] font-medium">
              Analyzing vocal pitch contour...
            </span>
            <span className="font-mono tabular-nums text-[#F1F5F9]">
              {trackProgress}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded bg-[#1E293B] overflow-hidden">
            <div
              className="h-full bg-[#38BDF8] transition-all duration-150"
              style={{ width: `${trackProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Last Extracted Pitch Telemetry */}
      {lastPitchResult && !tracking && (
        <div className="space-y-1.5">
          <div className="px-2.5 py-2 rounded-md bg-[#0B0E14] border border-[#22C55E]/40 text-[11px] font-mono tabular-nums text-[#CBD5E1] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span>
                {lastPitchResult.notes.length} vocal notes ·{' '}
                {midiToNoteName(lastPitchResult.minMidi)}–
                {midiToNoteName(lastPitchResult.maxMidi)}
              </span>
              <span className="text-[#22C55E]">
                {lastPitchResult.detectedBpm} BPM · {lastPitchResult.detectedTimeSignature}
              </span>
            </div>
            {lastWindowSummary && (
              <div className="text-[10px] text-[#38BDF8] font-sans">
                {lastWindowSummary}
              </div>
            )}
          </div>
          {lastPitchResult.isFlatDrone && (
            <div className="px-2.5 py-2 rounded-md bg-[#451A03]/70 border border-[#F59E0B]/60 text-[11px] text-[#FDE68A] flex items-start gap-2">
              <AlertCircle className="w-3.5 h-3.5 text-[#FBBF24] shrink-0 mt-0.5" />
              <span>
                Detected pitch looks nearly flat or bass-heavy. This preview may be mostly instrumental — try loading a cleaner vocal audio file.
              </span>
            </div>
          )}
        </div>
      )}

      {/* Action Buttons */}
      <div className="space-y-2 pt-1">
        <button
          type="button"
          disabled={busy || !hasLyricsSource}
          onClick={handleExtractLyricsOnly}
          className="w-full py-2 px-3 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <FileText className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>Extract Exact Lyrics</span>
        </button>

        <button
          type="button"
          disabled={busy || !hasAudioSource}
          onClick={() => void handleCopyPitchOnly()}
          className="w-full py-2 px-3 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <AudioWaveform className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>Copy Vocal Pitch</span>
        </button>

        <button
          type="button"
          disabled={busy || !hasAudioSource || !hasLyricsSource}
          onClick={() => void handleMatchBoth()}
          className="w-full py-2.5 px-3 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <Music className="w-3.5 h-3.5 shrink-0" />
          <span>Match Lyrics &amp; Pitch</span>
        </button>

        <p className="text-[10px] text-[#64748B] leading-snug">
          Outputs adapt cleanly to {SYNTH_PROFILES[engine].name} ({activeVoicebank.name}) phonemes and curves 100% locally offline.
        </p>
      </div>

      {/* Lyrics Preview */}
      {hasLyricsSource && (
        <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-[#64748B] font-mono">
            <span>EXTRACTED LYRICS PREVIEW</span>
            <span>{effectiveLyrics.split(/\r?\n/).length} lines</span>
          </div>
          <pre className="text-[11px] text-[#94A3B8] font-sans whitespace-pre-wrap max-h-32 overflow-y-auto leading-relaxed">
            {effectiveLyrics}
          </pre>
        </div>
      )}
    </div>
  );
}
