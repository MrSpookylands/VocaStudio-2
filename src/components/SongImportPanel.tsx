import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioWaveform,
  ChevronDown,
  ChevronUp,
  FileText,
  FolderOpen,
  Link2,
  Loader2,
  Music,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Upload,
} from 'lucide-react';
import type {
  LrcTimedLine,
  SongResolveResult,
  SynthEngine,
  TimeSignature,
  VoicebankProfile,
} from '../types/studio';
import type { StemSeparatorSettings, StemSeparatorStatus } from '../types/desktop';
import { SYNTH_PROFILES } from '../data/synthProfiles';
import { parseLrcText, stripLrcMarkup } from '../utils/lrcParser';
import { midiToNoteName } from '../utils/musicTheory';
import type { VocalIsolationEngine } from '../utils/vocalSeparator';
import {
  decodeAndTrackAudioBufferSource,
  decodeWavStemToPcm,
  type PitchTrackingResult,
} from '../utils/yinPitchTracker';
import { findBestLrcWindowForPreview } from '../utils/previewAligner';
import { applyConsensusToLrcLines } from '../../shared/lyricConsensus';
import {
  cancelDesktopStemSeparator,
  fetchResolvedSongAudioBuffer,
  getDesktopStemSeparatorStatus,
  isDesktopApp,
  openSongImportFileWithPlatform,
  pickDesktopStemSeparatorExecutable,
  resolveSongWithPlatform,
  runDesktopStemSeparator,
  saveDesktopStemSeparatorSettings,
} from '../utils/platform';
import { PitchPreviewModal } from './PitchPreviewModal';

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

interface PendingPreviewState {
  mode: 'pitch-only' | 'match-both';
  title: string;
  lyricsToUse?: string;
  lrcToUse?: LrcTimedLine[];
  chosenBpm?: number;
  chosenTimeSignature?: TimeSignature;
  chosenKey?: string;
  effectiveBpm: number;
  pitchResult: PitchTrackingResult;
  audioBuffer?: AudioBuffer | null;
  isolatedVocalBuffer?: AudioBuffer | null;
  removedBackingBuffer?: AudioBuffer | null;
  isolationEngine: VocalIsolationEngine;
  isolationStrength: number;
  matchedSummary?: string | null;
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
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeSepJobIdRef = useRef<string | null>(null);
  const lastRawAudioRef = useRef<{ arrayBuffer: ArrayBuffer; fileName: string } | null>(null);
  const desktopMode = isDesktopApp();

  const [queryInput, setQueryInput] = useState('');
  const [resolving, setResolving] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [trackStage, setTrackStage] = useState('Isolating lead vocal');
  const [trackProgress, setTrackProgress] = useState(0);
  const [trackElapsedSec, setTrackElapsedSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localSepFallbackAction, setLocalSepFallbackAction] = useState<
    'pitch-only' | 'match-both' | null
  >(null);

  const [resolved, setResolved] = useState<SongResolveResult | null>(null);
  const [lyricLineOverrides, setLyricLineOverrides] = useState<Record<number, string>>({});
  const [selectedFullSource, setSelectedFullSource] = useState<string | null>(null);
  const [showSourceCompare, setShowSourceCompare] = useState(false);

  const [localAudioFile, setLocalAudioFile] = useState<File | null>(null);
  const [localLrcOverride, setLocalLrcOverride] = useState<{
    title?: string;
    plainLyrics: string;
    lines: LrcTimedLine[];
  } | null>(null);

  const [isolationEngine, setIsolationEngine] = useState<VocalIsolationEngine>('max-dsp');
  const [isolationStrength, setIsolationStrength] = useState<number>(76);
  const [showLocalSepSetup, setShowLocalSepSetup] = useState(false);
  const [localSepStatus, setLocalSepStatus] = useState<StemSeparatorStatus | null>(null);
  const [probingLocalSep, setProbingLocalSep] = useState(false);

  const [autoDetectBpm, setAutoDetectBpm] = useState(true);
  const [snapToKey, setSnapToKey] = useState(false);
  const [foldToVoicebank, setFoldToVoicebank] = useState(false);
  const [alignWithLrc, setAlignWithLrc] = useState(true);
  const [lastPitchResult, setLastPitchResult] = useState<PitchTrackingResult | null>(
    null
  );
  const [lastWindowSummary, setLastWindowSummary] = useState<string | null>(null);
  const [pendingPreview, setPendingPreview] = useState<PendingPreviewState | null>(null);
  const [isRerunningIsolation, setIsRerunningIsolation] = useState(false);
  const [rerunProgress, setRerunProgress] = useState<{ stage: string; pct: number } | null>(
    null
  );

  // Live elapsed timer during long vocal isolation runs
  useEffect(() => {
    if (!tracking) {
      setTrackElapsedSec(0);
      return;
    }
    const startedAt = Date.now();
    const id = window.setInterval(() => {
      setTrackElapsedSec((Date.now() - startedAt) / 1000);
    }, 250);
    return () => window.clearInterval(id);
  }, [tracking]);

