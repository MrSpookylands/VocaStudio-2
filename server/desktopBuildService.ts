import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { DesktopUpdateManifest } from '../shared/updateTypes.ts';

export type DesktopBuildStatus = 'idle' | 'building' | 'ready' | 'error';

export interface DesktopBuildStage {
  index: number;
  label: string;
  done: boolean;
  active: boolean;
}

export interface DesktopBuildStateResponse {
  status: DesktopBuildStatus;
  stageIndex: number;
  stageLabel: string;
  progress: number;
  startedAt: string | null;
  completedAt: string | null;
  elapsedSec: number;
  fileName: string;
  fileSizeBytes: number | null;
  entryCount: number | null;
  patchFileName: string | null;
  patchSizeBytes: number | null;
  patchSha256: string | null;
  zipSha256: string | null;
  manifestReady: boolean;
  version: string;
  error: string | null;
  stages: DesktopBuildStage[];
}

interface BuildMetaFile {
  format?: string;
  version: string;
  electronVersion?: string;
  completedAt: string;
  fileSizeBytes: number;
  zipSha256?: string;
  patchSizeBytes?: number;
  patchSha256?: string;
  entryCount?: number;
  fileName: string;
}

const ZIP_FORMAT_TAG = 'win-zip-v3';
const ROOT_DIR = path.resolve(process.cwd());
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const WIN_UNPACKED_DIR = path.join(RELEASE_DIR, 'win-unpacked');
const ZIP_FILE_NAME = 'VocaStudio-Windows-x64.zip';
const ZIP_PATH = path.join(RELEASE_DIR, ZIP_FILE_NAME);
const ZIP_TMP_PATH = path.join(RELEASE_DIR, `${ZIP_FILE_NAME}.tmp`);
const PATCH_FILE_NAME = 'app.asar';
const PATCH_PATH = path.join(RELEASE_DIR, PATCH_FILE_NAME);
const PATCH_TMP_PATH = path.join(RELEASE_DIR, `${PATCH_FILE_NAME}.tmp`);
const MANIFEST_FILE_NAME = 'update-manifest.json';
const MANIFEST_PATH = path.join(RELEASE_DIR, MANIFEST_FILE_NAME);
const CHECKSUMS_FILE_NAME = 'SHA256SUMS.txt';
const CHECKSUMS_PATH = path.join(RELEASE_DIR, CHECKSUMS_FILE_NAME);
const META_PATH = path.join(RELEASE_DIR, 'desktop-build-meta.json');

const STAGE_LABELS = [
  'Preparing web interface bundle',
  'Compiling Windows desktop shell',
  'Packaging VocaStudio.exe runtime',
  'Compressing ready-to-run .zip archive',
] as const;

const STAGE_TIMEOUT_MS = 4 * 60 * 1000;

interface InternalState {
  status: DesktopBuildStatus;
  stageIndex: number;
  stageLabel: string;
  progress: number;
  startedAtMs: number | null;
  completedAtMs: number | null;
  fileSizeBytes: number | null;
  entryCount: number | null;
  patchSizeBytes: number | null;
  patchSha256: string | null;
  zipSha256: string | null;
  manifestReady: boolean;
  version: string;
  error: string | null;
}

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '1.7.8';
  } catch {
    return '1.7.8';
  }
}

