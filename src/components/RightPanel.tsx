import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CopyPlus,
  Music2,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  EvecTag,
  OpenUtauMode,
  SynthEngine,
  TransitionStyle,
  TuningRecommendation,
  VocalNote,
  VoicebankProfile,
} from '../types/studio';
import { OPENUTAU_MODES, SYNTH_PROFILES } from '../data/synthProfiles';
import { midiToNoteName } from '../utils/musicTheory';
import {
  adaptNotesForTargetSpec,
  getPhoneticTargetSpec,
} from '../utils/phonetics';
import type { ActiveRightTab } from './TopBar';
import {
  SongImportPanel,
  type ApplySongLyricsPayload,
  type ApplySongPitchPayload,
} from './SongImportPanel';
import { DesktopBuildPanel } from './DesktopBuildPanel';

interface RightPanelProps {
  activeTab: ActiveRightTab;
  onSelectTab: (tab: ActiveRightTab) => void;
  engine: SynthEngine;
  activeVoicebank: VoicebankProfile;
  openUtauMode: OpenUtauMode;
  recommendation: TuningRecommendation;
  selectedNote: VocalNote | null;
  needsRetune: boolean;
  lyrics: string;
  bpm: number;
  musicalKey: string;
  ecoMode: boolean;
  onInstantRecalibrate: () => void;
  onUpdateNote: (id: string, patch: Partial<VocalNote>) => void;
  onDeleteNote: (id: string) => void;
  onDuplicateNote: (id: string) => void;
  onInsertBreathAfter: (id: string) => void;
  onAuditionPitch: (midiPitch: number) => void;
  onApplyExtractedLyrics: (payload: ApplySongLyricsPayload) => void;
  onApplyExtractedPitch: (payload: ApplySongPitchPayload) => void;
  onApplyLyricsAndPitch: (
    payload: ApplySongPitchPayload & ApplySongLyricsPayload
  ) => void;
  onOpenVst3: () => void;
  onNotify: (msg: string) => void;
}

const TRANSITION_OPTIONS: TransitionStyle[] = [
  'legato',
  'scoop',
  'overshoot',
  'glissando',
  'crisp',
];

const EVEC_OPTIONS: EvecTag[] = [
  'Normal',
  'Power',
  'Soft',
  'Whisper',
  'Falsetto',
  'Crisp Attack',
];

function NumericDraftInput({
  value,
  min,
  max,
  step = 1,
  onCommit,
  className,
}: {
  value: number;
  min: number;
  max?: number;
  step?: number;
  onCommit: (next: number) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const clampValue = (n: number) => {
    let v = Math.max(min, n);
    if (typeof max === 'number') {
      v = Math.min(max, v);
    }
    return v;
  };

  return (
    <input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() === '' || raw === '-' || raw.endsWith('.')) return;
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= min && (max === undefined || parsed <= max)) {
          onCommit(parsed);
        }
      }}
      onBlur={() => {
        const parsed = Number(draft);
        const next =
          Number.isFinite(parsed) && draft.trim() !== ''
            ? clampValue(parsed)
            : value;
        setDraft(String(next));
        if (next !== value) {
          onCommit(next);
        }
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          (e.currentTarget as HTMLInputElement).blur();
        }
      }}
      className={className}
    />
  );
}