  // Probe optional local Desktop stem separator on mount
  useEffect(() => {
    if (!desktopMode) return;
    let active = true;
    void getDesktopStemSeparatorStatus()
      .then((status) => {
        if (active && status) setLocalSepStatus(status);
      })
      .catch(() => {
        // Ignore probe failures on unsupported environments
      });
    return () => {
      active = false;
    };
  }, [desktopMode]);

  const refreshLocalSepStatus = async () => {
    if (!desktopMode) return;
    setProbingLocalSep(true);
    try {
      const status = await getDesktopStemSeparatorStatus();
      if (status) setLocalSepStatus(status);
    } finally {
      setProbingLocalSep(false);
    }
  };

  const updateLocalSepSettings = async (patch: Partial<StemSeparatorSettings>) => {
    if (!desktopMode) return;
    setProbingLocalSep(true);
    try {
      const status = await saveDesktopStemSeparatorSettings(patch);
      if (status) setLocalSepStatus(status);
    } finally {
      setProbingLocalSep(false);
    }
  };

  const handlePickLocalSepExecutable = async () => {
    const res = await pickDesktopStemSeparatorExecutable();
    if (!res.canceled && res.filePath) {
      await updateLocalSepSettings({ tool: 'custom', customPath: res.filePath });
    }
  };

