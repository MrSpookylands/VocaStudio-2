import { useEffect, useRef, useState } from 'react';
import { FileAudio, FolderOpen, Save, SlidersHorizontal, X } from 'lucide-react';
import type {
  BreathRule,
  LanguageMode,
  MelodyContour,
  MidiGuideTrack,
  OpenUtauMode,
  RhythmicDensity,
  SynthEngine,
  TimeSignature,
  VocalStyle,
} from '../types/studio';
import {
  MUSICAL_KEYS,
  OPENUTAU_MODES,
  SYNTH_PROFILES,
  VOCAL_STYLE_OPTIONS,
} from '../data/synthProfiles';
import { STUDIO_PRESETS } from '../data/presets';
import { resolveVoicebank, VOICEBANKS_BY_ENGINE } from '../data/voicebanks';
import { midiToNoteName } from '../utils/musicTheory';
import { getPhoneticTargetSpec } from '../utils/phonetics';
import { isDesktopApp } from '../utils/platform';

interface LyricConfigRailProps {
  title: string;
  lyrics: string;
  languageMode: LanguageMode;
  bpm: number;
  timeSignature: TimeSignature;
  musicalKey: string;
  vocalStyle: VocalStyle;
  engine: SynthEngine;
  voicebankId: string;
  openUtauMode: OpenUtauMode;
  melodyContour: MelodyContour;
  rhythmicDensity: RhythmicDensity;
  breathRule: BreathRule;
  midiGuide: MidiGuideTrack | null;
  activePresetId: string;
  currentVspName: string | null;
  onChangeLyrics: (lyrics: string) => void;
  onChangeLanguageMode: (mode: LanguageMode) => void;
  onChangeBpm: (bpm: number) => void;
  onChangeTimeSignature: (ts: TimeSignature) => void;
  onChangeMusicalKey: (key: string) => void;
  onChangeVocalStyle: (style: VocalStyle) => void;
  onSelectEngine: (engine: SynthEngine) => void;
  onSelectVoicebank: (voicebankId: string) => void;
  onChangeOpenUtauMode: (mode: OpenUtauMode) => void;
  onChangeMelodyContour: (contour: MelodyContour) => void;
  onChangeRhythmicDensity: (density: RhythmicDensity) => void;
  onChangeBreathRule: (rule: BreathRule) => void;
  onImportMidiFile: (file: File) => void;
  onRequestMidiImport: () => void;
  onClearMidiGuide: () => void;
  onLoadPreset: (presetId: string) => void;
  onOpenProjectFile: () => void;
  onSaveProjectFile: (saveAs?: boolean) => void;
  onPlaceBlocks: () => void;
}

const ENGINE_ORDER: SynthEngine[] = [
  'synthesizer-v',
  'openutau',
  'vocaloid-7',
  'vocaloid-6',
  'vocaloid-5',
  'vocaloid-4',
  'piapro-studio',
];

const CONTOUR_OPTIONS: Array<{ id: MelodyContour; label: string }> = [
  { id: 'arch', label: 'Arch Phrase' },
  { id: 'ascending', label: 'Ascending Chorus' },
  { id: 'stepwise', label: 'Stepwise Lyrical' },
  { id: 'syncopated', label: 'Syncopated Pop Hook' },
  { id: 'steady', label: 'Steady / Talk-Sing' },
];

const DENSITY_OPTIONS: Array<{ id: RhythmicDensity; label: string }> = [
  { id: 'sparse', label: 'Sparse' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'groove', label: 'Groove' },
  { id: 'dense', label: 'Dense' },
];

const BREATH_OPTIONS: Array<{ id: BreathRule; label: string }> = [
  { id: 'line-break', label: 'Every Line Break' },
  { id: 'two-bars', label: 'Every 2 Bars' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'off', label: 'Off' },
];

