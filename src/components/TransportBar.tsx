import { useState } from 'react';
import {
  Cpu,
  Keyboard,
  Pause,
  Play,
  Redo2,
  Repeat,
  Square,
  Undo2,
  Volume2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { TimeSignature } from '../types/studio';
import {
  formatBeatPosition,
  formatSecondsFromBeats,
} from '../utils/musicTheory';

interface TransportBarProps {
  isPlaying: boolean;
  currentBeat: number;
  bpm: number;
  timeSignature: TimeSignature;
  musicalKey: string;
  loop: boolean;
  metronome: boolean;
  ecoMode: boolean;
  snapStep: number;
  pxPerBeat: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onToggleLoop: () => void;
  onToggleMetronome: () => void;
  onToggleEcoMode: () => void;
  onChangeSnap: (snap: number) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
}

const WINDOWS_SHORTCUTS = [
  { keys: 'Ctrl + Z', action: 'Undo last edit' },
  { keys: 'Ctrl + Y / Ctrl + Shift + Z', action: 'Redo edit' },
  { keys: 'Space', action: 'Play / Pause audition' },
  { keys: 'Delete / Backspace', action: 'Delete selected note' },
  { keys: '↑ / ↓', action: 'Transpose pitch ±1 semitone' },
  { keys: 'Shift + ↑ / ↓', action: 'Transpose pitch ±1 octave' },
  { keys: '← / →', action: 'Nudge note beat ±1 snap' },
  { keys: 'Ctrl + D', action: 'Duplicate selected note' },
  { keys: 'Ctrl + S', action: 'Save project snapshot' },
  { keys: 'Ctrl + E', action: 'Open Export dialog' },
];

export function TransportBar({
  isPlaying,
  currentBeat,
  bpm,
  timeSignature,
  musicalKey,
  loop,
  metronome,
  ecoMode,
  snapStep,
  pxPerBeat,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onTogglePlay,
  onStop,
  onToggleLoop,
  onToggleMetronome,
  onToggleEcoMode,
  onChangeSnap,
  onZoomIn,
  onZoomOut,
}: TransportBarProps) {
  const [showShortcuts, setShowShortcuts] = useState(false);

  return (
    <div className="h-12 shrink-0 border-b border-[#242D3D] bg-[#161C28] px-4 flex items-center justify-between gap-4 relative">
      {/* Left: Playback, Loop, Undo/Redo */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onTogglePlay}
          title="Play / Pause (Space)"
          aria-label={isPlaying ? 'Pause audition' : 'Play audition'}
          className={`px-3 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
            isPlaying
              ? 'bg-[#22C55E] text-[#0B0E14]'
              : 'bg-[#1E293B] text-[#F1F5F9] hover:bg-[#334155]'
          }`}
        >
          {isPlaying ? (
            <>
              <Pause className="w-3.5 h-3.5" />
              <span>Playing</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5" />
              <span>Audition</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onStop}
          title="Stop & Rewind"
          aria-label="Stop and rewind"
          className="p-1.5 rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9] transition-colors cursor-pointer"
        >
          <Square className="w-3.5 h-3.5" />
        </button>

        <div className="h-5 w-px bg-[#242D3D] mx-0.5" aria-hidden="true" />

        <button
          type="button"
          onClick={onUndo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          aria-label="Undo (Ctrl+Z)"
          className="p-1.5 rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#CBD5E1] hover:border-[#38BDF8] disabled:opacity-35 disabled:hover:border-[#242D3D] transition-colors cursor-pointer"
        >
          <Undo2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onRedo}
          disabled={!canRedo}
          title="Redo (Ctrl+Y / Ctrl+Shift+Z)"
          aria-label="Redo (Ctrl+Y)"
          className="p-1.5 rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#CBD5E1] hover:border-[#38BDF8] disabled:opacity-35 disabled:hover:border-[#242D3D] transition-colors cursor-pointer"
        >
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleLoop}
          aria-pressed={loop}
          className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap ${
            loop
              ? 'bg-[#162032] border-[#38BDF8] text-[#38BDF8]'
              : 'bg-[#0B0E14] border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9]'
          }`}
        >
          <Repeat className="w-3.5 h-3.5" />
          <span>Loop</span>
        </button>

        <button
          type="button"
          onClick={onToggleMetronome}
          aria-pressed={metronome}
          className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap ${
            metronome
              ? 'bg-[#162032] border-[#38BDF8] text-[#38BDF8]'
              : 'bg-[#0B0E14] border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9]'
          }`}
        >
          <Volume2 className="w-3.5 h-3.5" />
          <span>Click</span>
        </button>
      </div>

      {/* Center: Tabular Time & Musical Readout */}
      <div className="hidden xl:flex items-center gap-3 px-3 py-1 rounded-md bg-[#0B0E14] border border-[#242D3D] text-xs font-mono tabular-nums shrink-0">
        <span className="text-[#38BDF8] font-semibold">
          Bar {formatBeatPosition(currentBeat, timeSignature)}
        </span>
        <span className="text-[#475569]" aria-hidden="true">
          ·
        </span>
        <span className="text-[#E2E8F0]">
          {formatSecondsFromBeats(currentBeat, bpm)}
        </span>
        <span className="text-[#475569]" aria-hidden="true">
          ·
        </span>
        <span className="text-[#94A3B8]">
          {bpm} BPM / {musicalKey}
        </span>
      </div>

      {/* Right: Grid Snap, Zoom & Windows Shortcuts */}
      <div className="flex items-center gap-2 shrink-0">
        <div className="flex items-center gap-1 p-0.5 rounded-md bg-[#0B0E14] border border-[#242D3D]">
          <span className="px-2 text-[11px] text-[#64748B]">Snap</span>
          {[
            { val: 1, label: '1/4' },
            { val: 0.5, label: '1/8' },
            { val: 0.25, label: '1/16' },
          ].map((s) => (
            <button
              key={s.label}
              type="button"
              onClick={() => onChangeSnap(s.val)}
              className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded transition-colors cursor-pointer ${
                snapStep === s.val
                  ? 'bg-[#1E293B] text-[#38BDF8]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onZoomOut}
            disabled={pxPerBeat <= 24}
            aria-label="Zoom out timeline"
            className="p-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9] disabled:opacity-40 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onZoomIn}
            disabled={pxPerBeat >= 180}
            aria-label="Zoom in timeline"
            className="p-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9] disabled:opacity-40 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          onClick={onToggleEcoMode}
          aria-pressed={ecoMode}
          title="Eco Mode: lowers DSP/Canvas load for low-spec devices"
          className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap ${
            ecoMode
              ? 'bg-[#162032] border-[#22C55E] text-[#22C55E]'
              : 'bg-[#0B0E14] border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9]'
          }`}
        >
          <Cpu className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Eco</span>
        </button>

        <button
          type="button"
          onClick={() => setShowShortcuts((v) => !v)}
          aria-expanded={showShortcuts}
          title="Windows Keyboard Shortcuts"
          className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap ${
            showShortcuts
              ? 'bg-[#162032] border-[#38BDF8] text-[#38BDF8]'
              : 'bg-[#0B0E14] border-[#242D3D] text-[#94A3B8] hover:text-[#F1F5F9]'
          }`}
        >
          <Keyboard className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Shortcuts</span>
        </button>
      </div>

      {/* Windows Shortcuts Popover */}
      {showShortcuts && (
        <div className="absolute right-4 top-13 z-40 w-80 rounded-md bg-[#111620] border border-[#242D3D] shadow-xl p-3.5 space-y-2.5">
          <div className="flex items-center justify-between border-b border-[#242D3D] pb-2">
            <span className="text-xs font-semibold text-[#F1F5F9]">
              Windows Keyboard Shortcuts
            </span>
            <button
              type="button"
              onClick={() => setShowShortcuts(false)}
              className="text-[11px] text-[#64748B] hover:text-[#F1F5F9] cursor-pointer"
            >
              Close
            </button>
          </div>
          <div className="space-y-1.5">
            {WINDOWS_SHORTCUTS.map((item) => (
              <div
                key={item.keys}
                className="flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="text-[#94A3B8]">{item.action}</span>
                <kbd className="px-1.5 py-0.5 rounded bg-[#0B0E14] border border-[#242D3D] font-mono text-[10px] text-[#38BDF8] whitespace-nowrap">
                  {item.keys}
                </kbd>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
