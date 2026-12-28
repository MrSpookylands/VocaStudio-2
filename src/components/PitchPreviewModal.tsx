import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Loader2,
  Merge,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Scissors,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { midiToNoteName } from '../utils/musicTheory';
import type { VocalIsolationEngine } from '../utils/vocalSeparator';
import {
  DEFAULT_PITCH_TUNING,
  segmentAnalysisToNotes,
  type ExtractedPitchNote,
  type PitchSegmentationTuning,
  type PitchTrackingResult,
} from '../utils/yinPitchTracker';

type AuditionMode = 'original' | 'isolated' | 'guide' | 'both';

interface PitchPreviewModalProps {
  isOpen: boolean;
  title: string;
  bpm: number;
  initialResult: PitchTrackingResult;
  audioBuffer?: AudioBuffer | null;
  isolatedVocalBuffer?: AudioBuffer | null;
  isolationEngine?: VocalIsolationEngine;
  isolationStrength?: number;
  isRerunningIsolation?: boolean;
  rerunProgress?: { stage: string; pct: number } | null;
  onRerunIsolation?: (strength: number, engine: VocalIsolationEngine) => void;
  lyricLineCount: number;
  matchedSummary?: string | null;
  onCancel: () => void;
  onApply: (result: PitchTrackingResult) => void;
}

