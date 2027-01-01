import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  resolveSongLinkOrQuery,
  safeFetchBinary,
} from '../shared/songLinkService';
import { DesktopUpdaterService } from './updaterService';
import {
  StemSeparatorService,
  type StemSeparatorSettings,
} from './stemSeparatorService';

interface WindowBoundsState {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

const APP_ID = 'com.vocastudio.desktop';
const MAX_OPEN_FILE_BYTES = 60 * 1024 * 1024; // 60 MB audio/project safety cap
const ALLOWED_OPEN_EXTS: Record<'project' | 'midi' | 'song-import', Set<string>> = {
  project: new Set(['.vsp', '.json']),
  midi: new Set(['.mid', '.midi']),
  'song-import': new Set([
    '.mp3',
    '.wav',
    '.ogg',
    '.flac',
    '.m4a',
    '.aac',
    '.webm',
    '.lrc',
    '.txt',
  ]),
};
const ALLOWED_SAVE_EXTS = new Set([
  '.vsp',
  '.svp',
  '.ustx',
  '.vpr',
  '.vsqx',
  '.mid',
  '.midi',
  '.pyscript',
  '.vstpreset',
  '.zip',
]);

let mainWindow: BrowserWindow | null = null;
let lastProjectDir = '';
let lastExportDir = '';
let pendingOpenProjectPath: string | null = extractVspArg(process.argv);
const authorizedProjectPaths = new Set<string>();
const desktopUpdater = new DesktopUpdaterService(() => mainWindow);
const stemSeparator = new StemSeparatorService(() => mainWindow);

function extractVspArg(argv: string[]): string | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (arg.toLowerCase().endsWith('.vsp')) {
      return path.resolve(arg);
    }
  }
  return null;
}

function getDevServerUrl(): string | null {
  const url = process.env.VITE_DEV_SERVER_URL;
  return url && url.trim() ? url.trim() : null;
}

function validateIpcSender(event: IpcMainInvokeEvent): void {
  const frameUrl = event.senderFrame?.url || '';
  const devUrl = getDevServerUrl();
  if (devUrl) {
    const devOrigin = new URL(devUrl).origin;
    if (frameUrl.startsWith(devOrigin)) {
      return;
    }
  }
  if (frameUrl.startsWith('file://')) {
    return;
  }
  throw new Error('Unauthorized IPC sender origin.');
}

async function readWindowState(): Promise<WindowBoundsState> {
  const stateFile = path.join(app.getPath('userData'), 'window-state.json');
  try {
    const raw = await fs.readFile(stateFile, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<WindowBoundsState>;
    return {
      width:
        typeof parsed.width === 'number' && parsed.width >= 900
          ? parsed.width
          : 1440,
      height:
        typeof parsed.height === 'number' && parsed.height >= 640
          ? parsed.height
          : 900,
      x: typeof parsed.x === 'number' ? parsed.x : undefined,
      y: typeof parsed.y === 'number' ? parsed.y : undefined,
      isMaximized: Boolean(parsed.isMaximized),
    };
  } catch {
    return { width: 1440, height: 900 };
  }
}

async function saveWindowState(win: BrowserWindow): Promise<void> {
  const stateFile = path.join(app.getPath('userData'), 'window-state.json');
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    const payload: WindowBoundsState = {
      width: bounds.width,
      height: bounds.height,
      x: bounds.x,
      y: bounds.y,
      isMaximized,
    };
    await fs.writeFile(stateFile, JSON.stringify(payload, null, 2), 'utf-8');
  } catch {
    // Ignore window state persistence errors
  }
}

function sendMenuCommand(command: string): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('vocastudio:menu-command', command);
  }
}

async function readAuthorizedVspPayload(
  filePath: string
): Promise<{ filePath: string; fileName: string; content: string } | null> {
  try {
    const resolved = path.resolve(filePath);
    if (!resolved.toLowerCase().endsWith('.vsp')) return null;
    const stat = await fs.stat(resolved);
    if (!stat.isFile() || stat.size > MAX_OPEN_FILE_BYTES) return null;
    const content = await fs.readFile(resolved, 'utf-8');
    authorizedProjectPaths.add(resolved);
    lastProjectDir = path.dirname(resolved);
    return {
      filePath: resolved,
      fileName: path.basename(resolved),
      content,
    };
  } catch {
    return null;
  }
}

function buildAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: '&File',
      submenu: [
        {
          label: 'New Arrangement',
          accelerator: 'CmdOrCtrl+N',
          click: () => sendMenuCommand('new-project'),
        },
        {
          label: 'Open Project (.vsp)...',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuCommand('open-project'),
        },
        { type: 'separator' },
        {
          label: 'Save Project',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendMenuCommand('save-project'),
        },
        {
          label: 'Save Project As...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => sendMenuCommand('save-project-as'),
        },
        { type: 'separator' },
        {
          label: 'Import Standard MIDI (.mid)...',
          accelerator: 'CmdOrCtrl+I',
          click: () => sendMenuCommand('import-midi'),
        },
        {
          label: 'Export Vocal / Synth Project...',
          accelerator: 'CmdOrCtrl+E',
          click: () => sendMenuCommand('open-export'),
        },
        {
          label: 'VST3 Plugin...',
          click: () => sendMenuCommand('open-vst3'),
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        {
          label: 'Undo Arrangement',
          accelerator: 'CmdOrCtrl+Z',
          click: () => sendMenuCommand('undo'),
        },
        {
          label: 'Redo Arrangement',
          accelerator: 'CmdOrCtrl+Y',
          click: () => sendMenuCommand('redo'),
        },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '&Studio',
      submenu: [
        {
          label: 'Starter Presets...',
          click: () => sendMenuCommand('open-presets'),
        },
        {
          label: 'Tuning Guide',
          click: () => sendMenuCommand('tab-tuning'),
        },
        {
          label: 'Note Inspector',
          click: () => sendMenuCommand('tab-inspector'),
        },
        {
          label: 'Song Import & YIN Pitch Tracker',
          click: () => sendMenuCommand('tab-song-import'),
        },
      ],
    },
    {
      label: '&View',
      submenu: [
        {
          label: 'Toggle Eco Mode',
          click: () => sendMenuCommand('toggle-eco'),
        },
        { type: 'separator' },
        {
          label: 'Zoom In Timeline',
          accelerator: 'CmdOrCtrl+=',
          click: () => sendMenuCommand('zoom-in'),
        },
        {
          label: 'Zoom Out Timeline',
          accelerator: 'CmdOrCtrl+-',
          click: () => sendMenuCommand('zoom-out'),
        },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools', accelerator: 'F12' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'Patch Notes',
          click: () => sendMenuCommand('tab-patch-notes'),
        },
        {
          label: 'About VocaStudio',
          click: () => {
            if (!mainWindow) return;
            void dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: 'About VocaStudio',
              message: `VocaStudio Desktop v${app.getVersion()}`,
              detail:
                'Vocal synthesizer phrasing, melody curve, and tuning studio for Synthesizer V, OpenUTAU, Vocaloid 4–7, Piapro Studio, and FL Studio.',
            });
          },
        },
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow(): Promise<void> {
  const state = await readWindowState();
  const iconPath = path.join(__dirname, '../electron/resources/icon.png');

  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0B0E14',
    title: 'VocaStudio — Vocal Synthesizer Phrasing & Tuning Studio',
    icon: iconPath,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  if (state.isMaximized) {
    mainWindow.maximize();
  }

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.on('close', () => {
    if (mainWindow) {
      void saveWindowState(mainWindow);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        void shell.openExternal(parsed.toString());
      }
    } catch {
      // Ignore invalid external URL
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const devUrl = getDevServerUrl();
    if (devUrl && targetUrl.startsWith(new URL(devUrl).origin)) {
      return;
    }
    if (targetUrl.startsWith('file://')) {
      return;
    }
    event.preventDefault();
  });

  const devUrl = getDevServerUrl();
  if (devUrl) {
    await mainWindow.loadURL(devUrl);
  } else {
    const indexHtml = path.join(__dirname, '../dist/index.html');
    await mainWindow.loadFile(indexHtml);
  }
}

