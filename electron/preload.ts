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