export function RightPanel({
  activeTab,
  onSelectTab,
  engine,
  activeVoicebank,
  openUtauMode,
  recommendation,
  selectedNote,
  needsRetune,
  lyrics,
  bpm,
  musicalKey,
  ecoMode,
  onInstantRecalibrate,
  onUpdateNote,
  onDeleteNote,
  onDuplicateNote,
  onInsertBreathAfter,
  onAuditionPitch,
  onApplyExtractedLyrics,
  onApplyExtractedPitch,
  onApplyLyricsAndPitch,
  onOpenVst3,
  onNotify,
}: RightPanelProps) {
  const profile = SYNTH_PROFILES[engine];
  const activeUtauModeObj = OPENUTAU_MODES.find((m) => m.id === openUtauMode);
  const phoneticSpec = getPhoneticTargetSpec(
    engine,
    activeVoicebank,
    openUtauMode
  );

  return (
    <aside className="w-full lg:w-[340px] shrink-0 border-t lg:border-t-0 lg:border-l border-[#242D3D] bg-[#111620] flex flex-col overflow-hidden">
      {/* Segmented Tab Switcher */}
      <div className="p-2.5 border-b border-[#242D3D] bg-[#161C28]">
        <div className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0B0E14] border border-[#242D3D]">
          {(
            [
              { id: 'tuning', label: 'Tuning' },
              { id: 'inspector', label: 'Inspector' },
              { id: 'song-import', label: 'Import' },
              { id: 'desktop-app', label: 'Desktop' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`py-1.5 px-1 rounded text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap truncate ${
                activeTab === tab.id
                  ? 'bg-[#1E293B] text-[#38BDF8]'
                  : 'text-[#94A3B8] hover:text-[#F1F5F9]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Scrollable Panel Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {activeTab === 'tuning' && (
          <div className="space-y-5">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-semibold text-[#F1F5F9]">
                  {profile.name} Tuning Plan
                </h2>
                <span className="text-[11px] font-mono text-[#64748B]">
                  {profile.nativeExportExt}
                </span>
              </div>
              {engine === 'openutau' && activeUtauModeObj && (
                <div className="text-[11px] text-[#38BDF8]">
                  Phonemizer: {activeUtauModeObj.label}
                </div>
              )}
              <div className="p-2.5 rounded-md bg-[#161C28] border border-[#242D3D] space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#F1F5F9] truncate">
                    {activeVoicebank.name}
                  </span>
                  <span className="font-mono tabular-nums text-[#38BDF8] shrink-0">
                    {midiToNoteName(activeVoicebank.minMidi)}–
                    {midiToNoteName(activeVoicebank.maxMidi)}
                  </span>
                </div>
                <div className="text-[#94A3B8]">
                  Modes: {activeVoicebank.officialModes.join(' · ')}
                </div>
                <div className="font-mono text-[#CBD5E1]">
                  Phonetics: {phoneticSpec.displayLabel}
                </div>
              </div>
              <p className="text-xs text-[#94A3B8] leading-relaxed">
                {recommendation.summary}
              </p>
              <div className="pt-1 text-[11px] text-[#64748B]">
                Voicebank Fit:{' '}
                <span className="text-[#CBD5E1]">
                  {recommendation.voicebankArchetype}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onInstantRecalibrate}
              className={`w-full py-2 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-2 border transition-colors cursor-pointer whitespace-nowrap ${
                needsRetune
                  ? 'bg-[#38BDF8] border-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC]'
                  : 'bg-[#161C28] border-[#242D3D] text-[#F1F5F9] hover:border-[#38BDF8]'
              }`}
            >
              <RefreshCw className="w-3.5 h-3.5 shrink-0" />
              <span>
                {needsRetune
                  ? `Instant Recalibrate for ${profile.shortName}`
                  : `Recalibrate ${profile.shortName} Curves`}
              </span>
            </button>

            <div className="space-y-2.5">
              <h3 className="text-xs font-semibold text-[#F1F5F9]">
                Recommended Engine Parameters
              </h3>
              <div className="divide-y divide-[#242D3D] border border-[#242D3D] rounded-md bg-[#161C28]">
                {recommendation.globalSettings.map((item, idx) => (
                  <div key={idx} className="p-3 space-y-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-xs font-semibold text-[#F1F5F9]">
                        {item.parameter}
                      </span>
                      <span className="text-xs font-mono tabular-nums font-semibold text-[#38BDF8] shrink-0">
                        {item.recommendedValue}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] font-mono text-[#64748B]">
                      <span>{item.code}</span>
                      <span aria-hidden="true">·</span>
                      <span>Range: {item.range}</span>
                    </div>
                    <p className="text-[11px] text-[#94A3B8] leading-relaxed pt-0.5">
                      {item.rationale}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-[#F1F5F9]">
                {profile.shortName} Phrasing Notes
              </h3>
              <ul className="space-y-2">
                {recommendation.phrasingTips.map((tip, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2 text-xs text-[#94A3B8] leading-relaxed"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#38BDF8] shrink-0 mt-0.5" />
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {activeTab === 'inspector' && (
          <div>
            {!selectedNote ? (
              <div className="py-12 text-center space-y-2">
                <Music2 className="w-6 h-6 text-[#475569] mx-auto" />
                <div className="text-xs font-semibold text-[#CBD5E1]">
                  No Note Selected
                </div>
                <p className="text-xs text-[#64748B] max-w-[230px] mx-auto">
                  Click any syllable or breath block on the Piano Roll to inspect or edit its phoneme, timing, and vibrato.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#242D3D]">
                  <div>
                    <h2 className="font-display text-sm font-semibold text-[#F1F5F9]">
                      {selectedNote.isBreath
                        ? 'Breath Marker (br)'
                        : `Syllable "${selectedNote.lyric}"`}
                    </h2>
                    <div className="text-[11px] font-mono tabular-nums text-[#64748B] mt-0.5">
                      {midiToNoteName(selectedNote.midiPitch)} · Beat{' '}
                      {selectedNote.startBeat.toFixed(2)} ·{' '}
                      {selectedNote.durationBeats.toFixed(2)}b
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAuditionPitch(selectedNote.midiPitch)}
                    className="px-2.5 py-1 text-[11px] font-medium rounded bg-[#161C28] border border-[#242D3D] text-[#38BDF8] hover:border-[#38BDF8] cursor-pointer whitespace-nowrap"
                  >
                    Hear Pitch
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Lyric
                    </label>
                    <input
                      type="text"
                      value={selectedNote.lyric}
                      onChange={(e) => {
                        const nextLyric = e.target.value;
                        if (!nextLyric.trim() || selectedNote.isBreath) {
                          onUpdateNote(selectedNote.id, { lyric: nextLyric });
                          return;
                        }
                        const adapted = adaptNotesForTargetSpec(
                          [{ ...selectedNote, lyric: nextLyric }],
                          phoneticSpec
                        );
                        const first = adapted[0];
                        onUpdateNote(selectedNote.id, {
                          lyric: nextLyric,
                          phoneme: first?.phoneme || selectedNote.phoneme,
                          language: first?.language || selectedNote.language,
                        });
                      }}
                      className="w-full px-2.5 py-1.5 text-xs rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <label className="block text-[11px] text-[#94A3B8]">
                        Phoneme Hint
                      </label>
                      <span className="text-[10px] font-mono text-[#64748B]">
                        {phoneticSpec.alphabet === 'yamaha-xsampa'
                          ? 'Yamaha X-SAMPA'
                          : phoneticSpec.alphabet === 'synthv-arpabet'
                          ? 'ARPAbet / Romaji'
                          : 'OpenUTAU'}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={selectedNote.phoneme}
                      onChange={(e) =>
                        onUpdateNote(selectedNote.id, {
                          phoneme: e.target.value,
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Start (b)
                    </label>
                    <NumericDraftInput
                      step={0.05}
                      min={0}
                      value={selectedNote.startBeat}
                      onCommit={(startBeat) =>
                        onUpdateNote(selectedNote.id, { startBeat })
                      }
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Length (b)
                    </label>
                    <NumericDraftInput
                      step={0.05}
                      min={0.15}
                      value={selectedNote.durationBeats}
                      onCommit={(durationBeats) =>
                        onUpdateNote(selectedNote.id, { durationBeats })
                      }
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Velocity
                    </label>
                    <NumericDraftInput
                      min={1}
                      max={127}
                      value={selectedNote.velocity}
                      onCommit={(v) =>
                        onUpdateNote(selectedNote.id, { velocity: Math.round(v) })
                      }
                      className="w-full px-2 py-1.5 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Pre-Attack (ms)
                    </label>
                    <NumericDraftInput
                      min={-60}
                      max={20}
                      value={selectedNote.onsetOffsetMs}
                      onCommit={(onsetOffsetMs) =>
                        onUpdateNote(selectedNote.id, {
                          onsetOffsetMs: Math.round(onsetOffsetMs),
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Pitch Transition
                    </label>
                    <select
                      value={selectedNote.transitionStyle}
                      onChange={(e) =>
                        onUpdateNote(selectedNote.id, {
                          transitionStyle: e.target.value as TransitionStyle,
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
                    >
                      {TRANSITION_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="p-3 rounded-md bg-[#161C28] border border-[#242D3D] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#F1F5F9]">
                      Vibrato Contour
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
                      {selectedNote.vibrato.depthCents}c ·{' '}
                      {selectedNote.vibrato.rateHz}Hz
                    </span>
                  </div>
                  <div>
                    <label className="flex justify-between text-[11px] text-[#94A3B8] mb-1">
                      <span>Depth (cents)</span>
                      <span className="font-mono tabular-nums">
                        {selectedNote.vibrato.depthCents}
                      </span>
                    </label>
                    <input
                      type="range"
                      min={0}
                      max={75}
                      value={selectedNote.vibrato.depthCents}
                      onChange={(e) =>
                        onUpdateNote(selectedNote.id, {
                          vibrato: {
                            ...selectedNote.vibrato,
                            depthCents: Number(e.target.value),
                          },
                        })
                      }
                      className="w-full accent-[#38BDF8]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-[#94A3B8] mb-1">
                        Rate (Hz)
                      </label>
                      <NumericDraftInput
                        step={0.1}
                        min={3.5}
                        max={7.5}
                        value={selectedNote.vibrato.rateHz}
                        onCommit={(rateHz) =>
                          onUpdateNote(selectedNote.id, {
                            vibrato: {
                              ...selectedNote.vibrato,
                              rateHz: Number(rateHz.toFixed(1)),
                            },
                          })
                        }
                        className="w-full px-2 py-1 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9]"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-[#94A3B8] mb-1">
                        Onset Ratio
                      </label>
                      <NumericDraftInput
                        step={0.05}
                        min={0.1}
                        max={1}
                        value={selectedNote.vibrato.onsetRatio}
                        onCommit={(onsetRatio) =>
                          onUpdateNote(selectedNote.id, {
                            vibrato: {
                              ...selectedNote.vibrato,
                              onsetRatio: Number(onsetRatio.toFixed(2)),
                            },
                          })
                        }
                        className="w-full px-2 py-1 text-xs font-mono tabular-nums rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9]"
                      />
                    </div>
                  </div>
                </div>

                {engine === 'piapro-studio' && (
                  <div>
                    <label className="block text-[11px] text-[#94A3B8] mb-1">
                      Piapro EVEC Note Expression
                    </label>
                    <select
                      value={selectedNote.evecTag || 'Normal'}
                      onChange={(e) =>
                        onUpdateNote(selectedNote.id, {
                          evecTag: e.target.value as EvecTag,
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs rounded bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9]"
                    >
                      {EVEC_OPTIONS.map((tag) => (
                        <option key={tag} value={tag}>
                          {tag}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {selectedNote.expressionHint && (
                  <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                    Phrasing Note: {selectedNote.expressionHint}
                  </p>
                )}

                <div className="pt-2 grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onInsertBreathAfter(selectedNote.id)}
                    className="py-2 px-2 rounded bg-[#161C28] border border-[#242D3D] text-[11px] font-medium text-[#CBD5E1] hover:border-[#38BDF8] flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Breath</span>
                  </button>
                  <button
                    type="button"
                    title="Duplicate Note (Ctrl+D)"
                    onClick={() => onDuplicateNote(selectedNote.id)}
                    className="py-2 px-2 rounded bg-[#161C28] border border-[#242D3D] text-[11px] font-medium text-[#CBD5E1] hover:border-[#38BDF8] flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <CopyPlus className="w-3.5 h-3.5" />
                    <span>Duplicate</span>
                  </button>
                  <button
                    type="button"
                    title="Delete Note (Delete)"
                    onClick={() => onDeleteNote(selectedNote.id)}
                    className="py-2 px-2 rounded bg-[#161C28] border border-[#242D3D] text-[11px] font-medium text-[#F87171] hover:border-[#EF4444] flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'song-import' && (
          <SongImportPanel
            lyrics={lyrics}
            bpm={bpm}
            musicalKey={musicalKey}
            engine={engine}
            activeVoicebank={activeVoicebank}
            ecoMode={ecoMode}
            onApplyExtractedLyrics={onApplyExtractedLyrics}
            onApplyExtractedPitch={onApplyExtractedPitch}
            onApplyLyricsAndPitch={onApplyLyricsAndPitch}
          />
        )}

        {activeTab === 'desktop-app' && (
          <DesktopBuildPanel
            onOpenVst3={onOpenVst3}
            onNotify={onNotify}
          />
        )}
      </div>
    </aside>
  );
}