function registerIpcHandlers(): void {
  // Uses Chromium's BoringSSL TLS stack + HTTP/2 framing instead of Node's undici
  // so residential users are not fingerprinted/blocked by lyric sites. Cookie-free.
  const desktopFetch: typeof fetch = (input, init) => {
    const reqInit: RequestInit & { bypassCustomProtocolHandlers?: boolean } = {
      ...init,
      credentials: 'omit',
      bypassCustomProtocolHandlers: true,
    };
    return net.fetch(
      typeof input === 'string' || input instanceof URL ? input.toString() : input.url,
      reqInit
    );
  };

  ipcMain.handle(
    'vocastudio:song-resolve',
    async (
      event,
      params: { url?: string; query?: string; title?: string; artist?: string }
    ) => {
      validateIpcSender(event);
      return await resolveSongLinkOrQuery(params || {}, {
        customFetch: desktopFetch,
        runtime: 'desktop',
      });
    }
  );

  ipcMain.handle(
    'vocastudio:song-fetch-audio',
    async (event, rawUrl: string) => {
      validateIpcSender(event);
      if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        throw new Error('Missing audio stream URL.');
      }
      const fetched = await safeFetchBinary(rawUrl, undefined, desktopFetch);
      return {
        contentType: fetched.contentType,
        data: new Uint8Array(fetched.data),
      };
    }
  );

  ipcMain.handle(
    'vocastudio:save-file-dialog',
    async (
      event,
      req: {
        title?: string;
        defaultFileName: string;
        filters: Array<{ name: string; extensions: string[] }>;
        data: Uint8Array | string;
        kind?: 'project' | 'export';
      }
    ) => {
      validateIpcSender(event);
      const safeName = path.basename(req.defaultFileName || 'vocastudio-output');
      const baseDir =
        req.kind === 'project'
          ? lastProjectDir || app.getPath('documents')
          : lastExportDir || app.getPath('documents');

      const saveOptions = {
        title: req.title || 'Save File',
        defaultPath: path.join(baseDir, safeName),
        filters: req.filters,
      };
      const result = mainWindow
        ? await dialog.showSaveDialog(mainWindow, saveOptions)
        : await dialog.showSaveDialog(saveOptions);

      if (result.canceled || !result.filePath) {
        return { canceled: true };
      }

      const resolved = path.resolve(result.filePath);
      const ext = path.extname(resolved).toLowerCase();
      if (!ALLOWED_SAVE_EXTS.has(ext)) {
        throw new Error(`Unsupported save file extension "${ext || 'none'}".`);
      }

      if (typeof req.data === 'string') {
        await fs.writeFile(resolved, req.data, 'utf-8');
      } else {
        await fs.writeFile(resolved, Buffer.from(req.data));
      }

      if (req.kind === 'project' || ext === '.vsp') {
        lastProjectDir = path.dirname(resolved);
        authorizedProjectPaths.add(resolved);
      } else {
        lastExportDir = path.dirname(resolved);
      }

      return { canceled: false, filePath: resolved };
    }
  );

  ipcMain.handle(
    'vocastudio:write-project-file',
    async (event, filePath: string, content: string) => {
      validateIpcSender(event);
      const resolved = path.resolve(filePath);
      if (
        !resolved.toLowerCase().endsWith('.vsp') ||
        !authorizedProjectPaths.has(resolved)
      ) {
        throw new Error('Target project path is not authorized for direct overwrite.');
      }
      await fs.writeFile(resolved, content, 'utf-8');
      return { ok: true, filePath: resolved };
    }
  );

  ipcMain.handle(
    'vocastudio:open-file-dialog',
    async (
      event,
      req: {
        title?: string;
        filters: Array<{ name: string; extensions: string[] }>;
        mode: 'project' | 'midi' | 'song-import';
      }
    ) => {
      validateIpcSender(event);
      const allowedSet = ALLOWED_OPEN_EXTS[req.mode];
      if (!allowedSet) {
        throw new Error('Unsupported open dialog mode.');
      }

      const openOptions = {
        title: req.title || 'Open File',
        defaultPath: lastProjectDir || app.getPath('documents'),
        properties: ['openFile'] as Array<'openFile'>,
        filters: req.filters,
      };
      const result = mainWindow
        ? await dialog.showOpenDialog(mainWindow, openOptions)
        : await dialog.showOpenDialog(openOptions);

      if (result.canceled || result.filePaths.length === 0) {
        return { canceled: true };
      }

      const resolved = path.resolve(result.filePaths[0]);
      const ext = path.extname(resolved).toLowerCase();
      if (!allowedSet.has(ext)) {
        throw new Error(`Unsupported file extension "${ext}".`);
      }

      const stat = await fs.stat(resolved);
      if (!stat.isFile() || stat.size > MAX_OPEN_FILE_BYTES) {
        throw new Error('Selected file exceeds the 60 MB safety limit.');
      }

      const raw = await fs.readFile(resolved);
      if (req.mode === 'project' && ext === '.vsp') {
        lastProjectDir = path.dirname(resolved);
        authorizedProjectPaths.add(resolved);
      }

      return {
        canceled: false,
        filePath: resolved,
        fileName: path.basename(resolved),
        data: new Uint8Array(raw),
      };
    }
  );

  ipcMain.handle('vocastudio:consume-pending-open-project', async (event) => {
    validateIpcSender(event);
    const pending = pendingOpenProjectPath;
    pendingOpenProjectPath = null;
    if (!pending) return null;
    return await readAuthorizedVspPayload(pending);
  });

  ipcMain.handle('vocastudio:updater-get-state', (event) => {
    validateIpcSender(event);
    return desktopUpdater.getState();
  });

  ipcMain.handle('vocastudio:updater-check', async (event, silent: boolean) => {
    validateIpcSender(event);
    return await desktopUpdater.checkForUpdates(Boolean(silent));
  });

  ipcMain.handle('vocastudio:updater-download', async (event) => {
    validateIpcSender(event);
    return await desktopUpdater.downloadUpdate();
  });

  ipcMain.handle('vocastudio:updater-cancel', (event) => {
    validateIpcSender(event);
    return desktopUpdater.cancelDownload();
  });

  ipcMain.handle('vocastudio:updater-install', async (event) => {
    validateIpcSender(event);
    return await desktopUpdater.installAndRestart();
  });

  ipcMain.handle('vocastudio:updater-open-log', async (event) => {
    validateIpcSender(event);
    return await desktopUpdater.openUpdateLog();
  });

  ipcMain.handle('vocastudio:updater-open-folder', async (event) => {
    validateIpcSender(event);
    return await desktopUpdater.openUpdatesFolder();
  });

  ipcMain.handle(
    'vocastudio:updater-save-settings',
    async (
      event,
      patch: { webBaseUrl?: string; githubRepo?: string; autoCheckOnLaunch?: boolean }
    ) => {
      validateIpcSender(event);
      return await desktopUpdater.saveSettings(patch || {});
    }
  );

  ipcMain.handle(
    'vocastudio:updater-skip-version',
    async (event, version: string | null) => {
      validateIpcSender(event);
      return await desktopUpdater.skipVersion(
        typeof version === 'string' && version.trim() ? version.trim() : null
      );
    }
  );

  ipcMain.handle('vocastudio:separator-status', async (event) => {
    validateIpcSender(event);
    return await stemSeparator.getStatus();
  });

  ipcMain.handle(
    'vocastudio:separator-save-settings',
    async (event, patch: Partial<StemSeparatorSettings>) => {
      validateIpcSender(event);
      return await stemSeparator.saveSettings(patch || {});
    }
  );

  ipcMain.handle('vocastudio:separator-pick-exe', async (event) => {
    validateIpcSender(event);
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const filters =
      process.platform === 'win32'
        ? [{ name: 'Executable / Script', extensions: ['exe', 'cmd', 'bat', 'py'] }]
        : [{ name: 'All Files', extensions: ['*'] }];
    const dialogOpts: Electron.OpenDialogOptions = {
      title: 'Select Local Stem Separator CLI Executable',
      properties: ['openFile'],
      filters,
    };
    const res = parent
      ? await dialog.showOpenDialog(parent, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts);
    if (res.canceled || res.filePaths.length === 0) {
      return { canceled: true };
    }
    return { canceled: false, filePath: res.filePaths[0] };
  });

  ipcMain.handle(
    'vocastudio:separator-run',
    async (
      event,
      request: { jobId: string; fileName: string; audioBytes: Uint8Array }
    ) => {
      validateIpcSender(event);
      const safeJobId =
        typeof request?.jobId === 'string' && request.jobId.trim()
          ? request.jobId.trim()
          : stemSeparator.createJobId();
      const rawBytes =
        request?.audioBytes instanceof Uint8Array
          ? request.audioBytes
          : new Uint8Array(request?.audioBytes || []);
      return await stemSeparator.separateAudioBytes({
        jobId: safeJobId,
        fileName: typeof request?.fileName === 'string' ? request.fileName : 'input.wav',
        audioBytes: rawBytes,
      });
    }
  );

  ipcMain.handle('vocastudio:separator-cancel', (event, jobId?: string) => {
    validateIpcSender(event);
    return stemSeparator.cancelJob(typeof jobId === 'string' ? jobId : undefined);
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', async (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
      const vspPath = extractVspArg(argv);
      if (vspPath) {
        const payload = await readAuthorizedVspPayload(vspPath);
        if (payload && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('vocastudio:open-project-from-os', payload);
        }
      }
    }
  });

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId(APP_ID);
    }
    buildAppMenu();
    registerIpcHandlers();
    await createMainWindow();
    void desktopUpdater.init();
  });

  app.on('window-all-closed', () => {
    stemSeparator.cancelJob();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
}
