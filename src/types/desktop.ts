import type {
  DesktopUpdaterSettings,
  DesktopUpdateStateSnapshot,
} from '../../shared/updateTypes';

export interface FileDialogFilter {
  name: string;
  extensions: string[];
}

export type DesktopMenuCommand =
  | 'new-project'
  | 'open-project'
  | 'save-project'
  | 'save-project-as'
  | 'import-midi'
  | 'open-export'
  | 'open-vst3'
  | 'open-presets'
  | 'undo'
  | 'redo'
  | 'toggle-eco'
  | 'zoom-in'
  | 'zoom-out'
  | 'tab-tuning'
  | 'tab-inspector'
  | 'tab-song-import'
  | 'tab-desktop-app'
  | 'tab-patch-notes';

export interface DesktopSaveDialogRequest {
  title?: string;
  defaultFileName: string;
  filters: FileDialogFilter[];
  data: Uint8Array | string;
  kind?: 'project' | 'export';
}

export interface DesktopSaveDialogResult {
  canceled: boolean;
  filePath?: string;
}

export interface DesktopOpenDialogRequest {
  title?: string;
  filters: FileDialogFilter[];
  mode: 'project' | 'midi' | 'song-import';
}

export interface DesktopOpenDialogResult {
  canceled: boolean;
  filePath?: string;
  fileName?: string;
  data?: Uint8Array;
}

export interface DesktopOpenedProjectPayload {
  filePath: string;
  fileName: string;
  content: string;
}

export interface StemSeparatorSettings {
  tool: 'auto' | 'demucs' | 'audio-separator' | 'custom';
  customPath: string;
  model: string;
  device: 'auto' | 'cpu' | 'cuda';
}

export interface StemSeparatorStatus {
  available: boolean;
  activeTool: 'demucs' | 'audio-separator' | 'custom' | null;
  activeExecutable: string | null;
  demucsPath: string | null;
  audioSeparatorPath: string | null;
  ffmpegPath: string | null;
  cudaAvailable: boolean;
  settings: StemSeparatorSettings;
  message: string;
}

export interface StemSeparatorProgressEvent {
  jobId: string;
  stage: string;
  pct: number;
  detail?: string;
}

export interface VocaStudioDesktopAPI {
  isDesktop: boolean;
  platform: string;
  appVersion: string;
  resolveSongLink: (params: {
    url?: string;
    query?: string;
    title?: string;
    artist?: string;
  }) => Promise<unknown>;
  fetchSongAudio: (
    url: string
  ) => Promise<{ contentType: string; data: Uint8Array }>;
  saveFileDialog: (
    request: DesktopSaveDialogRequest
  ) => Promise<DesktopSaveDialogResult>;
  writeProjectFile: (
    filePath: string,
    content: string
  ) => Promise<{ ok: boolean; filePath: string }>;
  openFileDialog: (
    request: DesktopOpenDialogRequest
  ) => Promise<DesktopOpenDialogResult>;
  consumePendingOpenProject: () => Promise<DesktopOpenedProjectPayload | null>;
  getUpdaterState: () => Promise<DesktopUpdateStateSnapshot>;
  checkForUpdates: (silent?: boolean) => Promise<DesktopUpdateStateSnapshot>;
  downloadUpdate: () => Promise<DesktopUpdateStateSnapshot>;
  cancelUpdateDownload: () => Promise<DesktopUpdateStateSnapshot>;
  installUpdateAndRestart: () => Promise<{ ok: boolean; error?: string }>;
  openUpdateLog?: () => Promise<{ ok: boolean; error?: string }>;
  openUpdatesFolder?: () => Promise<{ ok: boolean; error?: string }>;
  saveUpdaterSettings: (
    patch: Partial<Pick<DesktopUpdaterSettings, 'webBaseUrl' | 'githubRepo' | 'autoCheckOnLaunch'>>
  ) => Promise<DesktopUpdateStateSnapshot>;
  skipUpdateVersion: (version: string | null) => Promise<DesktopUpdateStateSnapshot>;
  getStemSeparatorStatus?: () => Promise<StemSeparatorStatus>;
  saveStemSeparatorSettings?: (
    patch: Partial<StemSeparatorSettings>
  ) => Promise<StemSeparatorStatus>;
  pickStemSeparatorExecutable?: () => Promise<{ canceled: boolean; filePath?: string }>;
  runStemSeparator?: (request: {
    jobId: string;
    fileName: string;
    audioBytes: Uint8Array;
  }) => Promise<
    | { ok: true; wavBytes: Uint8Array; toolUsed: string }
    | { ok: false; error: string }
  >;
  cancelStemSeparator?: (jobId?: string) => Promise<{ canceled: boolean }>;
  onStemSeparatorProgress?: (cb: (event: StemSeparatorProgressEvent) => void) => () => void;
  onUpdaterStateChanged: (cb: (state: DesktopUpdateStateSnapshot) => void) => () => void;
  onMenuCommand: (cb: (command: DesktopMenuCommand) => void) => () => void;
  onOpenProjectFromOS: (
    cb: (payload: DesktopOpenedProjectPayload) => void
  ) => () => void;
}

declare global {
  interface Window {
    vocastudioDesktop?: VocaStudioDesktopAPI;
  }
}
