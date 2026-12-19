import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type {
  AutomationLane,
  SynthEngine,
  TimeSignature,
  VocalNote,
  VoicebankProfile,
} from '../types/studio';
import {
  evaluateNoteCentsAtRatio,
  getTimeSignatureParts,
  isBlackKey,
  midiToNoteName,
} from '../utils/musicTheory';

export interface PianoRollHandle {
  setPlayheadBeat: (beat: number) => void;
  scrollToMidi: (midi: number) => void;
}

interface PianoRollCanvasProps {
  notes: VocalNote[];
  lanes: AutomationLane[];
  activeLaneKey: string;
  selectedNoteId: string | null;
  initialBeat: number;
  snapStep: number;
  pxPerBeat: number;
  timeSignature: TimeSignature;
  engine: SynthEngine;
  activeVoicebank?: VoicebankProfile;
  ecoMode: boolean;
  onSelectNote: (id: string) => void;
  onBeginGesture: () => void;
  onEndGesture: () => void;
  onUpdateNote: (id: string, patch: Partial<VocalNote>, recordHistory?: boolean) => void;
  onSelectLane: (paramKey: string) => void;
  onUpdateLanePoints: (
    paramKey: string,
    points: Array<{ beat: number; value: number }>,
    recordHistory?: boolean
  ) => void;
  onScrubBeat: (beat: number) => void;
  onAuditionKey: (midiPitch: number) => void;
}

export const MIN_ROLL_MIDI = 40; // E2
export const MAX_ROLL_MIDI = 88; // E6
const NUM_ROWS = MAX_ROLL_MIDI - MIN_ROLL_MIDI + 1; // 49 rows
const ROW_HEIGHT = 22;
const GUTTER_WIDTH = 72;
const RULER_HEIGHT = 32;
const AUTOMATION_HEIGHT = 132;
const GRID_HEIGHT = NUM_ROWS * ROW_HEIGHT;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