function readInstalledElectronVersion(): string {
  try {
    const raw = fs.readFileSync(
      path.join(ROOT_DIR, 'node_modules', 'electron', 'package.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return '';
  }
}

function readLatestReleaseNotes(): string[] {
  try {
    const src = fs.readFileSync(
      path.join(ROOT_DIR, 'src', 'data', 'patchNotes.ts'),
      'utf-8'
    );
    const changesBlock = /changes:\s*\[([\s\S]*?)\]\s*,/.exec(src);
    if (!changesBlock) return [];
    const items: string[] = [];
    const strRegex = /'((?:\\'|[^'])*)'/g;
    let m: RegExpExecArray | null;
    while ((m = strRegex.exec(changesBlock[1])) !== null && items.length < 8) {
      items.push(m[1].replace(/\\'/g, "'"));
    }
    return items;
  } catch {
    return [];
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

const state: InternalState = {
  status: 'idle',
  stageIndex: -1,
  stageLabel: 'Ready to build Windows desktop app',
  progress: 0,
  startedAtMs: null,
  completedAtMs: null,
  fileSizeBytes: null,
  entryCount: null,
  patchSizeBytes: null,
  patchSha256: null,
  zipSha256: null,
  manifestReady: false,
  version: readPackageVersion(),
  error: null,
};

let activeBuildPromise: Promise<void> | null = null;

function buildWindowsReadme(version: string): string {
  return [
    `VocaStudio Windows Desktop v${version}`,
    '======================================',
    '',
    'HOW TO RUN (NO INSTALLATION NEEDED)',
    '1. Extract this entire zip folder to a permanent location',
    '   (for example: Documents\\VocaStudio or Desktop\\VocaStudio).',
    '2. Double-click "VocaStudio.exe" to launch the studio.',
    '   Note: Keep the other files and folders next to VocaStudio.exe.',
    '   If Windows SmartScreen appears for an unsigned indie app,',
    '   click "More info" -> "Run anyway".',
    '',
    'RUNNING SIDE-BY-SIDE WITH FL STUDIO & SYNTHESIZER V',
    'VocaStudio.exe is built to run cleanly alongside any DAW:',
    '- Opens zero localhost ports (no firewall prompts or port conflicts).',
    '- Uses shared-mode audio preview (does not lock ASIO drivers).',
    '- Saves and opens .vsp projects, .vstpreset files, and synth exports via native Windows dialogs.',
    '',
    'VST3 PLUGIN INTEGRATION (VocaStudio.vst3)',
    '1. Click "VST3" in the VocaStudio top bar.',
    '2. Export a Steinberg .vstpreset arrangement for your project.',
    '3. Copy VocaStudio.vst3 into C:\\Program Files\\Common Files\\VST3\\',
    '   and rescan plugins in FL Studio or your VST3 host.',
    '4. Load the .vstpreset in VocaStudio.vst3 to drive MIDI notes directly into',
    '   FL Studio instruments or Synthesizer V Studio Plugin.',
    '',
    'OTHER SUPPORTED WORKFLOWS',
    '- Standard MIDI (.mid) with lyrics & pitch bends, or clean .midi.',
    '- Synthesizer V (.svp), OpenUTAU (.ustx), Vocaloid 5-7 (.vpr),',
    '  and Vocaloid 4 / Piapro Studio (.vsqx).',
    '- Optional FL Studio 21.1+ Piano Roll .pyscript helper inside the VST3 tab.',
    '- Native .vsp project files (Ctrl+O to open, Ctrl+S to save).',
    '',
  ].join('\r\n');
}

function hydrateCachedBuild(): void {
  if (state.status === 'building') return;
  try {
    const stat = fs.statSync(ZIP_PATH);
    if (!stat.isFile() || stat.size <= 0) return;

    const currentVersion = readPackageVersion();
    state.version = currentVersion;

    let meta: BuildMetaFile | null = null;
    try {
      const raw = fs.readFileSync(META_PATH, 'utf-8');
      meta = JSON.parse(raw) as BuildMetaFile;
    } catch {
      meta = null;
    }

    if (!meta || meta.format !== ZIP_FORMAT_TAG) {
      return;
    }

    if (meta.version && meta.version !== currentVersion) {
      return;
    }

    state.status = 'ready';
    state.stageIndex = STAGE_LABELS.length;
    state.stageLabel = 'Windows package ready to download';
    state.progress = 100;
    state.fileSizeBytes = stat.size;
    state.entryCount = typeof meta.entryCount === 'number' ? meta.entryCount : null;
    state.patchSizeBytes =
      typeof meta.patchSizeBytes === 'number' ? meta.patchSizeBytes : null;
    state.patchSha256 =
      typeof meta.patchSha256 === 'string' ? meta.patchSha256 : null;
    state.zipSha256 = typeof meta.zipSha256 === 'string' ? meta.zipSha256 : null;
    state.manifestReady =
      fs.existsSync(MANIFEST_PATH) && fs.existsSync(PATCH_PATH);
    state.completedAtMs = meta.completedAt
      ? Date.parse(meta.completedAt)
      : stat.mtimeMs;
    state.error = null;
  } catch {
    // No cached zip exists yet
  }
}

function runFixedCommand(
  executable: string,
  args: string[],
  timeoutMs = STAGE_TIMEOUT_MS
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: ROOT_DIR,
      shell: false,
      env: { ...process.env, CI: 'true' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderrTail = '';
    const appendErr = (chunk: Buffer) => {
      const text = chunk.toString('utf-8');
      stderrTail = (stderrTail + text).slice(-1200);
    };

    child.stdout?.on('data', appendErr);
    child.stderr?.on('data', appendErr);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error('This packaging step timed out. Please retry.'));
        return;
      }
      if (code === 0) {
        resolve();
        return;
      }
      const cleanTail = stderrTail
        .replace(/\x1b\[[0-9;]*m/g, '')
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ');
      reject(
        new Error(
          cleanTail
            ? `Build step failed: ${cleanTail.slice(0, 260)}`
            : `Build step exited with code ${code ?? 'unknown'}.`
        )
      );
    });
  });
}

async function createZipWithPython(
  sourceDir: string,
  destinationZip: string
): Promise<number> {
  const pyScript = [
    'import datetime, json, os, sys, zipfile',
    'src = os.path.abspath(sys.argv[1])',
    'dst = os.path.abspath(sys.argv[2])',
    'folder_name = "VocaStudio-Windows-x64"',
    'def dos_date(ts):',
    '    dt = datetime.datetime.fromtimestamp(ts)',
    '    if dt.year < 1980:',
    '        return (1980, 1, 1, 0, 0, 0)',
    '    return (dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second - (dt.second % 2))',
    'now_dos = dos_date(os.path.getmtime(src))',
    'count = 0',
    'with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5, allowZip64=False) as zf:',
    '    root_info = zipfile.ZipInfo(folder_name + "/", date_time=now_dos)',
    '    root_info.create_system = 0',
    '    root_info.external_attr = 0x10',
    '    zf.writestr(root_info, b"")',
    '    count += 1',
    '    for root, dirs, files in os.walk(src):',
    '        dirs.sort()',
    '        files.sort()',
    '        for d in dirs:',
    '            full_dir = os.path.join(root, d)',
    '            rel_dir = os.path.relpath(full_dir, src).replace("\\\\", "/")',
    '            d_info = zipfile.ZipInfo(folder_name + "/" + rel_dir + "/", date_time=dos_date(os.path.getmtime(full_dir)))',
    '            d_info.create_system = 0',
    '            d_info.external_attr = 0x10',
    '            zf.writestr(d_info, b"")',
    '            count += 1',
    '        for f in files:',
    '            full_path = os.path.join(root, f)',
    '            rel_path = os.path.relpath(full_path, src).replace("\\\\", "/")',
    '            f_info = zipfile.ZipInfo(folder_name + "/" + rel_path, date_time=dos_date(os.path.getmtime(full_path)))',
    '            f_info.create_system = 0',
    '            f_info.compress_type = zipfile.ZIP_DEFLATED',
    '            f_info.external_attr = 0x20',
    '            with open(full_path, "rb") as fh:',
    '                zf.writestr(f_info, fh.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=5)',
    '            count += 1',
    'with zipfile.ZipFile(dst, "r") as check:',
    '    bad = check.testzip()',
    '    if bad is not None:',
    '        raise RuntimeError("Zip integrity check failed on " + bad)',
    '    names = check.namelist()',
    '    if folder_name + "/VocaStudio.exe" not in names:',
    '        raise RuntimeError("VocaStudio.exe missing from zip archive")',
    '    print(json.dumps({"entries": len(names)}))',
  ].join('\n');

  const count = await new Promise<number>((resolve, reject) => {
    const child = spawn('python3', ['-c', pyScript, sourceDir, destinationZip], {
      cwd: ROOT_DIR,
      shell: false,
      env: { ...process.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf-8');
    });
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf-8');
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, STAGE_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(
            stderr.trim().slice(0, 260) ||
              `Zip creation failed with exit code ${code ?? 'unknown'}.`
          )
        );
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim().split('\n').pop() || '{}') as {
          entries?: number;
        };
        resolve(typeof parsed.entries === 'number' ? parsed.entries : 0);
      } catch {
        resolve(0);
      }
    });
  });

  return count;
}

