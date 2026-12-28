export type SynthEngine =
  | 'synthesizer-v'
  | 'openutau'
  | 'vocaloid-7'
  | 'vocaloid-6'
  | 'vocaloid-5'
  | 'vocaloid-4'
  | 'piapro-studio';

export type OpenUtauMode = 'continuous' | 'vcv' | 'arpasing';

export function normalizeOpenUtauMode(value?: string | null): OpenUtauMode {
  if (value === 'vcv' || value === 'arpasing' || value === 'continuous') {
    return value;
  }
  return 'continuous';
}

export type LanguageMode = 'auto' | 'en' | 'jp' | 'mixed';

export type VocalStyle =
  | 'intimate-ballad'
  | 'energetic-pop'
  | 'crisp-rock'
  | 'rhythmic-rap'
  | 'ethereal-ambient';

export type TimeSignature = '4/4' | '3/4' | '6/8';

export type TransitionStyle =
  | 'legato'
  | 'scoop'
  | 'overshoot'
  | 'glissando'
  | 'crisp';

export type EvecTag =
  | 'Normal'
  | 'Power'
  | 'Soft'
  | 'Whisper'
  | 'Falsetto'
  | 'Crisp Attack';

export interface PitchPoint {
  /** Normalized offset across note duration (0.0 = note start, 1.0 = note end) */
  offsetRatio: number;
  /** Pitch deviation in cents (-600 to +600) */
  cents: number;
}

export interface VibratoConfig {
  depthCents: number;
  rateHz: number;
  /** Fraction of note duration before vibrato fades in (0.0 to 1.0) */
  onsetRatio: number;
}

export interface VocalNote {
  id: string;
  lyric: string;
  phoneme: string;
  language: 'en' | 'jp';
  /** Start time in quarter-note beats (0-based) */
  startBeat: number;
  /** Duration in quarter-note beats */
  durationBeats: number;
  /** MIDI pitch number (e.g. 60 = C4) */
  midiPitch: number;
  /** Note velocity (1-127) */
  velocity: number;
  /** True for breath pauses ("br") */
  isBreath: boolean;
  /** Consonant pre-attack offset in milliseconds (negative = anticipates beat) */
  onsetOffsetMs: number;
  transitionStyle: TransitionStyle;
  vibrato: VibratoConfig;
  pitchPoints: PitchPoint[];
  evecTag?: EvecTag;
  expressionHint?: string;
  placementOrigin?: 'exact-audio' | 'motif-adapted' | 'guide' | 'manual';
}

export interface AutomationPoint {
  beat: number;
  value: number;
}

export interface AutomationLane {
  id: string;
  paramKey: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  defaultValue: number;
  description: string;
  points: AutomationPoint[];
}

export interface GlobalSettingRecommendation {
  parameter: string;
  code: string;
  recommendedValue: string;
  range: string;
  rationale: string;
}

export interface TuningRecommendation {
  engine: SynthEngine;
  voicebankArchetype: string;
  summary: string;
  globalSettings: GlobalSettingRecommendation[];
  phrasingTips: string[];
}

export interface VoicebankProfile {
  id: string;
  engine: SynthEngine;
  name: string;
  developer: string;
  language: 'en' | 'jp' | 'multilingual';
  minMidi: number;
  maxMidi: number;
  recommendedBpmMin: number;
  recommendedBpmMax: number;
  officialModes: string[];
  parameterFocus: string;
  promptGuidance: string;
  exportVoiceName: string;
  compId?: string;
}

export type MelodyContour =
  | 'arch'
  | 'ascending'
  | 'stepwise'
  | 'syncopated'
  | 'steady';

export type RhythmicDensity = 'sparse' | 'balanced' | 'groove' | 'dense';

export type BreathRule = 'line-break' | 'two-bars' | 'minimal' | 'off';

export interface MidiGuideNote {
  startBeat: number;
  durationBeats: number;
  midiPitch: number;
  velocity: number;
}

export interface MidiGuideTrack {
  fileName: string;
  bpm?: number;
  timeSignature?: TimeSignature;
  notes: MidiGuideNote[];
}

export interface ArrangementProject {
  id: string;
  title: string;
  lyrics: string;
  languageMode: LanguageMode;
  bpm: number;
  timeSignature: TimeSignature;
  musicalKey: string;
  vocalStyle: VocalStyle;
  engine: SynthEngine;
  voicebankId?: string;
  openUtauMode?: OpenUtauMode;
  melodyContour?: MelodyContour;
  rhythmicDensity?: RhythmicDensity;
  breathRule?: BreathRule;
  midiGuide?: MidiGuideTrack | null;
  lrcLines?: LrcTimedLine[] | null;
  notes: VocalNote[];
  lanes: AutomationLane[];
  recommendation: TuningRecommendation;
  updatedAt: string;
}

export interface PatchNoteEntry {
  version: string;
  date: string;
  title: string;
  summary: string;
  changes: string[];
}

export interface LrcTimedLine {
  startSec: number;
  endSec: number;
  text: string;
}

export interface LyricSourceSummary {
  source: string;
  status: 'matched' | 'blocked' | 'empty' | 'error';
  lineCount: number;
  agreementPct?: number;
  fullLyrics?: string;
}

export interface LyricDisputedLine {
  lineIndex: number;
  chosenText: string;
  chosenSource: string;
  alternatives: Array<{ source: string; text: string }>;
}

export interface LyricConsensusInfo {
  sourcesChecked: number;
  sourcesMatched: number;
  agreementPct: number;
  disputedCount: number;
  sources: LyricSourceSummary[];
  disputedLines: LyricDisputedLine[];
}

export interface SongResolveResult {
  input: string;
  providerId: string;
  providerName: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  bpm?: number;
  timeSignature?: TimeSignature;
  musicalKey?: string;
  lyricsSource?: string | null;
  syncedLyrics?: string | null;
  plainLyrics?: string | null;
  lrcLines: LrcTimedLine[];
  lyricConsensus?: LyricConsensusInfo;
  directAudioUrl?: string | null;
  previewAudioUrl?: string | null;
  playableAudioProxyUrl?: string | null;
  pitchSourceKind: 'direct-audio' | 'catalog-preview' | 'none';
  matchedPlatforms: string[];
  instrumental?: boolean;
  notice?: string;
}