export function LyricConfigRail({
  lyrics,
  languageMode,
  bpm,
  timeSignature,
  musicalKey,
  vocalStyle,
  engine,
  voicebankId,
  openUtauMode,
  melodyContour,
  rhythmicDensity,
  breathRule,
  midiGuide,
  activePresetId,
  currentVspName,
  onChangeLyrics,
  onChangeLanguageMode,
  onChangeBpm,
  onChangeTimeSignature,
  onChangeMusicalKey,
  onChangeVocalStyle,
  onSelectEngine,
  onSelectVoicebank,
  onChangeOpenUtauMode,
  onChangeMelodyContour,
  onChangeRhythmicDensity,
  onChangeBreathRule,
  onImportMidiFile,
  onRequestMidiImport,
  onClearMidiGuide,
  onLoadPreset,
  onOpenProjectFile,
  onSaveProjectFile,
  onPlaceBlocks,
}: LyricConfigRailProps) {
  const midiInputRef = useRef<HTMLInputElement | null>(null);
  const [bpmDraft, setBpmDraft] = useState(String(bpm));
  useEffect(() => {
    setBpmDraft(String(bpm));
  }, [bpm]);
  const lineCount = lyrics.trim() ? lyrics.trim().split(/\n+/).length : 0;
  const tokenCount = lyrics.trim() ? lyrics.trim().split(/\s+/).length : 0;
  const voicebanks = VOICEBANKS_BY_ENGINE[engine];
  const activeVoicebank = resolveVoicebank(engine, voicebankId);
  const phoneticSpec = getPhoneticTargetSpec(
    engine,
    activeVoicebank,
    openUtauMode
  );
  const tempoOutOfRange =
    bpm < activeVoicebank.recommendedBpmMin ||
    bpm > activeVoicebank.recommendedBpmMax;

  return (
    <aside className="w-full lg:w-[296px] shrink-0 border-b lg:border-b-0 lg:border-r border-[#242D3D] bg-[#111620] flex flex-col overflow-y-auto">
      {/* Preset Quick-Load & .vsp Project File Actions */}
      <div className="p-4 border-b border-[#242D3D] space-y-2.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="preset-select"
            className="text-xs font-semibold text-[#94A3B8]"
          >
            Starter Arrangement
          </label>
          <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
            {currentVspName ? currentVspName : 'EN / JP'}
          </span>
        </div>
        <select
          id="preset-select"
          value={activePresetId}
          onChange={(e) => onLoadPreset(e.target.value)}
          className="w-full px-3 py-2 text-xs font-medium rounded-md bg-[#161C28] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8] transition-colors"
        >
          {STUDIO_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
          <option value="custom">Custom Arrangement</option>
        </select>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onOpenProjectFile}
            className="py-1.5 px-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] font-medium text-[#CBD5E1] flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span>Open .vsp</span>
          </button>
          <button
            type="button"
            onClick={() => onSaveProjectFile(false)}
            className="py-1.5 px-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] font-medium text-[#CBD5E1] flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Save className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span>Save .vsp</span>
          </button>
        </div>
      </div>

      {/* Lyric Input & Language */}
      <div className="p-4 border-b border-[#242D3D] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="lyric-editor"
            className="text-xs font-semibold text-[#F1F5F9]"
          >
            Lyrics Input
          </label>
          <span className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
            {tokenCount} words · {lineCount} lines
          </span>
        </div>

        <textarea
          id="lyric-editor"
          rows={4}
          value={lyrics}
          onChange={(e) => onChangeLyrics(e.target.value)}
          placeholder="Enter English or Japanese (Romaji / Kana) lyrics..."
          className="w-full p-3 text-sm leading-relaxed rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] placeholder-[#475569] focus:outline-none focus:border-[#38BDF8] resize-y transition-colors"
        />

        <div>
          <span className="block text-[11px] font-medium text-[#94A3B8] mb-1.5">
            Phonetic Parser Mode
          </span>
          <div className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0B0E14] border border-[#242D3D]">
            {(
              [
                { id: 'auto', label: 'Auto' },
                { id: 'en', label: 'EN' },
                { id: 'jp', label: 'JP' },
                { id: 'mixed', label: 'Mixed' },
              ] as const
            ).map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => onChangeLanguageMode(mode.id)}
                className={`py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  languageMode === mode.id
                    ? 'bg-[#1E293B] text-[#38BDF8]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 7-Engine Vocal Synthesizer Selector */}
      <div className="p-4 border-b border-[#242D3D] space-y-2.5">
        <div className="flex items-center justify-between">
          <label
            htmlFor="target-synth-select"
            className="text-xs font-semibold text-[#F1F5F9]"
          >
            Target Synthesizer
          </label>
          <span className="text-[11px] font-mono text-[#64748B]">
            {SYNTH_PROFILES[engine].nativeExportExt}
          </span>
        </div>

        <select
          id="target-synth-select"
          value={engine}
          onChange={(e) => onSelectEngine(e.target.value as SynthEngine)}
          className="w-full px-3 py-2 text-xs font-medium rounded-md bg-[#161C28] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8] transition-colors cursor-pointer"
        >
          {ENGINE_ORDER.map((id) => {
            const prof = SYNTH_PROFILES[id];
            return (
              <option key={id} value={id}>
                {prof.name} ({prof.developer})
              </option>
            );
          })}
        </select>

        <p className="text-[11px] text-[#64748B]">
          {SYNTH_PROFILES[engine].paradigm}
        </p>

        {/* Dynamic Target Voicebank synced to Synthesizer */}
        <div className="pt-1.5 space-y-2">
          <div className="flex items-center justify-between">
            <label
              htmlFor="target-voicebank-select"
              className="text-xs font-semibold text-[#F1F5F9]"
            >
              Target Voicebank
            </label>
            <span className="text-[11px] font-mono text-[#64748B]">
              {activeVoicebank.language === 'multilingual'
                ? 'EN / JP'
                : activeVoicebank.language.toUpperCase()}
            </span>
          </div>

          <select
            id="target-voicebank-select"
            value={activeVoicebank.id}
            onChange={(e) => onSelectVoicebank(e.target.value)}
            className="w-full px-3 py-2 text-xs font-medium rounded-md bg-[#161C28] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8] transition-colors cursor-pointer"
          >
            {voicebanks.map((vb) => (
              <option key={vb.id} value={vb.id}>
                {vb.name} — {midiToNoteName(vb.minMidi)}–
                {midiToNoteName(vb.maxMidi)}
              </option>
            ))}
          </select>

          <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] space-y-1">
            <div className="flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
              <span className="text-[#38BDF8]">
                Range: {midiToNoteName(activeVoicebank.minMidi)}–
                {midiToNoteName(activeVoicebank.maxMidi)}
              </span>
              <span
                className={
                  tempoOutOfRange ? 'text-[#F59E0B]' : 'text-[#94A3B8]'
                }
                title={
                  tempoOutOfRange
                    ? `Current tempo (${bpm} BPM) is outside this voicebank's official sweet spot`
                    : 'Official recommended tempo window'
                }
              >
                {activeVoicebank.recommendedBpmMin}–
                {activeVoicebank.recommendedBpmMax} BPM
              </span>
            </div>
            <div className="text-[11px] text-[#CBD5E1] leading-snug">
              Modes: {activeVoicebank.officialModes.slice(0, 4).join(' · ')}
            </div>
            <div className="text-[11px] font-mono text-[#38BDF8] leading-snug">
              Phonetics: {phoneticSpec.displayLabel}
            </div>
            {phoneticSpec.prefersJapaneseOnly && (
              <div className="text-[10px] text-[#94A3B8] leading-snug">
                Auto-parses EN lyrics into JP Kana moras
              </div>
            )}
            <div className="text-[10px] text-[#64748B] leading-snug">
              {activeVoicebank.parameterFocus}
            </div>
          </div>
        </div>

        {/* OpenUTAU Phonemizer Sub-Mode */}
        {engine === 'openutau' && (
          <div className="pt-1">
            <span className="block text-[11px] font-medium text-[#94A3B8] mb-1.5">
              OpenUTAU Phonemizer Mode
            </span>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0B0E14] border border-[#242D3D]">
              {OPENUTAU_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onChangeOpenUtauMode(m.id)}
                  className={`py-1.5 px-1 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap truncate ${
                    openUtauMode === m.id
                      ? 'bg-[#1E293B] text-[#38BDF8]'
                      : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                  }`}
                >
                  {m.id === 'diffsinger'
                    ? 'DiffSinger'
                    : m.id === 'vcv'
                    ? 'VCV/CV'
                    : 'ARPAsing'}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Musical Parameters */}
      <div className="p-4 border-b border-[#242D3D] space-y-3">
        <span className="block text-xs font-semibold text-[#F1F5F9]">
          Musical Context
        </span>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="bpm-input"
              className="block text-[11px] text-[#94A3B8] mb-1"
            >
              Tempo (BPM)
            </label>
            <input
              id="bpm-input"
              type="number"
              step="0.1"
              min={50}
              max={220}
              value={bpmDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setBpmDraft(raw);
                const parsed = Number(raw);
                if (raw !== '' && Number.isFinite(parsed) && parsed >= 50 && parsed <= 220) {
                  const rounded = Math.round(parsed * 10) / 10;
                  onChangeBpm(
                    Math.abs(rounded - Math.round(rounded)) < 0.06
                      ? Math.round(rounded)
                      : rounded
                  );
                }
              }}
              onBlur={() => {
                const parsed = Number(bpmDraft);
                const rawClamped =
                  Number.isFinite(parsed) && bpmDraft.trim() !== ''
                    ? Math.max(50, Math.min(220, Math.round(parsed * 10) / 10))
                    : bpm;
                const clamped =
                  Math.abs(rawClamped - Math.round(rawClamped)) < 0.06
                    ? Math.round(rawClamped)
                    : rawClamped;
                setBpmDraft(String(clamped));
                if (clamped !== bpm) {
                  onChangeBpm(clamped);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  (e.currentTarget as HTMLInputElement).blur();
                }
              }}
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>

          <div>
            <label
              htmlFor="timesig-select"
              className="block text-[11px] text-[#94A3B8] mb-1"
            >
              Meter
            </label>
            <select
              id="timesig-select"
              value={timeSignature}
              onChange={(e) =>
                onChangeTimeSignature(e.target.value as TimeSignature)
              }
              className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
            >
              <option value="4/4">4/4</option>
              <option value="3/4">3/4</option>
              <option value="6/8">6/8</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label
              htmlFor="key-select"
              className="block text-[11px] text-[#94A3B8] mb-1"
            >
              Key & Scale
            </label>
            <select
              id="key-select"
              value={musicalKey}
              onChange={(e) => onChangeMusicalKey(e.target.value)}
              className="w-full px-2.5 py-1.5 text-xs rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
            >
              {MUSICAL_KEYS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="style-select"
              className="block text-[11px] text-[#94A3B8] mb-1"
            >
              Vocal Style
            </label>
            <select
              id="style-select"
              value={vocalStyle}
              onChange={(e) => onChangeVocalStyle(e.target.value as VocalStyle)}
              className="w-full px-2.5 py-1.5 text-xs rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
            >
              {VOCAL_STYLE_OPTIONS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Deterministic Placement Rules & MIDI Guide Import */}
      <div className="p-4 border-b border-[#242D3D] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#F1F5F9]">
            Vocal Placement Rules
          </span>
          <span className="text-[10px] font-mono text-[#64748B]">
            {midiGuide ? 'MIDI Guide Active' : 'Scale-Locked'}
          </span>
        </div>

        <div className={midiGuide ? 'opacity-50' : ''}>
          <label
            htmlFor="contour-select"
            className="block text-[11px] text-[#94A3B8] mb-1"
          >
            Melodic Contour
          </label>
          <select
            id="contour-select"
            disabled={Boolean(midiGuide)}
            value={melodyContour}
            onChange={(e) =>
              onChangeMelodyContour(e.target.value as MelodyContour)
            }
            className="w-full px-2.5 py-1.5 text-xs rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8] disabled:cursor-not-allowed"
          >
            {CONTOUR_OPTIONS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div className={midiGuide ? 'opacity-50' : ''}>
          <span className="block text-[11px] font-medium text-[#94A3B8] mb-1.5">
            Rhythmic Density
          </span>
          <div className="grid grid-cols-4 gap-1 p-1 rounded-md bg-[#0B0E14] border border-[#242D3D]">
            {DENSITY_OPTIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                disabled={Boolean(midiGuide)}
                onClick={() => onChangeRhythmicDensity(d.id)}
                className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer whitespace-nowrap disabled:cursor-not-allowed ${
                  rhythmicDensity === d.id
                    ? 'bg-[#1E293B] text-[#38BDF8]'
                    : 'text-[#94A3B8] hover:text-[#F1F5F9]'
                }`}
              >
                {d.label}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label
            htmlFor="breath-rule-select"
            className="block text-[11px] text-[#94A3B8] mb-1"
          >
            Auto-Breath Rules
          </label>
          <select
            id="breath-rule-select"
            value={breathRule}
            onChange={(e) => onChangeBreathRule(e.target.value as BreathRule)}
            className="w-full px-2.5 py-1.5 text-xs rounded-md bg-[#0B0E14] border border-[#242D3D] text-[#F1F5F9] focus:outline-none focus:border-[#38BDF8]"
          >
            {BREATH_OPTIONS.map((b) => (
              <option key={b.id} value={b.id}>
                {b.label}
              </option>
            ))}
          </select>
        </div>

        {/* Guide MIDI Import */}
        <div className="pt-0.5 space-y-1.5">
          <input
            ref={midiInputRef}
            type="file"
            accept=".mid,.midi"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                onImportMidiFile(file);
              }
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => {
              if (isDesktopApp()) {
                onRequestMidiImport();
              } else {
                midiInputRef.current?.click();
              }
            }}
            className="w-full py-2 px-3 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-medium text-[#E2E8F0] flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
          >
            <FileAudio className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
            <span>
              {midiGuide ? 'Replace .mid Melody' : 'Import .mid Melody'}
            </span>
          </button>

          {midiGuide && (
            <div className="px-2.5 py-2 rounded-md bg-[#0B0E14] border border-[#38BDF8]/40 flex items-center justify-between gap-2 text-[11px]">
              <div className="min-w-0">
                <div className="text-[#F1F5F9] font-medium truncate">
                  {midiGuide.fileName}
                </div>
                <div className="font-mono tabular-nums text-[10px] text-[#38BDF8]">
                  {midiGuide.notes.length} notes
                  {midiGuide.bpm ? ` · ${midiGuide.bpm} BPM` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={onClearMidiGuide}
                className="px-2 py-1 rounded bg-[#161C28] border border-[#242D3D] text-[10px] font-medium text-[#94A3B8] hover:text-[#F1F5F9] hover:border-[#38BDF8] flex items-center gap-1 shrink-0 cursor-pointer whitespace-nowrap"
              >
                <X className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Deterministic Place Action */}
      <div className="p-4 mt-auto">
        <button
          type="button"
          disabled={!lyrics.trim()}
          onClick={onPlaceBlocks}
          className="w-full py-2.5 px-4 rounded-md bg-[#38BDF8] text-[#0B0E14] font-semibold text-xs flex items-center justify-center gap-2 hover:bg-[#7DD3FC] disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
        >
          <SlidersHorizontal className="w-4 h-4 shrink-0" />
          <span>Place Vocal Blocks</span>
        </button>
        <p className="mt-2 text-[11px] text-[#64748B] leading-snug">
          Instantly splits EN/JP syllables, snaps pitches to{' '}
          {activeVoicebank.name}&apos;s range, inserts breath pauses, and writes{' '}
          {SYNTH_PROFILES[engine].shortName} curves.
        </p>
      </div>
    </aside>
  );
}