async function executeDesktopBuild(): Promise<void> {
  const version = readPackageVersion();
  const nodeBin = process.execPath;
  const viteCli = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const electronBuildScript = path.join(ROOT_DIR, 'scripts', 'build-electron.mjs');
  const electronBuilderCli = path.join(
    ROOT_DIR,
    'node_modules',
    'electron-builder',
    'cli.js'
  );

  try {
    state.status = 'building';
    state.version = version;
    state.error = null;
    state.startedAtMs = Date.now();
    state.completedAtMs = null;

    // Stage 1: Vite production bundle
    state.stageIndex = 0;
    state.stageLabel = STAGE_LABELS[0];
    state.progress = 12;
    await runFixedCommand(nodeBin, [viteCli, 'build']);

    // Stage 2: Electron main & preload bundle
    state.stageIndex = 1;
    state.stageLabel = STAGE_LABELS[1];
    state.progress = 32;
    await runFixedCommand(nodeBin, [electronBuildScript]);

    // Stage 3: Unpacked Windows x64 Electron executable
    state.stageIndex = 2;
    state.stageLabel = STAGE_LABELS[2];
    state.progress = 58;
    await fsp.mkdir(RELEASE_DIR, { recursive: true });
    await fsp.rm(WIN_UNPACKED_DIR, { recursive: true, force: true });
    await runFixedCommand(nodeBin, [
      electronBuilderCli,
      '--win',
      '--x64',
      '--dir',
    ]);

    const exePath = path.join(WIN_UNPACKED_DIR, 'VocaStudio.exe');
    const exeStat = await fsp.stat(exePath);
    if (!exeStat.isFile()) {
      throw new Error('Packaging finished without producing VocaStudio.exe.');
    }

    // Add FL Studio side-by-side quick-start README
    await fsp.writeFile(
      path.join(WIN_UNPACKED_DIR, 'README.txt'),
      buildWindowsReadme(version),
      'utf-8'
    );

    // Copy resources/app.asar out as a standalone ~1 MB in-app patch artifact
    const unpackedAsarPath = path.join(WIN_UNPACKED_DIR, 'resources', 'app.asar');
    await fsp.rm(PATCH_TMP_PATH, { force: true });
    await fsp.copyFile(unpackedAsarPath, PATCH_TMP_PATH);
    await fsp.rename(PATCH_TMP_PATH, PATCH_PATH);
    const patchStat = await fsp.stat(PATCH_PATH);
    const patchSha256 = await computeFileSha256(PATCH_PATH);

    // Stage 4: Windows-native zip compression + integrity check
    state.stageIndex = 3;
    state.stageLabel = STAGE_LABELS[3];
    state.progress = 84;
    await fsp.rm(ZIP_TMP_PATH, { force: true });
    const entryCount = await createZipWithPython(WIN_UNPACKED_DIR, ZIP_TMP_PATH);

    await fsp.rename(ZIP_TMP_PATH, ZIP_PATH);
    const zipStat = await fsp.stat(ZIP_PATH);
    const zipSha256 = await computeFileSha256(ZIP_PATH);
    await fsp.rm(WIN_UNPACKED_DIR, { recursive: true, force: true });

    const completedAtMs = Date.now();
    const completedIso = new Date(completedAtMs).toISOString();
    const electronVersion = readInstalledElectronVersion();
    const releaseNotes = readLatestReleaseNotes();

    const manifest: DesktopUpdateManifest = {
      version,
      electronVersion,
      releasedAt: completedIso,
      releaseNotes,
      patch: {
        fileName: PATCH_FILE_NAME,
        sizeBytes: patchStat.size,
        sha256: patchSha256,
        url: '/api/desktop-update/patch',
      },
      fullZip: {
        fileName: ZIP_FILE_NAME,
        sizeBytes: zipStat.size,
        sha256: zipSha256,
        url: '/api/desktop-build/download',
      },
    };
    const manifestTmp = `${MANIFEST_PATH}.tmp`;
    await fsp.writeFile(manifestTmp, JSON.stringify(manifest, null, 2), 'utf-8');
    await fsp.rename(manifestTmp, MANIFEST_PATH);

    const checksumsText = [
      `${patchSha256}  ${PATCH_FILE_NAME}`,
      `${zipSha256}  ${ZIP_FILE_NAME}`,
      '',
    ].join('\n');
    await fsp.writeFile(CHECKSUMS_PATH, checksumsText, 'utf-8');

    const meta: BuildMetaFile = {
      format: ZIP_FORMAT_TAG,
      version,
      electronVersion,
      completedAt: completedIso,
      fileSizeBytes: zipStat.size,
      zipSha256,
      patchSizeBytes: patchStat.size,
      patchSha256,
      entryCount,
      fileName: ZIP_FILE_NAME,
    };
    await fsp.writeFile(META_PATH, JSON.stringify(meta, null, 2), 'utf-8');

    state.status = 'ready';
    state.stageIndex = STAGE_LABELS.length;
    state.stageLabel = 'Windows package ready to download';
    state.progress = 100;
    state.completedAtMs = completedAtMs;
    state.fileSizeBytes = zipStat.size;
    state.entryCount = entryCount;
    state.patchSizeBytes = patchStat.size;
    state.patchSha256 = patchSha256;
    state.zipSha256 = zipSha256;
    state.manifestReady = true;
    state.error = null;
  } catch (err) {
    await fsp.rm(ZIP_TMP_PATH, { force: true }).catch(() => {});
    await fsp.rm(PATCH_TMP_PATH, { force: true }).catch(() => {});
    state.status = 'error';
    state.error =
      err instanceof Error
        ? err.message
        : 'Unable to package VocaStudio for Windows right now.';
    state.stageLabel = 'Build failed';
  } finally {
    activeBuildPromise = null;
  }
}