  const handleCancelTracking = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    if (activeSepJobIdRef.current) {
      const jobId = activeSepJobIdRef.current;
      activeSepJobIdRef.current = null;
      void cancelDesktopStemSeparator(jobId);
    }
  };

  const baseResolvedLyrics = useMemo(() => {
    if (selectedFullSource && resolved?.lyricConsensus) {
      const src = resolved.lyricConsensus.sources.find(
        (s) => s.source === selectedFullSource && s.fullLyrics
      );
      if (src?.fullLyrics) return src.fullLyrics;
    }
    const cleanSynced =
      resolved?.lrcLines && resolved.lrcLines.length > 0
        ? resolved.lrcLines.map((l) => l.text).join('\n')
        : resolved?.syncedLyrics
        ? resolved.syncedLyrics
            .split(/\r?\n/)
            .map((line) => stripLrcMarkup(line))
            .filter(Boolean)
            .join('\n')
        : '';
    return resolved?.plainLyrics || cleanSynced || '';
  }, [resolved, selectedFullSource]);

  const effectiveLyrics = useMemo(() => {
    if (localLrcOverride?.plainLyrics) return localLrcOverride.plainLyrics;
    if (!baseResolvedLyrics) return '';
    const overrideKeys = Object.keys(lyricLineOverrides);
    if (overrideKeys.length === 0) return baseResolvedLyrics;
    const lines = baseResolvedLyrics.split(/\r?\n/);
    for (const k of overrideKeys) {
      const idx = Number(k);
      if (Number.isInteger(idx) && idx >= 0 && idx < lines.length) {
        lines[idx] = lyricLineOverrides[idx];
      }
    }
    return lines.join('\n');
  }, [baseResolvedLyrics, localLrcOverride, lyricLineOverrides]);

  const effectiveLrcLines = useMemo(() => {
    if (localLrcOverride?.lines) return localLrcOverride.lines;
    const baseLines = resolved?.lrcLines || [];
    if (baseLines.length === 0) return [];
    if (selectedFullSource || Object.keys(lyricLineOverrides).length > 0) {
      return applyConsensusToLrcLines(baseLines, effectiveLyrics);
    }
    return baseLines;
  }, [localLrcOverride, resolved, selectedFullSource, lyricLineOverrides, effectiveLyrics]);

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
    setLyricLineOverrides({});
    setSelectedFullSource(null);
    setShowSourceCompare(false);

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

  const runPitchExtraction = async (overrides?: {
    engine?: VocalIsolationEngine;
    strength?: number;
    reuseRawAudio?: boolean;
    onProgressStage?: (stage: string, pct: number) => void;
    originAction?: 'pitch-only' | 'match-both';
  }): Promise<
    PitchTrackingResult & {
      audioBuffer?: AudioBuffer;
      isolatedVocalBuffer?: AudioBuffer | null;
      removedBackingBuffer?: AudioBuffer | null;
      usedEngine: VocalIsolationEngine;
      usedStrength: number;
    }
  > => {
    const chosenEngine = overrides?.engine ?? isolationEngine;
    const chosenStrength = overrides?.strength ?? isolationStrength;
    const controller = new AbortController();
    abortControllerRef.current = controller;

    let latestStage = 'Loading audio stream';
    const reportStage = (stage: string, pct: number) => {
      latestStage = stage;
      const clamped = Math.max(4, Math.min(100, Math.round(pct)));
      setTrackStage(stage);
      setTrackProgress(clamped);
      overrides?.onProgressStage?.(stage, clamped);
    };

    if (!overrides?.reuseRawAudio) {
      setTracking(true);
      setLocalSepFallbackAction(null);
      setErrorMsg(null);
    }
    reportStage('Loading audio stream', 5);

    try {
      let arrayBuf: ArrayBuffer;
      let sourceFileName: string;
      if (overrides?.reuseRawAudio && lastRawAudioRef.current) {
        arrayBuf = lastRawAudioRef.current.arrayBuffer;
        sourceFileName = lastRawAudioRef.current.fileName;
      } else if (localAudioFile) {
        arrayBuf = await localAudioFile.arrayBuffer();
        sourceFileName = localAudioFile.name;
        lastRawAudioRef.current = { arrayBuffer: arrayBuf, fileName: sourceFileName };
      } else if (resolved) {
        arrayBuf = await fetchResolvedSongAudioBuffer(resolved);
        sourceFileName = `${effectiveTitle || 'track'}.mp3`;
        lastRawAudioRef.current = { arrayBuffer: arrayBuf, fileName: sourceFileName };
      } else {
        throw new Error(
          'No downloadable audio stream found for this provider. Upload a local audio file below to copy its vocal pitch.'
        );
      }

      if (controller.signal.aborted) {
        const err = new Error('Vocal isolation canceled.');
        err.name = 'AbortError';
        throw err;
      }

      reportStage('Preparing vocal separator', 10);
      const lockedTargetBpm = autoDetectBpm
        ? localAudioFile
          ? undefined
          : resolved?.bpm
        : bpm;

      let preIsolatedStem:
        | {
            samples: Float32Array;
            sampleRate: number;
            meta: NonNullable<PitchTrackingResult['isolationMeta']>;
          }
        | undefined;
      let actualEngine: VocalIsolationEngine = chosenEngine;

      if (chosenEngine === 'local-stem') {
        if (!desktopMode) {
          throw new Error(
            'Local Stem Separator runs in the VocaStudio Windows Desktop app. Switch to Deep DSP Isolation or install the Desktop app.'
          );
        }
        const jobId = `sep-${Date.now()}`;
        activeSepJobIdRef.current = jobId;
        const sepStart = performance.now();
        reportStage('Running local stem separator', 12);
        const sepRes = await runDesktopStemSeparator({
          jobId,
          fileName: sourceFileName,
          audioBuffer: arrayBuf,
          onProgress: (ev) => {
            reportStage(ev.stage, 12 + Math.round(ev.pct * 0.52));
          },
        });
        activeSepJobIdRef.current = null;
        if (controller.signal.aborted) {
          const err = new Error('Vocal isolation canceled.');
          err.name = 'AbortError';
          throw err;
        }
        if (!sepRes.ok) {
          if (overrides?.originAction) {
            setLocalSepFallbackAction(overrides.originAction);
          }
          throw new Error(sepRes.error);
        }
        reportStage('Decoding isolated vocal stem', 66);
        const decodedStem = await decodeWavStemToPcm(sepRes.wavBuffer);
        preIsolatedStem = {
          samples: decodedStem.samples,
          sampleRate: decodedStem.sampleRate,
          meta: {
            engine: 'local-stem',
            engineLabel: `Local Stem (${sepRes.toolUsed})`,
            strength: 100,
            suppressionDb: 0,
            elapsedMs: Math.round(performance.now() - sepStart),
            isStereoSource: true,
            usedRepetSim: false,
          },
        };
        actualEngine = 'local-stem';
      }

      const result = await decodeAndTrackAudioBufferSource(arrayBuf, {
        targetBpm: lockedTargetBpm,
        autoDetectBpm: autoDetectBpm && !lockedTargetBpm,
        snapScaleKey: snapToKey ? musicalKey : null,
        lowSpecFast: ecoMode,
        isolationEngine: actualEngine,
        isolationStrength: chosenStrength,
        preIsolatedStem,
        abortSignal: controller.signal,
        onStage: (stage, pct) => {
          const offset = preIsolatedStem ? 68 : 10;
          const span = preIsolatedStem ? 32 : 90;
          reportStage(stage, offset + Math.round((pct / 100) * span));
        },
        onProgress: (pct) => {
          const offset = preIsolatedStem ? 68 : 10;
          const span = preIsolatedStem ? 32 : 90;
          const next = Math.max(10, Math.min(100, offset + Math.round((pct / 100) * span)));
          setTrackProgress(next);
          overrides?.onProgressStage?.(latestStage, next);
        },
      });

      if (result.notes.length === 0) {
        throw new Error(
          'No clear vocal melody was detected in this audio source. Try lowering separation strength or switching to Fast DSP.'
        );
      }

      return {
        ...result,
        usedEngine: actualEngine,
        usedStrength: chosenStrength,
      };
    } finally {
      abortControllerRef.current = null;
      activeSepJobIdRef.current = null;
      if (!overrides?.reuseRawAudio) {
        setTracking(false);
      }
    }
  };

  const buildWindowSummary = (
    pitchResult: PitchTrackingResult,
    usedLrc: LrcTimedLine[] | undefined,
    activeBpm: number,
    totalLyricLines: number
  ): string | null => {
    const longestHold =
      typeof pitchResult.longestNoteBeats === 'number'
        ? pitchResult.longestNoteBeats
        : pitchResult.notes.reduce((mx, n) => Math.max(mx, n.durationBeats), 0);
    const holdLabel = `max hold ${longestHold.toFixed(1)} beats`;
    if (usedLrc && usedLrc.length > 0) {
      const match = findBestLrcWindowForPreview(
        usedLrc,
        pitchResult.notes,
        pitchResult.analyzedSec,
        activeBpm
      );
      if (match.isExcerpt) {
        return `All ${usedLrc.length} lines kept from line 1 · exact preview audio anchored ${formatDuration(match.windowStartSec)}–${formatDuration(match.windowEndSec)} · ${holdLabel}`;
      }
      return `All ${usedLrc.length} lines kept from line 1 · full LRC timing · ${holdLabel}`;
    }
    return `All ${totalLyricLines} lines kept from line 1 · exact audio timing · ${holdLabel}`;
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

  const handleCopyPitchOnly = async (engineOverride?: VocalIsolationEngine) => {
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
      const result = await runPitchExtraction({
        engine: engineOverride,
        originAction: 'pitch-only',
      });
      const chosenBpm = autoDetectBpm
        ? localAudioFile
          ? result.detectedBpm
          : resolved?.bpm || result.detectedBpm
        : undefined;
      const effectiveBpm = chosenBpm || bpm;
      const chosenKey = localAudioFile ? undefined : resolved?.musicalKey;
      const totalLines = (lyricsToUse ?? lyrics).split(/\r?\n/).filter((l) => l.trim()).length;
      const summary = buildWindowSummary(result, lrcToUse, effectiveBpm, totalLines);

      setPendingPreview({
        mode: 'pitch-only',
        title: effectiveTitle,
        lyricsToUse,
        lrcToUse,
        chosenBpm,
        chosenTimeSignature: autoDetectBpm
          ? localAudioFile
            ? result.detectedTimeSignature
            : resolved?.timeSignature || result.detectedTimeSignature
          : undefined,
        chosenKey,
        effectiveBpm,
        pitchResult: result,
        audioBuffer: result.audioBuffer ?? null,
        isolatedVocalBuffer: result.isolatedVocalBuffer ?? null,
        removedBackingBuffer: result.removedBackingBuffer ?? null,
        isolationEngine: result.usedEngine,
        isolationStrength: result.usedStrength,
        matchedSummary: summary,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg(
        err instanceof Error ? err.message : 'Vocal pitch extraction failed.'
      );
    }
  };

  const handleMatchBoth = async (engineOverride?: VocalIsolationEngine) => {
    if (!hasAudioSource || !hasLyricsSource) return;
    try {
      const result = await runPitchExtraction({
        engine: engineOverride,
        originAction: 'match-both',
      });
      const chosenBpm = autoDetectBpm
        ? localAudioFile
          ? result.detectedBpm
          : resolved?.bpm || result.detectedBpm
        : undefined;
      const effectiveBpm = chosenBpm || bpm;
      const lrcToUse = alignWithLrc ? effectiveLrcLines : [];
      const totalLines = effectiveLyrics.split(/\r?\n/).filter((l) => l.trim()).length;
      const summary = buildWindowSummary(result, lrcToUse, effectiveBpm, totalLines);

      setPendingPreview({
        mode: 'match-both',
        title: effectiveTitle,
        lyricsToUse: effectiveLyrics,
        lrcToUse,
        chosenBpm,
        chosenTimeSignature: autoDetectBpm
          ? localAudioFile
            ? result.detectedTimeSignature
            : resolved?.timeSignature || result.detectedTimeSignature
          : undefined,
        chosenKey: localAudioFile ? undefined : resolved?.musicalKey,
        effectiveBpm,
        pitchResult: result,
        audioBuffer: result.audioBuffer ?? null,
        isolatedVocalBuffer: result.isolatedVocalBuffer ?? null,
        removedBackingBuffer: result.removedBackingBuffer ?? null,
        isolationEngine: result.usedEngine,
        isolationStrength: result.usedStrength,
        matchedSummary: summary,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Failed to match lyrics and vocal pitch.'
      );
    }
  };

  const handleRerunIsolationFromPreview = async (
    newStrength: number,
    newEngine: VocalIsolationEngine
  ) => {
    if (!pendingPreview || !lastRawAudioRef.current) return;
    setIsRerunningIsolation(true);
    setRerunProgress({ stage: 'Starting vocal isolation', pct: 5 });
    setIsolationStrength(newStrength);
    setIsolationEngine(newEngine);
    try {
      const result = await runPitchExtraction({
        engine: newEngine,
        strength: newStrength,
        reuseRawAudio: true,
        onProgressStage: (stage, pct) => setRerunProgress({ stage, pct }),
      });
      const totalLines = (pendingPreview.lyricsToUse ?? lyrics)
        .split(/\r?\n/)
        .filter((l) => l.trim()).length;
      const summary = buildWindowSummary(
        result,
        pendingPreview.lrcToUse,
        pendingPreview.effectiveBpm,
        totalLines
      );
      setPendingPreview((prev) =>
        prev
          ? {
              ...prev,
              pitchResult: result,
              audioBuffer: result.audioBuffer ?? prev.audioBuffer,
              isolatedVocalBuffer: result.isolatedVocalBuffer ?? null,
              removedBackingBuffer: result.removedBackingBuffer ?? null,
              isolationEngine: result.usedEngine,
              isolationStrength: result.usedStrength,
              matchedSummary: summary,
            }
          : null
      );
    } catch (err) {
      if (!(err instanceof Error && err.name === 'AbortError')) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Could not re-run vocal isolation.'
        );
      }
    } finally {
      setIsRerunningIsolation(false);
      setRerunProgress(null);
    }
  };

  const handleConfirmPreviewApply = (confirmedPitchResult: PitchTrackingResult) => {
    if (!pendingPreview) return;
    const p = pendingPreview;
    setPendingPreview(null);
    setLastPitchResult(confirmedPitchResult);
    setLastWindowSummary(p.matchedSummary ?? null);

    if (p.mode === 'match-both') {
      onApplyLyricsAndPitch({
        title: p.title,
        artist: resolved?.artist,
        lyrics: effectiveLyrics,
        lrcLines: p.lrcToUse ?? [],
        pitchResult: confirmedPitchResult,
        preserveRange: !foldToVoicebank,
        bpm: localAudioFile ? undefined : resolved?.bpm,
        timeSignature: localAudioFile ? undefined : resolved?.timeSignature,
        detectedBpm: p.chosenBpm,
        detectedTimeSignature: p.chosenTimeSignature,
        musicalKey: p.chosenKey,
        previewDurationSec: confirmedPitchResult.analyzedSec,
      });
    } else {
      onApplyExtractedPitch({
        title: p.title,
        lyrics: p.lyricsToUse,
        lrcLines: p.lrcToUse,
        pitchResult: confirmedPitchResult,
        preserveRange: !foldToVoicebank,
        detectedBpm: p.chosenBpm,
        detectedTimeSignature: p.chosenTimeSignature,
        musicalKey: p.chosenKey,
        previewDurationSec: confirmedPitchResult.analyzedSec,
      });
    }
  };

  const consensus = resolved?.lyricConsensus;
  const matchedSources = consensus
    ? consensus.sources.filter((s) => s.status === 'matched')
    : [];
  const previewLineCount = (
    pendingPreview?.lyricsToUse ?? (pendingPreview?.mode === 'match-both' ? effectiveLyrics : lyrics)
  )
    .split(/\r?\n/)
    .filter((l) => l.trim()).length;

  const busy = resolving || tracking;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="font-display text-sm font-semibold text-[#F1F5F9] truncate">
              Song Link &amp; Audio Import
            </h2>
            <span className="px-1.5 py-0.5 rounded bg-[#451A03]/80 border border-[#F59E0B]/60 text-[9px] font-mono font-semibold text-[#FDE68A] uppercase tracking-wider shrink-0">
              BETA
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#38BDF8] uppercase tracking-wider shrink-0">
            Local DSP
          </span>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Cross-checks multiple lyric sites for accurate words and extracts vocal pitch locally with pYIN + Viterbi tracking and pre-apply preview.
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
              <span>Checking Lyric Sites...</span>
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
        <span className="text-[#94A3B8] font-medium">Multi-site lyrics: </span>
        Genius, AZLyrics, LRCLIB, SongLyrics &amp; lyrics.ovh checked in parallel.
        <span className="text-[#94A3B8] font-medium"> Links: </span>
        Spotify, Apple Music, YouTube, SoundCloud, Bandcamp, Deezer, Tidal, Archive.org, or .lrc URLs.
      </div>

      {/* Error Alert */}
      {errorMsg && (
        <div
          role="alert"
          className="p-2.5 rounded-md bg-[#450A0A]/70 border border-[#DC2626]/70 text-[11px] text-[#FECACA] space-y-2"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          {localSepFallbackAction && (
            <button
              type="button"
              onClick={() => {
                const action = localSepFallbackAction;
                setLocalSepFallbackAction(null);
                setIsolationEngine('max-dsp');
                setErrorMsg(null);
                if (action === 'match-both') {
                  void handleMatchBoth('max-dsp');
                } else {
                  void handleCopyPitchOnly('max-dsp');
                }
              }}
              className="w-full py-1.5 px-2.5 rounded bg-[#161C28] border border-[#38BDF8]/60 hover:bg-[#1E293B] text-[11px] font-semibold text-[#38BDF8] cursor-pointer transition-colors"
            >
              Retry with Maximum Isolation
            </button>
          )}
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
            <span className="text-[10px] font-mono text-[#38BDF8] shrink-0">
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
                  consensus && consensus.sourcesMatched >= 2
                    ? 'text-[#22C55E]'
                    : resolved.lrcLines.length > 0
                    ? 'text-[#22C55E]'
                    : resolved.plainLyrics
                    ? 'text-[#38BDF8]'
                    : 'text-[#64748B]'
                }`}
              >
                {consensus && consensus.sourcesMatched >= 2
                  ? `${consensus.sourcesMatched} sites · ${consensus.agreementPct}%`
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

          {/* Multi-Source Verification & Disputed Line Switcher */}
          {consensus && (consensus.sourcesMatched >= 1 || consensus.disputedCount > 0) && (
            <div className="pt-1.5 border-t border-[#242D3D]/80 space-y-2">
              <button
                type="button"
                onClick={() => setShowSourceCompare((v) => !v)}
                className="w-full flex items-center justify-between text-[11px] text-[#38BDF8] hover:text-[#7DD3FC] cursor-pointer"
              >
                <span>
                  Compare lyric sources ({matchedSources.length}/{consensus.sourcesChecked} matched
                  {consensus.disputedCount > 0 ? ` · ${consensus.disputedCount} lines differ` : ''})
                </span>
                {showSourceCompare ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>

              {showSourceCompare && (
                <div className="space-y-2.5 text-[11px]">
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFullSource(null);
                        setLyricLineOverrides({});
                      }}
                      className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                        !selectedFullSource
                          ? 'bg-[#38BDF8] text-[#0B0E14] border-[#38BDF8] font-semibold'
                          : 'bg-[#0B0E14] text-[#94A3B8] border-[#242D3D]'
                      }`}
                    >
                      Consensus
                    </button>
                    {matchedSources.map((src) => (
                      <button
                        key={src.source}
                        type="button"
                        onClick={() => {
                          setSelectedFullSource(src.source);
                          setLyricLineOverrides({});
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer ${
                          selectedFullSource === src.source
                            ? 'bg-[#38BDF8] text-[#0B0E14] border-[#38BDF8] font-semibold'
                            : 'bg-[#0B0E14] text-[#CBD5E1] border-[#242D3D]'
                        }`}
                      >
                        {src.source} {typeof src.agreementPct === 'number' ? `${src.agreementPct}%` : ''}
                      </button>
                    ))}
                  </div>

                  {!selectedFullSource && consensus.disputedLines.length > 0 && (
                    <div className="max-h-40 overflow-y-auto space-y-2 pr-1">
                      {consensus.disputedLines.slice(0, 12).map((d) => {
                        const activeChoice = lyricLineOverrides[d.lineIndex] ?? d.chosenText;
                        return (
                          <div
                            key={d.lineIndex}
                            className="p-2 rounded bg-[#0B0E14] border border-[#242D3D] space-y-1"
                          >
                            <div className="text-[10px] font-mono text-[#64748B]">
                              Line {d.lineIndex + 1}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setLyricLineOverrides((prev) => {
                                  const next = { ...prev };
                                  delete next[d.lineIndex];
                                  return next;
                                })
                              }
                              className={`w-full text-left px-1.5 py-1 rounded text-[11px] cursor-pointer ${
                                activeChoice === d.chosenText
                                  ? 'bg-[#38BDF8]/15 text-[#F1F5F9]'
                                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                              }`}
                            >
                              <span className="font-mono text-[10px] text-[#38BDF8] mr-1.5">
                                [{d.chosenSource}]
                              </span>
                              {d.chosenText}
                            </button>
                            {d.alternatives.map((alt) => (
                              <button
                                key={`${d.lineIndex}-${alt.source}`}
                                type="button"
                                onClick={() =>
                                  setLyricLineOverrides((prev) => ({
                                    ...prev,
                                    [d.lineIndex]: alt.text,
                                  }))
                                }
                                className={`w-full text-left px-1.5 py-1 rounded text-[11px] cursor-pointer ${
                                  activeChoice === alt.text
                                    ? 'bg-[#38BDF8]/15 text-[#F1F5F9]'
                                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                                }`}
                              >
                                <span className="font-mono text-[10px] text-[#94A3B8] mr-1.5">
                                  [{alt.source}]
                                </span>
                                {alt.text}
                              </button>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {consensus.sources.some((s) => s.status !== 'matched') && (
                    <div className="text-[10px] text-[#64748B]">
                      Unavailable:{' '}
                      {consensus.sources
                        .filter((s) => s.status !== 'matched')
                        .map((s) => `${s.source} (${s.status})`)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              )}
            </div>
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
          <span className="truncate">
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

      {/* Vocal Isolation Controls */}
      <div className="p-3 rounded-md bg-[#161C28] border border-[#242D3D] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span className="text-xs font-semibold text-[#F1F5F9] truncate">
              Vocal Isolation
            </span>
            <span className="px-1 py-0.5 rounded bg-[#451A03]/80 border border-[#F59E0B]/50 text-[9px] font-mono font-semibold text-[#FDE68A] uppercase shrink-0">
              BETA
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#64748B] shrink-0">
            {isolationEngine === 'max-dsp'
              ? '15–35s'
              : isolationEngine === 'deep-dsp'
              ? '8–25s'
              : isolationEngine === 'fast-dsp'
              ? '1–3s'
              : 'CLI'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-1.5">
          <label className="block text-[10px] font-mono text-[#64748B] uppercase tracking-wider">
            Separation Engine
          </label>
          <select
            value={isolationEngine}
            disabled={busy}
            onChange={(e) => setIsolationEngine(e.target.value as VocalIsolationEngine)}
            className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E14] border border-[#242D3D] text-[11px] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8] disabled:opacity-50"
          >
            <option value="max-dsp">Maximum Isolation (Recommended · 4096 FFT + 2-Pass HPSS + REPET-SIM + Salience Comb)</option>
            <option value="deep-dsp">Balanced Deep DSP (STFT + HPSS + REPET-SIM + Dereverb)</option>
            <option value="fast-dsp">Fast DSP (Lightweight Mid/Side)</option>
            {desktopMode && (
              <option value="local-stem">Local Stem Separator (Optional CLI)</option>
            )}
          </select>
        </div>

        {isolationEngine !== 'local-stem' && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-[#CBD5E1]">Separation Strength</span>
              <span className="font-mono tabular-nums text-[#38BDF8]">
                {isolationStrength}% ·{' '}
                {isolationStrength < 40
                  ? 'Gentle'
                  : isolationStrength <= 76
                  ? 'Balanced'
                  : 'Aggressive'}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={2}
              disabled={busy}
              value={isolationStrength}
              onChange={(e) => setIsolationStrength(Number(e.target.value))}
              className="w-full accent-[#38BDF8] cursor-pointer disabled:opacity-40"
            />
          </div>
        )}

        {desktopMode ? (
          <div className="pt-1 border-t border-[#242D3D]/80 space-y-2">
            <button
              type="button"
              onClick={() => setShowLocalSepSetup((v) => !v)}
              className="w-full flex items-center justify-between text-[11px] text-[#38BDF8] hover:text-[#7DD3FC] cursor-pointer"
            >
              <span>
                Local Stem Separator (Optional)
                {localSepStatus?.available ? ' · Ready' : ''}
              </span>
              {showLocalSepSetup ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>

            {showLocalSepSetup && (
              <div className="p-2.5 rounded bg-[#0B0E14] border border-[#242D3D] space-y-2 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={
                      localSepStatus?.available ? 'text-[#22C55E]' : 'text-[#94A3B8]'
                    }
                  >
                    {localSepStatus?.message || 'Probing local CLI tools...'}
                  </span>
                  <button
                    type="button"
                    disabled={probingLocalSep}
                    onClick={() => void refreshLocalSepStatus()}
                    className="px-2 py-1 rounded bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-[10px] text-[#CBD5E1] flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${probingLocalSep ? 'animate-spin' : ''}`}
                    />
                    <span>Detect</span>
                  </button>
                </div>

                {localSepStatus && (
                  <>
                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="space-y-1">
                        <span className="text-[10px] font-mono text-[#64748B]">TOOL</span>
                        <select
                          value={localSepStatus.settings.tool}
                          disabled={probingLocalSep}
                          onChange={(e) =>
                            void updateLocalSepSettings({
                              tool: e.target.value as StemSeparatorSettings['tool'],
                            })
                          }
                          className="w-full px-2 py-1 rounded bg-[#161C28] border border-[#242D3D] text-[11px] text-[#F1F5F9]"
                        >
                          <option value="auto">Auto</option>
                          <option value="demucs">demucs</option>
                          <option value="audio-separator">audio-separator</option>
                          <option value="custom">Custom Path</option>
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] font-mono text-[#64748B]">DEVICE</span>
                        <select
                          value={localSepStatus.settings.device}
                          disabled={probingLocalSep}
                          onChange={(e) =>
                            void updateLocalSepSettings({
                              device: e.target.value as StemSeparatorSettings['device'],
                            })
                          }
                          className="w-full px-2 py-1 rounded bg-[#161C28] border border-[#242D3D] text-[11px] text-[#F1F5F9]"
                        >
                          <option value="auto">Auto</option>
                          <option value="cpu">CPU</option>
                          <option value="cuda">CUDA GPU</option>
                        </select>
                      </label>
                    </div>

                    <label className="block space-y-1">
                      <span className="text-[10px] font-mono text-[#64748B]">
                        DEMUCS PROFILE
                      </span>
                      <select
                        value={localSepStatus.settings.model}
                        disabled={probingLocalSep}
                        onChange={(e) =>
                          void updateLocalSepSettings({ model: e.target.value })
                        }
                        className="w-full px-2 py-1 rounded bg-[#161C28] border border-[#242D3D] text-[11px] text-[#F1F5F9]"
                      >
                        <option value="htdemucs">htdemucs (balanced)</option>
                        <option value="htdemucs_ft">htdemucs_ft (cleanest vocal)</option>
                        <option value="mdx_extra">mdx_extra (tight stereo)</option>
                      </select>
                    </label>

                    <button
                      type="button"
                      onClick={() => void handlePickLocalSepExecutable()}
                      className="w-full py-1.5 px-2.5 rounded bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] text-[#CBD5E1] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3 text-[#38BDF8]" />
                      <span className="truncate">
                        {localSepStatus.settings.customPath || 'Choose Custom CLI Executable'}
                      </span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <p className="text-[10px] text-[#64748B] leading-snug pt-1 border-t border-[#242D3D]/80">
            Windows Desktop also supports optional local Demucs / audio-separator CLI stems alongside Deep DSP Isolation.
          </p>
        )}
      </div>

      {/* Pitch Engine Options */}
      <div className="p-3 rounded-md bg-[#161C28] border border-[#242D3D] space-y-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold text-[#F1F5F9]">
              pYIN Pitch Extractor
            </span>
            <span className="px-1 py-0.5 rounded bg-[#451A03]/80 border border-[#F59E0B]/50 text-[9px] font-mono font-semibold text-[#FDE68A] uppercase">
              BETA
            </span>
          </div>
          <span className="text-[10px] font-mono text-[#64748B]">
            {ecoMode ? '15ms Eco' : '10ms Viterbi'}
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
            <span>Anchor timestamps with LRC (keeps all lyrics from line 1)</span>
          </label>
        )}
      </div>

      {/* Live Tracking Progress */}
      {tracking && (
        <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#38BDF8]/50 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[#38BDF8] font-medium truncate">
              {trackStage}...
            </span>
            <span className="font-mono tabular-nums text-[#F1F5F9] shrink-0">
              {trackElapsedSec.toFixed(1)}s · {trackProgress}%
            </span>
          </div>
          <div className="h-1.5 w-full rounded bg-[#1E293B] overflow-hidden">
            <div
              className="h-full bg-[#38BDF8] transition-all duration-150"
              style={{ width: `${trackProgress}%` }}
            />
          </div>
          <button
            type="button"
            onClick={handleCancelTracking}
            className="w-full py-1 px-2 rounded bg-[#161C28] border border-[#242D3D] hover:border-[#EF4444] text-[10px] font-medium text-[#CBD5E1] hover:text-[#FCA5A5] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
            <span>Cancel Isolation</span>
          </button>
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
            {lastPitchResult.isolationMeta && (
              <div className="text-[10px] text-[#94A3B8]">
                {lastPitchResult.isolationMeta.engineLabel} · Cut:{' '}
                {lastPitchResult.isolationMeta.suppressionDb.toFixed(1)} dB ·{' '}
                {(lastPitchResult.isolationMeta.elapsedMs / 1000).toFixed(1)}s
                {Math.abs(lastPitchResult.tuningOffsetCents ?? 0) >= 12
                  ? ` · Tuning ${(lastPitchResult.tuningOffsetCents ?? 0) > 0 ? '+' : ''}${Math.round(
                      lastPitchResult.tuningOffsetCents ?? 0
                    )}c`
                  : ''}
              </div>
            )}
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
                Detected pitch looks nearly flat or bass-heavy. Open preview again with Octave +12 or load a cleaner vocal audio file.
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
          <span>Extract Verified Lyrics</span>
        </button>

        <button
          type="button"
          disabled={busy || !hasAudioSource}
          onClick={() => void handleCopyPitchOnly()}
          className="w-full py-2 px-3 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <AudioWaveform className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>Copy Vocal Pitch</span>
          <span className="px-1 py-0.5 rounded bg-[#451A03]/80 border border-[#F59E0B]/60 text-[9px] font-mono text-[#FDE68A] uppercase">
            BETA
          </span>
        </button>

        <button
          type="button"
          disabled={busy || !hasAudioSource || !hasLyricsSource}
          onClick={() => void handleMatchBoth()}
          className="w-full py-2.5 px-3 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <Music className="w-3.5 h-3.5 shrink-0" />
          <span>Match Lyrics &amp; Pitch</span>
          <span className="px-1 py-0.5 rounded bg-[#0B0E14]/20 text-[9px] font-mono font-bold uppercase">
            BETA
          </span>
        </button>

        <p className="text-[10px] text-[#64748B] leading-snug">
          Outputs adapt cleanly to {SYNTH_PROFILES[engine].name} ({activeVoicebank.name}) phonemes and curves 100% locally offline.
        </p>
      </div>

      {/* Lyrics Preview */}
      {hasLyricsSource && (
        <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] space-y-1.5">
          <div className="flex items-center justify-between text-[10px] text-[#64748B] font-mono">
            <span>
              {selectedFullSource ? `${selectedFullSource.toUpperCase()} LYRICS` : 'VERIFIED LYRICS PREVIEW'}
            </span>
            <span>{effectiveLyrics.split(/\r?\n/).length} lines</span>
          </div>
          <pre className="text-[11px] text-[#94A3B8] font-sans whitespace-pre-wrap max-h-32 overflow-y-auto leading-relaxed">
            {effectiveLyrics}
          </pre>
        </div>
      )}

      {/* Pre-Apply Interactive Waveform & Pitch Preview Modal */}
      {pendingPreview && (
        <PitchPreviewModal
          isOpen={true}
          title={pendingPreview.title}
          bpm={pendingPreview.effectiveBpm}
          initialResult={pendingPreview.pitchResult}
          audioBuffer={pendingPreview.audioBuffer}
          isolatedVocalBuffer={pendingPreview.isolatedVocalBuffer}
          removedBackingBuffer={pendingPreview.removedBackingBuffer}
          isolationEngine={pendingPreview.isolationEngine}
          isolationStrength={pendingPreview.isolationStrength}
          isRerunningIsolation={isRerunningIsolation}
          rerunProgress={rerunProgress}
          onRerunIsolation={(strength, engine) =>
            void handleRerunIsolationFromPreview(strength, engine)
          }
          lyricLineCount={previewLineCount}
          matchedSummary={pendingPreview.matchedSummary}
          onCancel={() => {
            if (isRerunningIsolation) handleCancelTracking();
            setPendingPreview(null);
          }}
          onApply={handleConfirmPreviewApply}
        />
      )}
    </div>
  );
}
