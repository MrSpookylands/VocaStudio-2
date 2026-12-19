/**
 * Shared Steinberg VST3 identifiers and state-chunk contract for VocaStudio.
 * Must stay byte-for-byte synchronized with vst3-plugin/source/plugin_ids.h.
 */

export const VST3_PLUGIN_NAME = 'VocaStudio';
export const VST3_PLUGIN_VENDOR = 'VocaStudio';
export const VST3_PLUGIN_CATEGORY = 'Instrument|Synth';
export const VST3_BUNDLE_FILENAME = 'VocaStudio.vst3';
export const VST3_WIN_ZIP_FILENAME = 'VocaStudio-VST3-Windows-x64.zip';
export const VST3_SOURCE_ZIP_FILENAME = 'VocaStudio-VST3-Source.zip';

/**
 * 16-byte Steinberg FUID formatted as 32 uppercase hex chars (big-endian DWORDs).
 * C++: FUID(0x564F4341, 0x53545544, 0x494F5052, 0x4F433031)
 */
export const VST3_PROCESSOR_CLASS_ID = '564F434153545544494F50524F433031';

/**
 * C++: FUID(0x564F4341, 0x53545544, 0x494F4354, 0x524C3031)
 */
export const VST3_CONTROLLER_CLASS_ID = '564F434153545544494F4354524C3031';

/** Binary magic prefix for the VST3 Comp state chunk. */
export const VST3_STATE_MAGIC = 'VSP1';
export const VST3_STATE_FORMAT_VERSION = 1;

/** Standard Windows VST3 install location scanned by FL Studio & DAWs. */
export const VST3_WIN_INSTALL_PATH = 'C:\\Program Files\\Common Files\\VST3\\';

/** Max UTF-8 bytes allowed inside a VSP1 VST3 state chunk payload (8 MB). */
export const VST3_MAX_STATE_JSON_BYTES = 8 * 1024 * 1024;

export interface Vst3StateNote {
  lyric: string;
  phoneme: string;
  language: 'en' | 'jp';
  startBeat: number;
  durationBeats: number;
  midiPitch: number;
  velocity: number;
  isBreath: boolean;
  vibratoDepthCents: number;
  vibratoRateHz: number;
  vibratoOnsetRatio: number;
}

export interface Vst3StateLanePoint {
  beat: number;
  value: number;
}

export interface Vst3StateLane {
  paramKey: string;
  points: Vst3StateLanePoint[];
}

export interface Vst3StateParams {
  previewAudioEnabled: boolean;
  masterGain: number;
  transposeSemitones: number;
  tension: number;
  breathiness: number;
  mouthOpening: number;
  vibratoDepth: number;
  tempoSync: boolean;
  internalBpm: number;
  loopArrangement: boolean;
  loopBars: number;
}

export interface Vst3StatePayload {
  format: 'vocastudio-vst3-state';
  version: number;
  title: string;
  bpm: number;
  timeSignature: string;
  musicalKey: string;
  engine: string;
  voicebankName: string;
  notes: Vst3StateNote[];
  lanes: Vst3StateLane[];
  params: Vst3StateParams;
}

export interface Vst3ArtifactStatus {
  version: string;
  processorClassId: string;
  controllerClassId: string;
  bundleName: string;
  winBinaryReady: boolean;
  winBinaryFileName: string;
  winBinarySizeBytes: number | null;
  winBinarySha256: string | null;
  sourceKitReady: boolean;
  sourceKitFileName: string;
  githubRepo: string | null;
  githubReleaseUrl: string | null;
}