export function getDesktopBuildStatus(): DesktopBuildStateResponse {
  hydrateCachedBuild();
  const now = Date.now();
  const elapsedSec =
    state.startedAtMs === null
      ? 0
      : Math.max(
          0,
          Math.round(
            ((state.completedAtMs ?? now) - state.startedAtMs) / 1000
          )
        );

  const stages: DesktopBuildStage[] = STAGE_LABELS.map((label, idx) => ({
    index: idx,
    label,
    done:
      state.status === 'ready' ||
      (state.status === 'building' && idx < state.stageIndex),
    active: state.status === 'building' && idx === state.stageIndex,
  }));

  return {
    status: state.status,
    stageIndex: state.stageIndex,
    stageLabel: state.stageLabel,
    progress: state.progress,
    startedAt: state.startedAtMs ? new Date(state.startedAtMs).toISOString() : null,
    completedAt: state.completedAtMs
      ? new Date(state.completedAtMs).toISOString()
      : null,
    elapsedSec,
    fileName: ZIP_FILE_NAME,
    fileSizeBytes: state.fileSizeBytes,
    entryCount: state.entryCount,
    patchFileName: state.manifestReady ? PATCH_FILE_NAME : null,
    patchSizeBytes: state.patchSizeBytes,
    patchSha256: state.patchSha256,
    zipSha256: state.zipSha256,
    manifestReady: state.manifestReady,
    version: state.version,
    error: state.error,
    stages,
  };
}

