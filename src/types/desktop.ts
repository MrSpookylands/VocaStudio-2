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
  | 'open-fl-bridge'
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
  getFlServerStatus: () => Promise<FlLocalServerStatus>;
  startFlServer: () => Promise<FlLocalServerStatus>;
  stopFlServer: () => Promise<FlLocalServerStatus>;
  getUpdaterState: () => Promise<DesktopUpdateStateSnapshot>;
  checkForUpdates: (silent?: boolean) => Promise<DesktopUpdateStateSnapshot>;
  downloadUpdate: () => Promise<DesktopUpdateStateSnapshot>;
  cancelUpdateDownload: () => Promise<DesktopUpdateStateSnapshot>;
  installUpdateAndRestart: () => Promise<{ ok: boolean; error?: string }>;
  saveUpdaterSettings: (
    patch: Partial<Pick<DesktopUpdaterSettings, 'webBaseUrl' | 'githubRepo' | 'autoCheckOnLaunch'>>
  ) => Promise<DesktopUpdateStateSnapshot>;
  skipUpdateVersion: (version: string | null) => Promise<DesktopUpdateStateSnapshot>;
  onUpdaterStateChanged: (cb: (state: DesktopUpdateStateSnapshot) => void) => () => void;
  onMenuCommand: (cb: (command: DesktopMenuCommand) => void) => () => void;
  onOpenProjectFromOS: (
    cb: (payload: DesktopOpenedProjectPayload) => void
  ) => () => void;
}

export interface FlLocalServerStatus {
  running: boolean;
  url: string | null;
  port: number | null;
  error?: string;
}

declare global {
  interface Window {
    vocastudioDesktop?: VocaStudioDesktopAPI;
  }
}