export const PianoRollCanvas = forwardRef<PianoRollHandle, PianoRollCanvasProps>(
  function PianoRollCanvas(
    {
      notes,
      lanes,
      activeLaneKey,
      selectedNoteId,
      initialBeat,
      snapStep,
      pxPerBeat,
      timeSignature,
      engine,
      activeVoicebank,
      ecoMode,
      onSelectNote,
      onBeginGesture,
      onEndGesture,
      onUpdateNote,
      onSelectLane,
      onUpdateLanePoints,
      onScrubBeat,
      onAuditionKey,
    },
    ref
  ) {
    const { beatsPerBar } = getTimeSignatureParts(timeSignature);
    const maxNoteBeat = notes.reduce(
      (acc, n) => Math.max(acc, n.startBeat + n.durationBeats),
      12
    );
    const totalBeats = Math.max(
      16,
      Math.ceil((maxNoteBeat + 4) / beatsPerBar) * beatsPerBar
    );
    const gridWidth = totalBeats * pxPerBeat;

    const activeLane =
      lanes.find((l) => l.paramKey === activeLaneKey) || lanes[0];

    const scrollRef = useRef<HTMLDivElement | null>(null);
    const rulerCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const keysCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const playheadCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const autoCanvasRef = useRef<HTMLCanvasElement | null>(null);

    const playheadBeatRef = useRef<number>(initialBeat);
    const hoveredKeyRef = useRef<number | null>(null);
    const [gridCursor, setGridCursor] = useState<'default' | 'grab' | 'grabbing' | 'ew-resize'>('default');

    const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({
      w: 800,
      h: 460,
    });

    // Sync initialBeat when stopped or scrubbed externally
    useEffect(() => {
      playheadBeatRef.current = initialBeat;
      drawPlayheadLayersRef.current();
    }, [initialBeat]);

    // Default vertical scroll to C4 middle register on initial mount
    const didInitScrollRef = useRef(false);
    useEffect(() => {
      if (didInitScrollRef.current || !scrollRef.current) return;
      didInitScrollRef.current = true;
      const targetMidi =
        notes.find((n) => !n.isBreath)?.midiPitch ??
        (activeVoicebank
          ? Math.round((activeVoicebank.minMidi + activeVoicebank.maxMidi) / 2)
          : 66);
      const rowIdx = MAX_ROLL_MIDI - targetMidi;
      const yCenter = rowIdx * ROW_HEIGHT - scrollRef.current.clientHeight * 0.42;
      scrollRef.current.scrollTop = Math.max(0, yCenter);
    }, [notes, activeVoicebank]);

    const getViewportMetrics = useCallback(() => {
      const el = scrollRef.current;
      const viewW = Math.max(300, viewportSize.w);
      const viewH = Math.max(180, viewportSize.h);
      const scrollLeft = el?.scrollLeft ?? 0;
      const scrollTop = el?.scrollTop ?? 0;
      const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const dpr = Math.min(rawDpr, ecoMode ? 1 : 1.5);
      return { viewW, viewH, scrollLeft, scrollTop, dpr };
    }, [ecoMode, viewportSize]);

    const drawPlayheadLayers = useCallback(() => {
      const { viewW, viewH, scrollLeft, dpr } = getViewportMetrics();
      const beat = playheadBeatRef.current;
      const screenX = beat * pxPerBeat - scrollLeft;

      // 1. Ruler Canvas
      const rCanvas = rulerCanvasRef.current;
      if (rCanvas) {
        const wPx = Math.floor(viewW * dpr);
        const hPx = Math.floor(RULER_HEIGHT * dpr);
        if (rCanvas.width !== wPx || rCanvas.height !== hPx) {
          rCanvas.width = wPx;
          rCanvas.height = hPx;
        }
        const ctx = rCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, viewW, RULER_HEIGHT);
          ctx.fillStyle = '#111620';
          ctx.fillRect(0, 0, viewW, RULER_HEIGHT);

          const startBeat = Math.max(0, Math.floor(scrollLeft / pxPerBeat));
          const endBeat = Math.min(totalBeats, Math.ceil((scrollLeft + viewW) / pxPerBeat));
          ctx.font = '500 11px "JetBrains Mono", monospace';
          ctx.textBaseline = 'top';

          for (let b = startBeat; b <= endBeat; b++) {
            const x = b * pxPerBeat - scrollLeft;
            const isBar = b % beatsPerBar === 0;
            ctx.strokeStyle = isBar ? '#334155' : '#1E2534';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x + 0.5, isBar ? 0 : RULER_HEIGHT * 0.55);
            ctx.lineTo(x + 0.5, RULER_HEIGHT);
            ctx.stroke();

            if (isBar) {
              const barNum = Math.floor(b / beatsPerBar) + 1;
              if (pxPerBeat >= 38 || barNum === 1 || barNum % 2 === 1) {
                ctx.fillStyle = '#94A3B8';
                ctx.fillText(String(barNum), x + 5, 6);
              }
            }
          }

          if (screenX >= -2 && screenX <= viewW + 2) {
            ctx.fillStyle = '#38BDF8';
            ctx.fillRect(screenX - 1, 0, 2, RULER_HEIGHT);
            ctx.beginPath();
            ctx.moveTo(screenX - 5, 0);
            ctx.lineTo(screenX + 5, 0);
            ctx.lineTo(screenX, 7);
            ctx.closePath();
            ctx.fill();
          }
        }
      }

      // 2. Transparent Playhead Overlay Canvas over Note Grid
      const pCanvas = playheadCanvasRef.current;
      if (pCanvas) {
        const wPx = Math.floor(viewW * dpr);
        const hPx = Math.floor(viewH * dpr);
        if (pCanvas.width !== wPx || pCanvas.height !== hPx) {
          pCanvas.width = wPx;
          pCanvas.height = hPx;
        }
        const ctx = pCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, viewW, viewH);
          if (screenX >= -2 && screenX <= viewW + 2) {
            ctx.fillStyle = '#38BDF8';
            ctx.fillRect(screenX - 1, 0, 2, viewH);
          }
        }
      }
    }, [beatsPerBar, getViewportMetrics, pxPerBeat, totalBeats]);

    const drawPlayheadLayersRef = useRef(drawPlayheadLayers);
    drawPlayheadLayersRef.current = drawPlayheadLayers;

    const drawMainCanvases = useCallback(() => {
      const { viewW, viewH, scrollLeft, scrollTop, dpr } = getViewportMetrics();

      // 1. Piano Keys Gutter Canvas
      const kCanvas = keysCanvasRef.current;
      if (kCanvas) {
        const kwPx = Math.floor(GUTTER_WIDTH * dpr);
        const khPx = Math.floor(viewH * dpr);
        if (kCanvas.width !== kwPx || kCanvas.height !== khPx) {
          kCanvas.width = kwPx;
          kCanvas.height = khPx;
        }
        const ctx = kCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, GUTTER_WIDTH, viewH);

          const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT));
          const endRow = Math.min(NUM_ROWS - 1, Math.ceil((scrollTop + viewH) / ROW_HEIGHT));
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textBaseline = 'middle';

          for (let r = startRow; r <= endRow; r++) {
            const midi = MAX_ROLL_MIDI - r;
            const y = r * ROW_HEIGHT - scrollTop;
            const black = isBlackKey(midi);
            const isC = midi % 12 === 0;
            const hovered = hoveredKeyRef.current === midi;
            const inRange = activeVoicebank
              ? midi >= activeVoicebank.minMidi && midi <= activeVoicebank.maxMidi
              : true;

            ctx.fillStyle = black
              ? hovered
                ? '#1E293B'
                : '#090D16'
              : hovered
              ? '#FFFFFF'
              : '#F1F5F9';
            ctx.fillRect(0, y, GUTTER_WIDTH, ROW_HEIGHT);

            if (inRange) {
              ctx.fillStyle = '#38BDF8';
              ctx.fillRect(0, y, 2.5, ROW_HEIGHT);
            }

            if (black) {
              ctx.fillStyle = '#1E293B';
              ctx.fillRect(GUTTER_WIDTH - 4, y, 4, ROW_HEIGHT);
            }

            ctx.fillStyle = isC ? '#64748B' : black ? '#020617' : '#CBD5E1';
            ctx.fillRect(0, y + ROW_HEIGHT - 1, GUTTER_WIDTH, 1);

            ctx.fillStyle = black ? '#F1F5F9' : '#0F172A';
            ctx.textAlign = 'left';
            ctx.fillText(midiToNoteName(midi), 7, y + ROW_HEIGHT / 2);

            ctx.fillStyle = black
              ? inRange
                ? '#94A3B8'
                : '#475569'
              : inRange
              ? '#64748B'
              : '#94A3B8';
            ctx.textAlign = 'right';
            ctx.fillText(String(midi), GUTTER_WIDTH - 8, y + ROW_HEIGHT / 2);
          }
          ctx.textAlign = 'left';
        }
      }

      // 2. Main Piano Roll Grid, Notes & Micro-Pitch Curves Canvas
      const gCanvas = gridCanvasRef.current;
      if (gCanvas) {
        const wPx = Math.floor(viewW * dpr);
        const hPx = Math.floor(viewH * dpr);
        if (gCanvas.width !== wPx || gCanvas.height !== hPx) {
          gCanvas.width = wPx;
          gCanvas.height = hPx;
        }
        const ctx = gCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, viewW, viewH);

          // Pitch rows
          const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT));
          const endRow = Math.min(NUM_ROWS - 1, Math.ceil((scrollTop + viewH) / ROW_HEIGHT));
          for (let r = startRow; r <= endRow; r++) {
            const midi = MAX_ROLL_MIDI - r;
            const y = r * ROW_HEIGHT - scrollTop;
            const black = isBlackKey(midi);
            const inRange = activeVoicebank
              ? midi >= activeVoicebank.minMidi && midi <= activeVoicebank.maxMidi
              : true;

            ctx.fillStyle = black
              ? '#0D1119'
              : inRange
              ? '#111724'
              : '#0E131D';
            ctx.fillRect(0, y, viewW, ROW_HEIGHT);

            ctx.fillStyle = midi % 12 === 0 ? '#1E293B' : '#161D2B';
            ctx.fillRect(0, y + ROW_HEIGHT - 1, viewW, 1);
          }

          // Vertical beat lines (viewport-culled)
          const startBeat = Math.max(0, Math.floor(scrollLeft / pxPerBeat));
          const endBeat = Math.min(totalBeats, Math.ceil((scrollLeft + viewW) / pxPerBeat));
          ctx.lineWidth = 1;
          for (let b = startBeat; b <= endBeat; b++) {
            const x = b * pxPerBeat - scrollLeft;
            ctx.strokeStyle = b % beatsPerBar === 0 ? '#242D3D' : '#161D2B';
            ctx.beginPath();
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, viewH);
            ctx.stroke();
          }

          // Visible notes & pitch curve pass
          const visStartBeat = scrollLeft / pxPerBeat - 0.5;
          const visEndBeat = (scrollLeft + viewW) / pxPerBeat + 0.5;
          const sortedNotes = [...notes].sort((a, b) => a.startBeat - b.startBeat);

          // Draw Note Rectangles
          ctx.textBaseline = 'middle';
          for (const note of sortedNotes) {
            if (
              note.startBeat + note.durationBeats < visStartBeat ||
              note.startBeat > visEndBeat
            ) {
              continue;
            }
            const rowIdx = MAX_ROLL_MIDI - note.midiPitch;
            if (rowIdx < 0 || rowIdx >= NUM_ROWS) continue;

            const x = note.startBeat * pxPerBeat - scrollLeft;
            const y = rowIdx * ROW_HEIGHT + 2 - scrollTop;
            if (y + ROW_HEIGHT < 0 || y > viewH) continue;

            const w = Math.max(20, note.durationBeats * pxPerBeat);
            const h = ROW_HEIGHT - 4;
            const selected = note.id === selectedNoteId;

            drawRoundedRect(ctx, x, y, w, h, 4);
            if (note.isBreath) {
              ctx.fillStyle = selected ? 'rgba(245, 158, 11, 0.35)' : 'rgba(245, 158, 11, 0.18)';
              ctx.fill();
              ctx.strokeStyle = selected ? '#F59E0B' : 'rgba(245, 158, 11, 0.55)';
            } else {
              ctx.fillStyle = selected ? 'rgba(29, 78, 216, 0.72)' : 'rgba(30, 41, 59, 0.92)';
              ctx.fill();
              ctx.strokeStyle = selected ? '#38BDF8' : '#334155';
            }
            ctx.lineWidth = selected ? 1.5 : 1;
            ctx.stroke();

            // Pre-attack consonant anticipation tick
            if (!note.isBreath && note.onsetOffsetMs < -10) {
              ctx.fillStyle = 'rgba(56, 189, 248, 0.75)';
              ctx.fillRect(x - 3, y + 3, 2, h - 6);
            }

            // Clipped Lyric + [Phoneme] + EVEC labels
            ctx.save();
            ctx.beginPath();
            ctx.rect(x + 4, y, Math.max(0, w - 8), h);
            ctx.clip();

            ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
            ctx.fillStyle = note.isBreath
              ? selected
                ? '#FDE68A'
                : '#FCD34D'
              : selected
              ? '#FFFFFF'
              : '#E2E8F0';
            ctx.fillText(note.lyric, x + 5, y + h / 2);

            if (w > 64 && !note.isBreath) {
              const lyricW = ctx.measureText(note.lyric).width;
              ctx.font = '400 10px "JetBrains Mono", monospace';
              ctx.fillStyle = '#94A3B8';
              ctx.fillText(`[${note.phoneme}]`, x + 9 + lyricW, y + h / 2);
            }

            if (
              engine === 'piapro-studio' &&
              note.evecTag &&
              note.evecTag !== 'Normal' &&
              w > 96
            ) {
              ctx.font = '500 9px "JetBrains Mono", monospace';
              ctx.fillStyle = '#38BDF8';
              ctx.textAlign = 'right';
              ctx.fillText(note.evecTag, x + w - 6, y + h / 2);
              ctx.textAlign = 'left';
            }
            ctx.restore();
          }

          // Pitch Contour Overlay Lines (sampled densely for normal, lightly in Eco mode)
          const curveSamples = ecoMode ? 8 : 16;
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
          ctx.lineWidth = 1.65;
          ctx.lineJoin = 'round';
          ctx.lineCap = 'round';
          ctx.beginPath();

          for (let i = 0; i < sortedNotes.length; i++) {
            const n = sortedNotes[i];
            if (n.isBreath) continue;
            if (
              n.startBeat + n.durationBeats < visStartBeat ||
              n.startBeat > visEndBeat
            ) {
              continue;
            }

            for (let s = 0; s <= curveSamples; s++) {
              const ratio = s / curveSamples;
              const beat = n.startBeat + n.durationBeats * ratio;
              const cents = evaluateNoteCentsAtRatio(n, ratio);
              const midiFloat = n.midiPitch + cents / 100;
              const cx = beat * pxPerBeat - scrollLeft;
              const cy = (MAX_ROLL_MIDI - midiFloat + 0.5) * ROW_HEIGHT - scrollTop;
              if (s === 0) ctx.moveTo(cx, cy);
              else ctx.lineTo(cx, cy);
            }

            const next = sortedNotes[i + 1];
            if (next && !next.isBreath) {
              const gap = next.startBeat - (n.startBeat + n.durationBeats);
              if (gap >= -0.02 && gap <= 0.2) {
                const endCents = evaluateNoteCentsAtRatio(n, 1);
                const startNextCents = evaluateNoteCentsAtRatio(next, 0);
                const x1 = (n.startBeat + n.durationBeats) * pxPerBeat - scrollLeft;
                const y1 =
                  (MAX_ROLL_MIDI - (n.midiPitch + endCents / 100) + 0.5) * ROW_HEIGHT -
                  scrollTop;
                const x2 = next.startBeat * pxPerBeat - scrollLeft;
                const y2 =
                  (MAX_ROLL_MIDI - (next.midiPitch + startNextCents / 100) + 0.5) * ROW_HEIGHT -
                  scrollTop;
                ctx.moveTo(x1, y1);
                ctx.lineTo(x2, y2);
              }
            }
          }
          ctx.stroke();
        }
      }

      // 3. Automation Lane Canvas (Viewport-Culled)
      const aCanvas = autoCanvasRef.current;
      if (aCanvas && activeLane) {
        const wPx = Math.floor(viewW * dpr);
        const hPx = Math.floor(AUTOMATION_HEIGHT * dpr);
        if (aCanvas.width !== wPx || aCanvas.height !== hPx) {
          aCanvas.width = wPx;
          aCanvas.height = hPx;
        }
        const ctx = aCanvas.getContext('2d');
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, viewW, AUTOMATION_HEIGHT);
          ctx.fillStyle = '#0B0E14';
          ctx.fillRect(0, 0, viewW, AUTOMATION_HEIGHT);

          const startBeat = Math.max(0, Math.floor(scrollLeft / pxPerBeat));
          const endBeat = Math.min(totalBeats, Math.ceil((scrollLeft + viewW) / pxPerBeat));
          ctx.lineWidth = 1;
          for (let b = startBeat; b <= endBeat; b++) {
            const x = b * pxPerBeat - scrollLeft;
            ctx.strokeStyle = b % beatsPerBar === 0 ? '#1E2534' : '#141925';
            ctx.beginPath();
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, AUTOMATION_HEIGHT);
            ctx.stroke();
          }

          // Default baseline dashed line
          const span = Math.max(1, activeLane.max - activeLane.min);
          const defY =
            (1 - (activeLane.defaultValue - activeLane.min) / span) *
              (AUTOMATION_HEIGHT - 16) +
            8;
          ctx.save();
          ctx.setLineDash([4, 4]);
          ctx.strokeStyle = '#242D3D';
          ctx.beginPath();
          ctx.moveTo(0, defY);
          ctx.lineTo(viewW, defY);
          ctx.stroke();
          ctx.restore();

          // Polyline & control nodes
          const pts = [...activeLane.points].sort((a, b) => a.beat - b.beat);
          if (pts.length > 0) {
            ctx.strokeStyle = '#38BDF8';
            ctx.lineWidth = 2;
            ctx.beginPath();
            pts.forEach((pt, idx) => {
              const x = pt.beat * pxPerBeat - scrollLeft;
              const norm = (pt.value - activeLane.min) / span;
              const y = (1 - norm) * (AUTOMATION_HEIGHT - 16) + 8;
              if (idx === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            });
            ctx.stroke();

            for (const pt of pts) {
              const x = pt.beat * pxPerBeat - scrollLeft;
              if (x < -12 || x > viewW + 12) continue;
              const norm = (pt.value - activeLane.min) / span;
              const y = (1 - norm) * (AUTOMATION_HEIGHT - 16) + 8;
              ctx.fillStyle = '#0B0E14';
              ctx.strokeStyle = '#38BDF8';
              ctx.lineWidth = 1.75;
              ctx.beginPath();
              ctx.arc(x, y, 3.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            }
          }

          // Automation lane playhead bar
          const screenX = playheadBeatRef.current * pxPerBeat - scrollLeft;
          if (screenX >= -2 && screenX <= viewW + 2) {
            ctx.fillStyle = 'rgba(56, 189, 248, 0.7)';
            ctx.fillRect(screenX - 0.75, 0, 1.5, AUTOMATION_HEIGHT);
          }
        }
      }

      drawPlayheadLayers();
    }, [
      activeLane,
      activeVoicebank,
      beatsPerBar,
      drawPlayheadLayers,
      ecoMode,
      engine,
      getViewportMetrics,
      notes,
      pxPerBeat,
      selectedNoteId,
      totalBeats,
    ]);

    const drawMainRef = useRef(drawMainCanvases);
    drawMainRef.current = drawMainCanvases;

    useEffect(() => {
      drawMainCanvases();
    }, [drawMainCanvases]);

    // ResizeObserver keeps canvas viewport dimensions exact on panel resize / window resize
    useEffect(() => {
      const el = scrollRef.current;
      if (!el) return;

      const updateSize = () => {
        const w = Math.max(300, el.clientWidth - GUTTER_WIDTH);
        const h = Math.max(180, el.clientHeight - RULER_HEIGHT);
        setViewportSize((prev) =>
          prev.w === w && prev.h === h ? prev : { w, h }
        );
      };

      updateSize();
      if (typeof ResizeObserver === 'undefined') return;
      const obs = new ResizeObserver(updateSize);
      obs.observe(el);
      return () => obs.disconnect();
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        setPlayheadBeat(beat: number) {
          playheadBeatRef.current = beat;
          drawPlayheadLayersRef.current();
        },
        scrollToMidi(midi: number) {
          if (!scrollRef.current) return;
          const rowIdx = MAX_ROLL_MIDI - Math.max(MIN_ROLL_MIDI, Math.min(MAX_ROLL_MIDI, midi));
          const yCenter = rowIdx * ROW_HEIGHT - scrollRef.current.clientHeight * 0.35;
          scrollRef.current.scrollTop = Math.max(0, yCenter);
          drawMainRef.current();
        },
      }),
      []
    );

    // Drag state refs (rAF-coalesced updates prevent lag on low-spec devices)
    const dragRef = useRef<{
      type: 'move' | 'resize';
      noteId: string;
      startX: number;
      startY: number;
      origBeat: number;
      origDur: number;
      origPitch: number;
    } | null>(null);
    const pendingDragRafRef = useRef<number | null>(null);
    const isDrawingAutoRef = useRef(false);

    const hitTestNote = (
      localX: number,
      localY: number
    ): { note: VocalNote; edge: 'move' | 'resize' } | null => {
      const { scrollLeft, scrollTop } = getViewportMetrics();
      const beatX = localX + scrollLeft;
      const gridY = localY + scrollTop;

      for (let i = notes.length - 1; i >= 0; i--) {
        const note = notes[i];
        const rowIdx = MAX_ROLL_MIDI - note.midiPitch;
        if (rowIdx < 0 || rowIdx >= NUM_ROWS) continue;
        const x = note.startBeat * pxPerBeat;
        const w = Math.max(20, note.durationBeats * pxPerBeat);
        const y = rowIdx * ROW_HEIGHT + 2;
        const h = ROW_HEIGHT - 4;
        if (beatX >= x && beatX <= x + w && gridY >= y && gridY <= y + h) {
          const edge: 'move' | 'resize' = beatX >= x + w - 8 ? 'resize' : 'move';
          return { note, edge };
        }
      }
      return null;
    };

    const handleGridPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const hit = hitTestNote(e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;

      e.currentTarget.setPointerCapture(e.pointerId);
      onSelectNote(hit.note.id);
      onBeginGesture();
      setGridCursor(hit.edge === 'resize' ? 'ew-resize' : 'grabbing');
      dragRef.current = {
        type: hit.edge,
        noteId: hit.note.id,
        startX: e.clientX,
        startY: e.clientY,
        origBeat: hit.note.startBeat,
        origDur: hit.note.durationBeats,
        origPitch: hit.note.midiPitch,
      };
    };

    const handleGridPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const d = dragRef.current;
      if (!d) {
        const rect = e.currentTarget.getBoundingClientRect();
        const hit = hitTestNote(e.clientX - rect.left, e.clientY - rect.top);
        const nextCur = hit
          ? hit.edge === 'resize'
            ? 'ew-resize'
            : 'grab'
          : 'default';
        if (nextCur !== gridCursor) setGridCursor(nextCur);
        return;
      }

      const clientX = e.clientX;
      const clientY = e.clientY;
      if (pendingDragRafRef.current !== null) {
        cancelAnimationFrame(pendingDragRafRef.current);
      }
      pendingDragRafRef.current = requestAnimationFrame(() => {
        pendingDragRafRef.current = null;
        const dx = clientX - d.startX;
        const dy = clientY - d.startY;
        const deltaBeatsRaw = dx / pxPerBeat;
        const snappedDeltaBeats = Math.round(deltaBeatsRaw / snapStep) * snapStep;

        if (d.type === 'move') {
          const deltaSemitones = Math.round(-dy / ROW_HEIGHT);
          const nextBeat = Math.max(
            0,
            Number((d.origBeat + snappedDeltaBeats).toFixed(3))
          );
          const nextPitch = Math.max(
            MIN_ROLL_MIDI,
            Math.min(MAX_ROLL_MIDI, d.origPitch + deltaSemitones)
          );
          onUpdateNote(
            d.noteId,
            { startBeat: nextBeat, midiPitch: nextPitch },
            false
          );
        } else {
          const nextDur = Math.max(
            0.15,
            Number((d.origDur + snappedDeltaBeats).toFixed(3))
          );
          onUpdateNote(d.noteId, { durationBeats: nextDur }, false);
        }
      });
    };

    const handleGridPointerUp = () => {
      if (pendingDragRafRef.current !== null) {
        cancelAnimationFrame(pendingDragRafRef.current);
        pendingDragRafRef.current = null;
      }
      if (dragRef.current) {
        dragRef.current = null;
        setGridCursor('default');
        onEndGesture();
      }
    };

    const handleKeysPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const { scrollTop } = getViewportMetrics();
      const y = e.clientY - rect.top + scrollTop;
      const rowIdx = Math.floor(y / ROW_HEIGHT);
      const midi = MAX_ROLL_MIDI - rowIdx;
      if (midi >= MIN_ROLL_MIDI && midi <= MAX_ROLL_MIDI) {
        onAuditionKey(midi);
      }
    };

    const handleKeysPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const { scrollTop } = getViewportMetrics();
      const rowIdx = Math.floor((e.clientY - rect.top + scrollTop) / ROW_HEIGHT);
      const midi = MAX_ROLL_MIDI - rowIdx;
      const nextHover = midi >= MIN_ROLL_MIDI && midi <= MAX_ROLL_MIDI ? midi : null;
      if (hoveredKeyRef.current !== nextHover) {
        hoveredKeyRef.current = nextHover;
        drawMainRef.current();
      }
    };

    const handleRulerPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const { scrollLeft } = getViewportMetrics();
      const worldX = Math.max(0, e.clientX - rect.left + scrollLeft);
      const beat = Math.max(0, Math.min(totalBeats, worldX / pxPerBeat));
      playheadBeatRef.current = beat;
      drawPlayheadLayersRef.current();
      onScrubBeat(beat);
    };

    const applyAutomationPointer = (clientX: number, clientY: number) => {
      if (!autoCanvasRef.current || !activeLane) return;
      const rect = autoCanvasRef.current.getBoundingClientRect();
      const { scrollLeft } = getViewportMetrics();
      const relX = Math.max(0, clientX - rect.left + scrollLeft);
      const pad = 8;
      const drawableH = Math.max(1, rect.height - pad * 2);
      const relY = Math.max(pad, Math.min(rect.height - pad, clientY - rect.top));

      const beat = Number((relX / pxPerBeat).toFixed(2));
      const ratioY = 1 - (relY - pad) / drawableH;
      const val = Number(
        (activeLane.min + ratioY * (activeLane.max - activeLane.min)).toFixed(1)
      );

      const threshold = 0.28;
      const filtered = activeLane.points.filter(
        (pt) => Math.abs(pt.beat - beat) > threshold
      );
      const nextPoints = [...filtered, { beat, value: val }].sort(
        (a, b) => a.beat - b.beat
      );
      onUpdateLanePoints(activeLane.paramKey, nextPoints, false);
    };

    const { viewW, viewH } = getViewportMetrics();

    return (
      <section className="flex-1 min-w-0 flex flex-col bg-[#0B0E14] overflow-hidden relative">
        <div
          ref={scrollRef}
          onScroll={() => drawMainRef.current()}
          className="flex-1 overflow-auto relative select-none"
        >
          {/* Virtual canvas spacer keeps native scrollbars scaled accurately for any song length */}
          <div
            className="relative"
            style={{
              width: GUTTER_WIDTH + gridWidth,
              height: RULER_HEIGHT + GRID_HEIGHT,
            }}
          >
            {/* Sticky Viewport Container (Zero GPU Texture Overflow on Low-Spec Devices) */}
            <div
              className="sticky top-0 left-0 flex flex-col"
              style={{
                width: GUTTER_WIDTH + viewW,
                height: RULER_HEIGHT + viewH,
              }}
            >
              {/* Ruler Row */}
              <div className="flex shrink-0 border-b border-[#242D3D]" style={{ height: RULER_HEIGHT }}>
                <div
                  className="shrink-0 bg-[#111620] border-r border-[#242D3D] flex items-center justify-center text-[11px] font-mono text-[#64748B]"
                  style={{ width: GUTTER_WIDTH }}
                >
                  Pitch
                </div>
                <canvas
                  ref={rulerCanvasRef}
                  onPointerDown={handleRulerPointerDown}
                  className="cursor-pointer block"
                  style={{ width: viewW, height: RULER_HEIGHT }}
                />
              </div>

              {/* Piano Keys + Note Grid Viewport */}
              <div className="flex relative flex-1 overflow-hidden">
                <canvas
                  ref={keysCanvasRef}
                  onPointerDown={handleKeysPointerDown}
                  onPointerMove={handleKeysPointerMove}
                  onPointerLeave={() => {
                    hoveredKeyRef.current = null;
                    drawMainRef.current();
                  }}
                  aria-label="Piano keyboard pitch keys (E2 to E6)"
                  className="shrink-0 border-r border-[#334155] cursor-pointer block"
                  style={{ width: GUTTER_WIDTH, height: viewH }}
                />

                <div className="relative flex-1" style={{ width: viewW, height: viewH }}>
                  <canvas
                    ref={gridCanvasRef}
                    onPointerDown={handleGridPointerDown}
                    onPointerMove={handleGridPointerMove}
                    onPointerUp={handleGridPointerUp}
                    onPointerCancel={handleGridPointerUp}
                    className="block"
                    style={{
                      width: viewW,
                      height: viewH,
                      cursor: gridCursor,
                    }}
                  />
                  <canvas
                    ref={playheadCanvasRef}
                    className="absolute inset-0 pointer-events-none block"
                    style={{ width: viewW, height: viewH }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Engine-Specific Automation Lane Panel (Pinned outside scroll box for crisp sticky rendering) */}
        <div className="shrink-0 border-t border-[#242D3D] bg-[#111620]">
          <div className="flex items-center justify-between gap-4 px-3 py-2 border-b border-[#242D3D] bg-[#161C28]">
            <div className="flex items-center gap-1 overflow-x-auto">
              {lanes.map((lane) => {
                const active = activeLane?.paramKey === lane.paramKey;
                return (
                  <button
                    key={lane.paramKey}
                    type="button"
                    onClick={() => onSelectLane(lane.paramKey)}
                    className={`px-2.5 py-1 rounded text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-[#1E293B] text-[#38BDF8]'
                        : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                    }`}
                  >
                    {lane.label}
                  </button>
                );
              })}
            </div>
            {activeLane && (
              <span className="hidden xl:inline text-[11px] text-[#64748B] truncate max-w-md">
                {activeLane.description}
              </span>
            )}
          </div>

          {activeLane && (
            <div className="flex" style={{ height: AUTOMATION_HEIGHT }}>
              <div
                className="shrink-0 bg-[#111620] border-r border-[#242D3D] px-2 py-2 flex flex-col justify-between text-[10px] font-mono tabular-nums text-[#64748B]"
                style={{ width: GUTTER_WIDTH }}
              >
                <span>
                  {activeLane.max}
                  {activeLane.unit}
                </span>
                <span className="text-[#94A3B8]">
                  {activeLane.defaultValue}
                  {activeLane.unit}
                </span>
                <span>
                  {activeLane.min}
                  {activeLane.unit}
                </span>
              </div>

              <div className="flex-1 overflow-hidden">
                <canvas
                  ref={autoCanvasRef}
                  className="cursor-crosshair block w-full h-full"
                  style={{ height: AUTOMATION_HEIGHT }}
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    onBeginGesture();
                    isDrawingAutoRef.current = true;
                    applyAutomationPointer(e.clientX, e.clientY);
                  }}
                  onPointerMove={(e) => {
                    if (isDrawingAutoRef.current) {
                      applyAutomationPointer(e.clientX, e.clientY);
                    }
                  }}
                  onPointerUp={() => {
                    if (isDrawingAutoRef.current) {
                      isDrawingAutoRef.current = false;
                      onEndGesture();
                    }
                  }}
                  onPointerCancel={() => {
                    if (isDrawingAutoRef.current) {
                      isDrawingAutoRef.current = false;
                      onEndGesture();
                    }
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
);