export function startDesktopBuild(force = false): DesktopBuildStateResponse {
  hydrateCachedBuild();

  if (state.status === 'building' && activeBuildPromise) {
    return getDesktopBuildStatus();
  }

  if (state.status === 'ready' && !force) {
    return getDesktopBuildStatus();
  }

  state.status = 'building';
  state.stageIndex = 0;
  state.stageLabel = STAGE_LABELS[0];
  state.progress = 8;
  state.startedAtMs = Date.now();
  state.completedAtMs = null;
  state.error = null;

  activeBuildPromise = executeDesktopBuild();
  return getDesktopBuildStatus();
}

export function resolveReadyDesktopZipPath(): {
  filePath: string;
  fileName: string;
  sizeBytes: number;
} | null {
  hydrateCachedBuild();
  if (state.status !== 'ready') {
    return null;
  }
  const resolved = path.resolve(ZIP_PATH);
  const safeRoot = path.resolve(RELEASE_DIR) + path.sep;
  if (!resolved.startsWith(safeRoot)) {
    return null;
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0) {
      return null;
    }
    return {
      filePath: resolved,
      fileName: ZIP_FILE_NAME,
      sizeBytes: stat.size,
    };
  } catch {
    return null;
  }
}

export function getDesktopUpdateManifest(): DesktopUpdateManifest | null {
  hydrateCachedBuild();
  if (state.status !== 'ready') return null;
  try {
    const raw = fs.readFileSync(MANIFEST_PATH, 'utf-8');
    return JSON.parse(raw) as DesktopUpdateManifest;
  } catch {
    return null;
  }
}

export function resolveReadyPatchAsarPath(): {
  filePath: string;
  fileName: string;
  sizeBytes: number;
} | null {
  hydrateCachedBuild();
  if (state.status !== 'ready') return null;
  const resolved = path.resolve(PATCH_PATH);
  const safeRoot = path.resolve(RELEASE_DIR) + path.sep;
  if (!resolved.startsWith(safeRoot)) return null;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0) return null;
    return {
      filePath: resolved,
      fileName: PATCH_FILE_NAME,
      sizeBytes: stat.size,
    };
  } catch {
    return null;
  }
}

export function resolveReadyChecksumsPath(): {
  filePath: string;
  fileName: string;
} | null {
  hydrateCachedBuild();
  if (state.status !== 'ready') return null;
  const resolved = path.resolve(CHECKSUMS_PATH);
  const safeRoot = path.resolve(RELEASE_DIR) + path.sep;
  if (!resolved.startsWith(safeRoot)) return null;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size <= 0) return null;
    return { filePath: resolved, fileName: CHECKSUMS_FILE_NAME };
  } catch {
    return null;
  }
}