function formatSec(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function PitchPreviewModal({
  isOpen,
  title,
  bpm,
  initialResult,
  audioBuffer,
  isolatedVocalBuffer,
  isolationEngine,
  isolationStrength,
  isRerunningIsolation = false,
  rerunProgress = null,
  onRerunIsolation,
  lyricLineCount,
  matchedSummary,
  onCancel,
  onApply,
}: PitchPreviewModalProps) {
  const [tuning, setTuning] = useState<PitchSegmentationTuning>(() => ({
    ...DEFAULT_PITCH_TUNING,
    ...initialResult.tuning,
  }));
  const [manualNotes, setManualNotes] = useState<ExtractedPitchNote[] | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1.2);
  const [auditionMode, setAuditionMode] = useState<AuditionMode>(
    isolatedVocalBuffer || audioBuffer ? 'both' : 'guide'
  );
  const [draftStrength, setDraftStrength] = useState<number>(
    isolationStrength ?? initialResult.isolationMeta?.strength ?? 68
  );
  const [draftEngine, setDraftEngine] = useState<VocalIsolationEngine>(
    isolationEngine ?? initialResult.isolationMeta?.engine ?? 'deep-dsp'
  );
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const synthOscsRef = useRef<Array<OscillatorNode | GainNode>>([]);
  const rafRef = useRef<number | null>(null);
  const playStartCtxTimeRef = useRef(0);
  const playStartOffsetSecRef = useRef(0);

  // Re-segment live from cached Viterbi analysis whenever tuning sliders move (instant, <5ms)
  const segmentedResult = useMemo<PitchTrackingResult>(() => {
    if (!initialResult.analysis) return initialResult;
    return segmentAnalysisToNotes(initialResult.analysis, bpm, tuning);
  }, [initialResult, bpm, tuning]);

  const activeNotes = manualNotes ?? segmentedResult.notes;
  const durationSec = Math.max(
    1,
    segmentedResult.analyzedSec || audioBuffer?.duration || 10
  );

  // Summary metrics (zero-pill tabular readouts)
  const stats = useMemo(() => {
    if (activeNotes.length === 0) {
      return {
        minMidi: 60,
        maxMidi: 60,
        medianSec: 0,
        longestBeats: 0,
        isFlat: false,
      };
    }
    let minM = 127;
    let maxM = 0;
    let longestB = 0;
    const distinct = new Set<number>();
    const durs: number[] = [];
    for (const n of activeNotes) {
      if (n.midiPitch < minM) minM = n.midiPitch;
      if (n.midiPitch > maxM) maxM = n.midiPitch;
      if (n.durationBeats > longestB) longestB = n.durationBeats;
      distinct.add(n.midiPitch);
      durs.push(n.durationSec ?? n.durationBeats / Math.max(0.5, bpm / 60));
    }
    durs.sort((a, b) => a - b);
    const med = durs[Math.floor(durs.length / 2)] ?? 0;
    return {
      minMidi: minM,
      maxMidi: maxM,
      medianSec: med,
      longestBeats: longestB,
      isFlat: activeNotes.length >= 6 && (distinct.size <= 2 || maxM - minM <= 2),
    };
  }, [activeNotes, bpm]);

  const pitchRange = useMemo(() => {
    const lo = Math.max(36, stats.minMidi - 4);
    const hi = Math.min(92, Math.max(lo + 14, stats.maxMidi + 4));
    return { lo, hi };
  }, [stats.minMidi, stats.maxMidi]);

  const stopPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      activeSourceRef.current = null;
    }
    for (const node of synthOscsRef.current) {
      try {
        if ('stop' in node && typeof node.stop === 'function') {
          node.stop();
        }
        node.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    }
    synthOscsRef.current = [];
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    if (!isOpen) {
      stopPlayback();
    }
    return () => {
      stopPlayback();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {
          // Ignore close error
        });
        audioCtxRef.current = null;
      }
    };
  }, [isOpen, stopPlayback]);

  // Reset manual edits when new initialResult arrives
  useEffect(() => {
    setTuning({ ...DEFAULT_PITCH_TUNING, ...initialResult.tuning });
    setManualNotes(null);
    setSelectedIdx(null);
    setPlayheadSec(0);
    setAuditionMode(isolatedVocalBuffer || audioBuffer ? 'both' : 'guide');
    setDraftStrength(isolationStrength ?? initialResult.isolationMeta?.strength ?? 68);
    setDraftEngine(isolationEngine ?? initialResult.isolationMeta?.engine ?? 'deep-dsp');
  }, [initialResult, audioBuffer, isolatedVocalBuffer, isolationStrength, isolationEngine]);

  const startPlayback = useCallback(
    (fromSec: number) => {
      stopPlayback();
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }

      const startAt = ctx.currentTime + 0.03;
      playStartCtxTimeRef.current = startAt;
      playStartOffsetSecRef.current = Math.max(0, Math.min(durationSec - 0.05, fromSec));

      // Audio backing layer: Original mix, Isolated vocal stem, or Isolated-preferred for Both
      const backingBuffer =
        auditionMode === 'original'
          ? audioBuffer
          : auditionMode === 'isolated'
          ? isolatedVocalBuffer
          : auditionMode === 'both'
          ? isolatedVocalBuffer ?? audioBuffer
          : null;
      if (backingBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = backingBuffer;
        const gain = ctx.createGain();
        gain.gain.value = auditionMode === 'both' ? 0.62 : 0.9;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(startAt, playStartOffsetSecRef.current);
        activeSourceRef.current = src;
        synthOscsRef.current.push(gain);
      }

      // Extracted pitch guide layer
      if (auditionMode === 'guide' || auditionMode === 'both') {
        const master = ctx.createGain();
        master.gain.value = auditionMode === 'both' ? 0.24 : 0.34;
        master.connect(ctx.destination);
        synthOscsRef.current.push(master);

        const beatsPerSec = Math.max(0.5, bpm / 60);
        for (const n of activeNotes) {
          const nStart = n.startSec ?? n.startBeat / beatsPerSec;
          const nDur = n.durationSec ?? n.durationBeats / beatsPerSec;
          const nEnd = nStart + nDur;
          if (nEnd <= playStartOffsetSecRef.current) continue;
          const schedStart = Math.max(
            startAt,
            startAt + (nStart - playStartOffsetSecRef.current)
          );
          const schedEnd = startAt + (nEnd - playStartOffsetSecRef.current);
          if (schedEnd <= schedStart + 0.02) continue;

          const osc = ctx.createOscillator();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(midiToHz(n.midiPitch), schedStart);

          const env = ctx.createGain();
          env.gain.setValueAtTime(0.0001, schedStart);
          env.gain.linearRampToValueAtTime(0.75, schedStart + 0.014);
          env.gain.setValueAtTime(0.68, Math.max(schedStart + 0.02, schedEnd - 0.03));
          env.gain.exponentialRampToValueAtTime(0.0001, schedEnd);

          osc.connect(env);
          env.connect(master);
          osc.start(schedStart);
          osc.stop(schedEnd + 0.02);
          synthOscsRef.current.push(osc, env);
        }
      }

      setIsPlaying(true);
      const tick = () => {
        if (!audioCtxRef.current) return;
        const elapsed = audioCtxRef.current.currentTime - playStartCtxTimeRef.current;
        const pos = playStartOffsetSecRef.current + Math.max(0, elapsed);
        if (pos >= durationSec) {
          if (loopEnabled) {
            startPlayback(0);
          } else {
            setPlayheadSec(0);
            stopPlayback();
          }
          return;
        }
        setPlayheadSec(pos);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [activeNotes, audioBuffer, isolatedVocalBuffer, auditionMode, bpm, durationSec, loopEnabled, stopPlayback]
  );

  // Restart smoothly if user switches A/B mode while playing
  useEffect(() => {
    if (isPlaying) {
      startPlayback(playheadSec);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditionMode]);

  // High-DPI Canvas rendering: waveform peaks + pitch grid + F0 trace + note blocks + playhead
  const pxPerSec = Math.round(72 * zoom);
  const canvasWidth = Math.max(680, Math.round(durationSec * pxPerSec));
  const canvasHeight = 256;

  useEffect(() => {
    if (!isOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = canvasWidth * dpr;
    canvas.height = canvasHeight * dpr;
    canvas.style.width = `${canvasWidth}px`;
    canvas.style.height = `${canvasHeight}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    // Base studio canvas
    ctx.fillStyle = '#0B0E14';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    const padTop = 20;
    const padBottom = 22;
    const plotH = canvasHeight - padTop - padBottom;
    const midiToY = (m: number) =>
      padTop + ((pitchRange.hi - m) / Math.max(1, pitchRange.hi - pitchRange.lo)) * plotH;

    // Semitone / octave horizontal grid
    for (let m = Math.floor(pitchRange.lo); m <= Math.ceil(pitchRange.hi); m++) {
      const y = midiToY(m);
      const isC = m % 12 === 0;
      ctx.strokeStyle = isC ? '#242D3D' : '#141923';
      ctx.lineWidth = isC ? 1 : 0.75;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvasWidth, y);
      ctx.stroke();
    }

    // Time ruler ticks (every 1s)
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textBaseline = 'top';
    for (let t = 0; t <= Math.ceil(durationSec); t++) {
      const x = t * pxPerSec;
      ctx.strokeStyle = t % 5 === 0 ? '#242D3D' : '#151B26';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, canvasHeight - padBottom);
      ctx.stroke();
      if (t % 2 === 0 || zoom >= 2) {
        ctx.fillStyle = '#64748B';
        ctx.fillText(`${t}s`, x + 4, canvasHeight - padBottom + 5);
      }
    }

    // Subtle waveform peaks behind pitch data
    const peaks = initialResult.analysis?.waveformPeaks;
    if (peaks && peaks.length > 0) {
      const midY = padTop + plotH * 0.5;
      const maxAmp = plotH * 0.44;
      ctx.fillStyle = 'rgba(71, 85, 105, 0.34)';
      const bucketW = canvasWidth / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const amp = peaks[i] * maxAmp;
        ctx.fillRect(i * bucketW, midY - amp, Math.max(1, bucketW - 0.3), amp * 2);
      }
    }

    // Proposed sustained note blocks
    const beatsPerSec = Math.max(0.5, bpm / 60);
    const noteH = Math.max(10, plotH / Math.max(12, pitchRange.hi - pitchRange.lo) - 1.5);
    activeNotes.forEach((n, idx) => {
      const sSec = n.startSec ?? n.startBeat / beatsPerSec;
      const dSec = n.durationSec ?? n.durationBeats / beatsPerSec;
      const x = sSec * pxPerSec;
      const w = Math.max(6, dSec * pxPerSec - 1);
      const y = midiToY(n.midiPitch) - noteH * 0.5;
      const isSelected = idx === selectedIdx;

      ctx.fillStyle = isSelected
        ? 'rgba(56, 189, 248, 0.42)'
        : 'rgba(56, 189, 248, 0.22)';
      ctx.strokeStyle = isSelected ? '#F1F5F9' : '#38BDF8';
      ctx.lineWidth = isSelected ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(x, y, w, noteH, 3);
      ctx.fill();
      ctx.stroke();

      if (w >= 26) {
        ctx.fillStyle = '#F1F5F9';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textBaseline = 'middle';
        ctx.fillText(midiToNoteName(n.midiPitch), x + 4, y + noteH * 0.5);
      }
    });

    // Continuous Viterbi F0 pitch trace curve
    const trace = initialResult.analysis?.midiTrace;
    const hopSec = initialResult.analysis?.hopSec ?? 0.01;
    if (trace && trace.length > 0) {
      ctx.strokeStyle = '#7DD3FC';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      let drawing = false;
      for (let i = 0; i < trace.length; i++) {
        const rawM = trace[i];
        if (rawM <= 0) {
          drawing = false;
          continue;
        }
        const shiftedM = rawM + tuning.octaveShift;
        if (shiftedM < pitchRange.lo - 1 || shiftedM > pitchRange.hi + 1) {
          drawing = false;
          continue;
        }
        const x = i * hopSec * pxPerSec;
        const y = midiToY(shiftedM);
        if (!drawing) {
          ctx.moveTo(x, y);
          drawing = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }

    // Playhead line
    const phX = Math.max(0, Math.min(canvasWidth, playheadSec * pxPerSec));
    ctx.strokeStyle = '#F59E0B';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(phX, 0);
    ctx.lineTo(phX, canvasHeight);
    ctx.stroke();
  }, [
    isOpen,
    canvasWidth,
    durationSec,
    pxPerSec,
    pitchRange,
    activeNotes,
    selectedIdx,
    initialResult.analysis,
    tuning.octaveShift,
    playheadSec,
    bpm,
    zoom,
  ]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;
    const clickSec = Math.max(0, Math.min(durationSec, clickX / pxPerSec));
    setPlayheadSec(clickSec);

    const padTop = 20;
    const padBottom = 22;
    const plotH = canvasHeight - padTop - padBottom;
    const beatsPerSec = Math.max(0.5, bpm / 60);

    let hitIdx: number | null = null;
    for (let i = 0; i < activeNotes.length; i++) {
      const n = activeNotes[i];
      const sSec = n.startSec ?? n.startBeat / beatsPerSec;
      const dSec = n.durationSec ?? n.durationBeats / beatsPerSec;
      const yMid =
        padTop + ((pitchRange.hi - n.midiPitch) / Math.max(1, pitchRange.hi - pitchRange.lo)) * plotH;
      if (clickSec >= sSec && clickSec <= sSec + dSec && Math.abs(clickY - yMid) <= 14) {
        hitIdx = i;
        break;
      }
    }
    setSelectedIdx(hitIdx);
    if (isPlaying) {
      startPlayback(clickSec);
    }
  };

  const updateTuning = (patch: Partial<PitchSegmentationTuning>) => {
    setManualNotes(null);
    setSelectedIdx(null);
    setTuning((prev) => ({ ...prev, ...patch }));
  };

  const ensureMutableNotes = (): ExtractedPitchNote[] =>
    (manualNotes ?? segmentedResult.notes).map((n) => ({ ...n }));

  const handleMergeNext = () => {
    if (selectedIdx === null || selectedIdx >= activeNotes.length - 1) return;
    const list = ensureMutableNotes();
    const curr = list[selectedIdx];
    const next = list[selectedIdx + 1];
    const beatsPerSec = Math.max(0.5, bpm / 60);
    const s0 = curr.startSec ?? curr.startBeat / beatsPerSec;
    const e1 = (next.startSec ?? next.startBeat / beatsPerSec) + (next.durationSec ?? next.durationBeats / beatsPerSec);
    const newDurSec = Math.max(0.06, e1 - s0);
    list.splice(selectedIdx, 2, {
      ...curr,
      durationSec: Number(newDurSec.toFixed(4)),
      durationBeats: Number((newDurSec * beatsPerSec).toFixed(3)),
    });
    setManualNotes(list);
  };

  const handleSplitSelected = () => {
    if (selectedIdx === null) return;
    const list = ensureMutableNotes();
    const curr = list[selectedIdx];
    const beatsPerSec = Math.max(0.5, bpm / 60);
    const s0 = curr.startSec ?? curr.startBeat / beatsPerSec;
    const d0 = curr.durationSec ?? curr.durationBeats / beatsPerSec;
    if (d0 < 0.14) return;
    const splitAt =
      playheadSec > s0 + 0.06 && playheadSec < s0 + d0 - 0.06
        ? playheadSec
        : s0 + d0 * 0.5;
    const leftDur = splitAt - s0;
    const rightDur = s0 + d0 - splitAt;
    list.splice(
      selectedIdx,
      1,
      {
        ...curr,
        durationSec: Number(leftDur.toFixed(4)),
        durationBeats: Number((leftDur * beatsPerSec).toFixed(3)),
      },
      {
        ...curr,
        startSec: Number(splitAt.toFixed(4)),
        startBeat: Number((splitAt * beatsPerSec).toFixed(3)),
        durationSec: Number(rightDur.toFixed(4)),
        durationBeats: Number((rightDur * beatsPerSec).toFixed(3)),
      }
    );
    setManualNotes(list);
  };

  const handleNudgeOctave = (delta: number) => {
    if (selectedIdx === null) return;
    const list = ensureMutableNotes();
    list[selectedIdx] = {
      ...list[selectedIdx],
      midiPitch: Math.max(36, Math.min(92, list[selectedIdx].midiPitch + delta)),
    };
    setManualNotes(list);
  };

  const handleDeleteSelected = () => {
    if (selectedIdx === null) return;
    const list = ensureMutableNotes();
    list.splice(selectedIdx, 1);
    setManualNotes(list);
    setSelectedIdx(null);
  };

  const handleApply = () => {
    stopPlayback();
    onApply({
      ...segmentedResult,
      notes: activeNotes,
      minMidi: stats.minMidi,
      maxMidi: stats.maxMidi,
      longestNoteBeats: Number(stats.longestBeats.toFixed(3)),
      isFlatDrone: stats.isFlat,
      tuning,
    });
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Vocal Pitch Preview"
    >
      <div className="w-full max-w-5xl rounded-lg bg-[#161C28] border border-[#242D3D] shadow-2xl flex flex-col max-h-[92vh] overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[#242D3D] flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display text-base font-semibold text-[#F1F5F9] truncate">
                Vocal Pitch Preview — {title}
              </h2>
              <span className="px-1.5 py-0.5 rounded bg-[#451A03]/80 border border-[#F59E0B]/60 text-[10px] font-mono font-semibold text-[#FDE68A] uppercase tracking-wider shrink-0">
                BETA
              </span>
            </div>
            <p className="text-[11px] font-mono tabular-nums text-[#94A3B8] mt-0.5 truncate">
              {formatSec(durationSec)} · {midiToNoteName(stats.minMidi)}–{midiToNoteName(stats.maxMidi)} · {activeNotes.length} notes · median {Math.round(stats.medianSec * 1000)} ms · max {stats.longestBeats.toFixed(1)} beats
              {lyricLineCount > 0 ? ` · ${lyricLineCount} lyric lines kept (from line 1)` : ''}
            </p>
            {initialResult.isolationMeta && (
              <p className="text-[10px] font-mono tabular-nums text-[#38BDF8] mt-0.5 truncate">
                {initialResult.isolationMeta.engineLabel} · Cut: {initialResult.isolationMeta.suppressionDb.toFixed(1)} dB · {initialResult.isolationMeta.isStereoSource ? 'Stereo' : 'Mono'} · {(initialResult.isolationMeta.elapsedMs / 1000).toFixed(1)}s
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              stopPlayback();
              onCancel();
            }}
            aria-label="Close preview"
            className="p-1.5 rounded-md text-[#94A3B8] hover:text-[#F1F5F9] hover:bg-[#242D3D] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Warning strip if pitch looks flat or bass-heavy */}
        {stats.isFlat && (
          <div className="px-5 py-2 bg-[#451A03]/70 border-b border-[#F59E0B]/50 text-[11px] text-[#FDE68A] flex items-center gap-2 shrink-0">
            <AlertCircle className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
            <span>
              Extracted pitch has very little movement. Audition Original vs Pitch Guide, try Octave +12, or adjust Note Stability before applying.
            </span>
          </div>
        )}

        {/* Waveform & Pitch Canvas */}
        <div className="p-4 bg-[#0B0E14] border-b border-[#242D3D] space-y-2.5 shrink-0">
          <div
            ref={scrollContainerRef}
            className="w-full overflow-x-auto rounded-md border border-[#242D3D] bg-[#0B0E14]"
          >
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className="block cursor-crosshair"
            />
          </div>

          {/* A/B Audition & Zoom bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  isPlaying ? stopPlayback() : startPlayback(playheadSec)
                }
                className="px-3 py-1.5 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{isPlaying ? 'Pause' : 'Play'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPlayheadSec(0);
                  if (isPlaying) startPlayback(0);
                }}
                aria-label="Jump to start"
                className="p-1.5 rounded-md bg-[#161C28] border border-[#242D3D] text-[#CBD5E1] hover:border-[#38BDF8] cursor-pointer shrink-0 transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs font-mono tabular-nums text-[#CBD5E1] px-1">
                {formatSec(playheadSec)} / {formatSec(durationSec)}
              </span>

              <div className="flex items-center rounded-md border border-[#242D3D] bg-[#161C28] p-0.5 ml-1">
                {(['original', 'isolated', 'guide', 'both'] as AuditionMode[]).map((mode) => {
                  const disabled =
                    (mode === 'original' && !audioBuffer) ||
                    (mode === 'isolated' && !isolatedVocalBuffer) ||
                    (mode === 'both' && !audioBuffer && !isolatedVocalBuffer);
                  const label =
                    mode === 'original'
                      ? 'Original'
                      : mode === 'isolated'
                      ? 'Isolated Vocal'
                      : mode === 'guide'
                      ? 'Pitch Guide'
                      : 'Vocal + Guide';
                  return (
                    <button
                      key={mode}
                      type="button"
                      disabled={disabled}
                      onClick={() => setAuditionMode(mode)}
                      className={`px-2 py-1 text-[11px] font-medium rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors disabled:opacity-35 ${
                        auditionMode === mode
                          ? 'bg-[#38BDF8] text-[#0B0E14]'
                          : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <label className="flex items-center gap-1.5 text-[11px] text-[#94A3B8] cursor-pointer select-none ml-1 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={loopEnabled}
                  onChange={(e) => setLoopEnabled(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Loop</span>
              </label>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.6, Number((z - 0.4).toFixed(1))))}
                className="p-1.5 rounded bg-[#161C28] border border-[#242D3D] text-[#CBD5E1] hover:border-[#38BDF8] cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono tabular-nums text-[#94A3B8] w-10 text-center">
                {zoom.toFixed(1)}x
              </span>
              <button
                type="button"
                aria-label="Zoom in"
                onClick={() => setZoom((z) => Math.min(4.0, Number((z + 0.4).toFixed(1))))}
                className="p-1.5 rounded bg-[#161C28] border border-[#242D3D] text-[#CBD5E1] hover:border-[#38BDF8] cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Live Tuning Controls & Selected Note Tools */}
        <div className="px-5 py-4 grid grid-cols-1 md:grid-cols-2 gap-5 overflow-y-auto">
          <div className="space-y-3">
            <div className="text-xs font-semibold text-[#F1F5F9]">
              Live Note Shaping (instant)
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#CBD5E1]">Dropout Bridge</span>
                <span className="font-mono tabular-nums text-[#38BDF8]">
                  {tuning.dropoutBridgeMs} ms
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={320}
                step={10}
                value={tuning.dropoutBridgeMs}
                onChange={(e) =>
                  updateTuning({ dropoutBridgeMs: Number(e.target.value) })
                }
                className="w-full accent-[#38BDF8] cursor-pointer"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#CBD5E1]">Note Stability</span>
                <span className="font-mono tabular-nums text-[#38BDF8]">
                  {tuning.stability}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                step={2}
                value={tuning.stability}
                onChange={(e) =>
                  updateTuning({ stability: Number(e.target.value) })
                }
                className="w-full accent-[#38BDF8] cursor-pointer"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#CBD5E1]">Min Note Length</span>
                <span className="font-mono tabular-nums text-[#38BDF8]">
                  {tuning.minNoteMs} ms
                </span>
              </div>
              <input
                type="range"
                min={40}
                max={250}
                step={5}
                value={tuning.minNoteMs}
                onChange={(e) =>
                  updateTuning({ minNoteMs: Number(e.target.value) })
                }
                className="w-full accent-[#38BDF8] cursor-pointer"
              />
            </div>

            {onRerunIsolation && (
              <div className="pt-2.5 mt-1 border-t border-[#242D3D] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[#F1F5F9]">
                    Vocal Isolation Strength
                  </span>
                  <span className="font-mono tabular-nums text-[11px] text-[#38BDF8]">
                    {draftStrength}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={2}
                  disabled={isRerunningIsolation}
                  value={draftStrength}
                  onChange={(e) => setDraftStrength(Number(e.target.value))}
                  className="w-full accent-[#38BDF8] cursor-pointer disabled:opacity-40"
                />
                <div className="flex items-center gap-2">
                  <select
                    value={draftEngine}
                    disabled={isRerunningIsolation}
                    onChange={(e) =>
                      setDraftEngine(e.target.value as VocalIsolationEngine)
                    }
                    className="flex-1 px-2 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8] disabled:opacity-40"
                  >
                    <option value="deep-dsp">Deep DSP Isolation</option>
                    <option value="fast-dsp">Fast DSP</option>
                    {initialResult.isolationMeta?.engine === 'local-stem' && (
                      <option value="local-stem">Local Stem Separator</option>
                    )}
                  </select>
                  <button
                    type="button"
                    disabled={isRerunningIsolation}
                    onClick={() => {
                      stopPlayback();
                      onRerunIsolation(draftStrength, draftEngine);
                    }}
                    className="px-3 py-1.5 rounded bg-[#1E293B] border border-[#334155] hover:border-[#38BDF8] text-[11px] font-semibold text-[#F1F5F9] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    {isRerunningIsolation ? (
                      <Loader2 className="w-3 h-3 animate-spin text-[#38BDF8]" />
                    ) : (
                      <RefreshCw className="w-3 h-3 text-[#38BDF8]" />
                    )}
                    <span>
                      {isRerunningIsolation ? 'Isolating...' : 'Re-run Isolation'}
                    </span>
                  </button>
                </div>
                {isRerunningIsolation && rerunProgress && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#94A3B8]">
                      <span className="truncate">{rerunProgress.stage}...</span>
                      <span>{rerunProgress.pct}%</span>
                    </div>
                    <div className="h-1 w-full rounded bg-[#1E293B] overflow-hidden">
                      <div
                        className="h-full bg-[#38BDF8] transition-all duration-150"
                        style={{ width: `${rerunProgress.pct}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#F1F5F9]">
                Octave &amp; Block Edits
              </span>
              {selectedIdx !== null && activeNotes[selectedIdx] && (
                <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
                  Note #{selectedIdx + 1} · {midiToNoteName(activeNotes[selectedIdx].midiPitch)}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[#94A3B8]">Whole track:</span>
              {([-12, 0, 12] as Array<-12 | 0 | 12>).map((oct) => (
                <button
                  key={oct}
                  type="button"
                  onClick={() => updateTuning({ octaveShift: oct })}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono cursor-pointer border transition-colors ${
                    tuning.octaveShift === oct
                      ? 'bg-[#38BDF8] text-[#0B0E14] border-[#38BDF8] font-semibold'
                      : 'bg-[#0B0E14] text-[#CBD5E1] border-[#242D3D] hover:border-[#38BDF8]'
                  }`}
                >
                  {oct > 0 ? `+${oct}` : oct}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                disabled={selectedIdx === null || selectedIdx >= activeNotes.length - 1}
                onClick={handleMergeNext}
                className="px-2.5 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] text-[#CBD5E1] flex items-center gap-1.5 disabled:opacity-35 cursor-pointer whitespace-nowrap"
              >
                <Merge className="w-3 h-3 text-[#38BDF8]" />
                <span>Merge Next</span>
              </button>
              <button
                type="button"
                disabled={selectedIdx === null}
                onClick={handleSplitSelected}
                className="px-2.5 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] text-[#CBD5E1] flex items-center gap-1.5 disabled:opacity-35 cursor-pointer whitespace-nowrap"
              >
                <Scissors className="w-3 h-3 text-[#38BDF8]" />
                <span>Split</span>
              </button>
              <button
                type="button"
                disabled={selectedIdx === null}
                onClick={() => handleNudgeOctave(-12)}
                className="px-2 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] font-mono text-[#CBD5E1] disabled:opacity-35 cursor-pointer"
              >
                -12
              </button>
              <button
                type="button"
                disabled={selectedIdx === null}
                onClick={() => handleNudgeOctave(12)}
                className="px-2 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] font-mono text-[#CBD5E1] disabled:opacity-35 cursor-pointer"
              >
                +12
              </button>
              <button
                type="button"
                disabled={selectedIdx === null}
                onClick={handleDeleteSelected}
                aria-label="Remove selected note"
                className="p-1.5 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#EF4444] text-[#94A3B8] hover:text-[#F87171] disabled:opacity-35 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>

            {matchedSummary && (
              <p className="text-[11px] text-[#94A3B8] leading-snug pt-1">
                {matchedSummary}
              </p>
            )}
            <p className="text-[10px] text-[#64748B] leading-snug">
              Click any blue block to select it for merging, splitting, or octave fixes. All lyrics start cleanly at line 1 with zero skipped opening words.
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3 border-t border-[#242D3D] bg-[#0B0E14] flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              stopPlayback();
              onCancel();
            }}
            className="px-4 py-2 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#475569] text-xs font-medium text-[#CBD5E1] cursor-pointer whitespace-nowrap transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={activeNotes.length === 0 || isRerunningIsolation}
            onClick={handleApply}
            className="px-4 py-2 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40 cursor-pointer whitespace-nowrap transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
            <span>Apply to Piano Roll</span>
          </button>
        </div>
      </div>
    </div>
  );
}
