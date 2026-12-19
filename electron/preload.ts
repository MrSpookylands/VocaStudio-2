import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('vocastudioDesktop', {
  isDesktop: true,
  platform: process.platform,
  appVersion: process.env.npm_package_version || '1.7.0',
  resolveSongLink: (params: {
    url?: string;
    query?: string;
    title?: string;
    artist?: string;
  }) => ipcRenderer.invoke('vocastudio:song-resolve', params),
  fetchSongAudio: (url: string) =>
    ipcRenderer.invoke('vocastudio:song-fetch-audio', url),
  saveFileDialog: (request: unknown) =>
    ipcRenderer.invoke('vocastudio:save-file-dialog', request),
  writeProjectFile: (filePath: string, content: string) =>
    ipcRenderer.invoke('vocastudio:write-project-file', filePath, content),
  openFileDialog: (request: unknown) =>
    ipcRenderer.invoke('vocastudio:open-file-dialog', request),
  consumePendingOpenProject: () =>
    ipcRenderer.invoke('vocastudio:consume-pending-open-project'),
  getFlServerStatus: () => ipcRenderer.invoke('vocastudio:fl-server-status'),
  startFlServer: () => ipcRenderer.invoke('vocastudio:fl-server-start'),
  stopFlServer: () => ipcRenderer.invoke('vocastudio:fl-server-stop'),
  getUpdaterState: () => ipcRenderer.invoke('vocastudio:updater-get-state'),
  checkForUpdates: (silent?: boolean) =>
    ipcRenderer.invoke('vocastudio:updater-check', Boolean(silent)),
  downloadUpdate: () => ipcRenderer.invoke('vocastudio:updater-download'),
  cancelUpdateDownload: () => ipcRenderer.invoke('vocastudio:updater-cancel'),
  installUpdateAndRestart: () => ipcRenderer.invoke('vocastudio:updater-install'),
  saveUpdaterSettings: (patch: unknown) =>
    ipcRenderer.invoke('vocastudio:updater-save-settings', patch),
  skipUpdateVersion: (version: string | null) =>
    ipcRenderer.invoke('vocastudio:updater-skip-version', version),
  onUpdaterStateChanged: (cb: (state: unknown) => void) => {
    const handler = (_event: IpcRendererEvent, state: unknown) => cb(state);
    ipcRenderer.on('vocastudio:updater-state-changed', handler);
    return () =>
      ipcRenderer.removeListener('vocastudio:updater-state-changed', handler);
  },
  onMenuCommand: (cb: (command: string) => void) => {
    const handler = (_event: IpcRendererEvent, command: string) => cb(command);
    ipcRenderer.on('vocastudio:menu-command', handler);
    return () => ipcRenderer.removeListener('vocastudio:menu-command', handler);
  },
  onOpenProjectFromOS: (
    cb: (payload: { filePath: string; fileName: string; content: string }) => void
  ) => {
    const handler = (
      _event: IpcRendererEvent,
      payload: { filePath: string; fileName: string; content: string }
    ) => cb(payload);
    ipcRenderer.on('vocastudio:open-project-from-os', handler);
    return () =>
      ipcRenderer.removeListener('vocastudio:open-project-from-os', handler);
  },
});
