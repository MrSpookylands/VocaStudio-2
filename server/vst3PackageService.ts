import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {
  VST3_BUNDLE_FILENAME,
  VST3_CONTROLLER_CLASS_ID,
  VST3_PROCESSOR_CLASS_ID,
  VST3_SOURCE_ZIP_FILENAME,
  VST3_WIN_ZIP_FILENAME,
  type Vst3ArtifactStatus,
} from '../shared/vst3Constants.ts';

const ROOT_DIR = path.resolve(process.cwd());
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const VST3_PLUGIN_DIR = path.join(ROOT_DIR, 'vst3-plugin');
const WIN_VST3_ZIP_PATH = path.join(RELEASE_DIR, VST3_WIN_ZIP_FILENAME);
const SOURCE_ZIP_PATH = path.join(RELEASE_DIR, VST3_SOURCE_ZIP_FILENAME);
const SOURCE_ZIP_TMP_PATH = path.join(RELEASE_DIR, `${VST3_SOURCE_ZIP_FILENAME}.tmp`);

let pendingSourceZipPromise: Promise<{ filePath: string; fileName: string; sizeBytes: number }> | null = null;
let cachedWinZipMeta: { mtimeMs: number; sizeBytes: number; sha256: string } | null = null;

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { version?: string };
    return typeof parsed.version === 'string' && parsed.version.trim()
      ? parsed.version.trim()
      : '1.7.3';
  } catch {
    return '1.7.3';
  }
}

function readSafeGithubRepo(): string | null {
  const raw = (process.env.VOCASTUDIO_GITHUB_REPO || '').trim();
  if (!raw) return null;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)) return null;
  return raw;
}

function computeFileSha256Sync(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function resolveInsideDir(baseDir: string, targetPath: string): string | null {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function resolveReadyVst3WinZip(): {
  filePath: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
} | null {
  const safePath = resolveInsideDir(RELEASE_DIR, WIN_VST3_ZIP_PATH);
  if (!safePath) return null;
  try {
    const stat = fs.statSync(safePath);
    if (!stat.isFile() || stat.size <= 0) return null;
    if (
      !cachedWinZipMeta ||
      cachedWinZipMeta.mtimeMs !== stat.mtimeMs ||
      cachedWinZipMeta.sizeBytes !== stat.size
    ) {
      cachedWinZipMeta = {
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        sha256: computeFileSha256Sync(safePath),
      };
    }
    return {
      filePath: safePath,
      fileName: VST3_WIN_ZIP_FILENAME,
      sizeBytes: stat.size,
      sha256: cachedWinZipMeta.sha256,
    };
  } catch {
    return null;
  }
}

export function getVst3ArtifactStatus(): Vst3ArtifactStatus {
  const version = readPackageVersion();
  const winZip = resolveReadyVst3WinZip();
  const githubRepo = readSafeGithubRepo();
  const sourceDirExists = fs.existsSync(path.join(VST3_PLUGIN_DIR, 'CMakeLists.txt'));

  return {
    version,
    processorClassId: VST3_PROCESSOR_CLASS_ID,
    controllerClassId: VST3_CONTROLLER_CLASS_ID,
    bundleName: VST3_BUNDLE_FILENAME,
    winBinaryReady: Boolean(winZip),
    winBinaryFileName: VST3_WIN_ZIP_FILENAME,
    winBinarySizeBytes: winZip ? winZip.sizeBytes : null,
    winBinarySha256: winZip ? winZip.sha256 : null,
    sourceKitReady: sourceDirExists,
    sourceKitFileName: VST3_SOURCE_ZIP_FILENAME,
    githubRepo,
    githubReleaseUrl: githubRepo
      ? `https://github.com/${githubRepo}/releases/latest`
      : null,
  };
}

async function buildVst3SourceZipInternal(): Promise<{
  filePath: string;
  fileName: string;
  sizeBytes: number;
}> {
  const safeSrcDir = resolveInsideDir(ROOT_DIR, VST3_PLUGIN_DIR);
  const safeDstPath = resolveInsideDir(RELEASE_DIR, SOURCE_ZIP_PATH);
  const safeTmpPath = resolveInsideDir(RELEASE_DIR, SOURCE_ZIP_TMP_PATH);
  if (!safeSrcDir || !safeDstPath || !safeTmpPath) {
    throw new Error('Invalid VST3 source packaging path.');
  }

  if (!fs.existsSync(path.join(safeSrcDir, 'CMakeLists.txt'))) {
    throw new Error('VST3 plugin source directory is unavailable.');
  }

  await fsp.mkdir(RELEASE_DIR, { recursive: true });
  await fsp.rm(safeTmpPath, { force: true });

  const pyScript = [
    'import datetime, os, sys, zipfile',
    'src = os.path.abspath(sys.argv[1])',
    'dst = os.path.abspath(sys.argv[2])',
    'root_name = "VocaStudio-VST3-Source"',
    'skip_dirs = {"build", "build-win64", ".git", "__pycache__"}',
    'def dos_date(ts):',
    '    dt = datetime.datetime.fromtimestamp(ts)',
    '    if dt.year < 1980:',
    '        return (1980, 1, 1, 0, 0, 0)',
    '    return (dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second - (dt.second % 2))',
    'with zipfile.ZipFile(dst, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=False) as zf:',
    '    for root, dirs, files in os.walk(src):',
    '        dirs[:] = sorted([d for d in dirs if d not in skip_dirs])',
    '        files.sort()',
    '        for f in files:',
    '            if f.endswith(".o") or f.endswith(".obj") or f == "test_vsp_state":',
    '                continue',
    '            full_path = os.path.join(root, f)',
    '            rel_path = os.path.relpath(full_path, src).replace("\\\\", "/")',
    '            info = zipfile.ZipInfo(root_name + "/" + rel_path, date_time=dos_date(os.path.getmtime(full_path)))',
    '            info.create_system = 0',
    '            info.compress_type = zipfile.ZIP_DEFLATED',
    '            info.external_attr = 0x20',
    '            with open(full_path, "rb") as fh:',
    '                zf.writestr(info, fh.read())',
    'with zipfile.ZipFile(dst, "r") as check:',
    '    bad = check.testzip()',
    '    if bad is not None:',
    '        raise RuntimeError("Zip integrity error: " + bad)',
  ].join('\n');

  await new Promise<void>((resolve, reject) => {
    const child = spawn('python3', ['-c', pyScript, safeSrcDir, safeTmpPath], {
      cwd: ROOT_DIR,
      shell: false,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (c: Buffer) => {
      stderr = (stderr + c.toString('utf-8')).slice(-500);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 30_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            stderr.trim() || `VST3 source zip exited with code ${code ?? 'unknown'}.`
          )
        );
      }
    });
  });

  await fsp.rename(safeTmpPath, safeDstPath);
  const stat = await fsp.stat(safeDstPath);
  return {
    filePath: safeDstPath,
    fileName: VST3_SOURCE_ZIP_FILENAME,
    sizeBytes: stat.size,
  };
}

export async function ensureVst3SourceZip(): Promise<{
  filePath: string;
  fileName: string;
  sizeBytes: number;
}> {
  if (!pendingSourceZipPromise) {
    pendingSourceZipPromise = buildVst3SourceZipInternal().finally(() => {
      pendingSourceZipPromise = null;
    });
  }
  return await pendingSourceZipPromise;
}
