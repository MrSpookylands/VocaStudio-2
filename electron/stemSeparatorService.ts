import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';

export type LocalSeparatorTool = 'auto' | 'demucs' | 'audio-separator' | 'custom';
export type LocalSeparatorDevice = 'auto' | 'cpu' | 'cuda';

export interface StemSeparatorSettings {
  tool: LocalSeparatorTool;
  customPath: string;
  model: string;
  device: LocalSeparatorDevice;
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

const DEFAULT_SETTINGS: StemSeparatorSettings = {
  tool: 'auto',
  customPath: '',
  model: 'htdemucs',
  device: 'auto',
};

const MAX_INPUT_BYTES = 80 * 1024 * 1024;
const ALLOWED_AUDIO_EXTS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.m4a', '.aac', '.webm']);
const ALLOWED_DEMUCS_MODELS = new Set(['htdemucs', 'htdemucs_ft', 'mdx_extra']);

function runLookup(cmd: string, args: string[], timeoutMs = 4000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err) {
        resolve(null);
        return;
      }
      const firstLine = (stdout || '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0);
      resolve(firstLine || null);
    });
  });
}

async function locateExecutable(name: string): Promise<string | null> {
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  const found = await runLookup(finder, [name]);
  if (!found) return null;
  try {
    const stat = await fs.stat(found);
    return stat.isFile() ? found : null;
  } catch {
    return null;
  }
}

async function probeCudaAvailable(): Promise<boolean> {
  const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
  const out = await runLookup(
    pyCmd,
    ['-c', 'import torch; print("YES" if torch.cuda.is_available() else "NO")'],
    6000
  );
  return out === 'YES';
}

async function findOutputVocalWav(rootDir: string): Promise<string | null> {
  const matches: string[] = [];
  const walk = async (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        await walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.wav')) {
        matches.push(full);
      }
    }
  };
  await walk(rootDir, 0);
  if (matches.length === 0) return null;
  // Prefer explicit vocals.wav (Demucs) or *(Vocals)*.wav (audio-separator)
  const exactVocals = matches.find((p) => path.basename(p).toLowerCase() === 'vocals.wav');
  if (exactVocals) return exactVocals;
  const tagVocals = matches.find((p) => {
    const base = path.basename(p).toLowerCase();
    return base.includes('vocal') && !base.includes('no_vocal') && !base.includes('instrumental');
  });
  if (tagVocals) return tagVocals;
  return matches.find((p) => !path.basename(p).toLowerCase().includes('no_vocal')) || null;
}

export class StemSeparatorService {
  private getWindow: () => BrowserWindow | null;
  private activeChild: ChildProcess | null = null;
  private activeJobId: string | null = null;
  private canceledJobIds = new Set<string>();
  private settings: StemSeparatorSettings = { ...DEFAULT_SETTINGS };
  private settingsLoaded = false;

  constructor(getWindow: () => BrowserWindow | null) {
    this.getWindow = getWindow;
  }

  private getSettingsPath(): string {
    return path.join(app.getPath('userData'), 'stem-separator.json');
  }

  private async loadSettings(): Promise<StemSeparatorSettings> {
    if (this.settingsLoaded) return this.settings;
    this.settingsLoaded = true;
    try {
      const raw = await fs.readFile(this.getSettingsPath(), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<StemSeparatorSettings>;
      this.settings = {
        tool:
          parsed.tool === 'demucs' ||
          parsed.tool === 'audio-separator' ||
          parsed.tool === 'custom'
            ? parsed.tool
            : 'auto',
        customPath: typeof parsed.customPath === 'string' ? parsed.customPath.trim() : '',
        model:
          typeof parsed.model === 'string' && parsed.model.trim()
            ? parsed.model.trim()
            : 'htdemucs',
        device:
          parsed.device === 'cpu' || parsed.device === 'cuda' ? parsed.device : 'auto',
      };
    } catch {
      this.settings = { ...DEFAULT_SETTINGS };
    }
    return this.settings;
  }

  public async saveSettings(
    patch: Partial<StemSeparatorSettings>
  ): Promise<StemSeparatorStatus> {
    await this.loadSettings();
    if (
      patch.tool === 'auto' ||
      patch.tool === 'demucs' ||
      patch.tool === 'audio-separator' ||
      patch.tool === 'custom'
    ) {
      this.settings.tool = patch.tool;
    }
    if (typeof patch.customPath === 'string') {
      this.settings.customPath = patch.customPath.trim();
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.settings.model = patch.model.trim();
    }
    if (patch.device === 'auto' || patch.device === 'cpu' || patch.device === 'cuda') {
      this.settings.device = patch.device;
    }
    try {
      await fs.writeFile(
        this.getSettingsPath(),
        JSON.stringify(this.settings, null, 2),
        'utf-8'
      );
    } catch {
      // Ignore write error; keep in-memory state
    }
    return await this.getStatus();
  }

  public async getStatus(): Promise<StemSeparatorStatus> {
    const settings = await this.loadSettings();
    const [demucsPath, audioSeparatorPath, ffmpegPath, cudaAvailable] = await Promise.all([
      locateExecutable('demucs'),
      locateExecutable('audio-separator'),
      locateExecutable('ffmpeg'),
      probeCudaAvailable(),
    ]);

    let customValid: string | null = null;
    if (settings.customPath) {
      try {
        const st = await fs.stat(settings.customPath);
        if (st.isFile()) customValid = settings.customPath;
      } catch {
        customValid = null;
      }
    }

    let activeTool: StemSeparatorStatus['activeTool'] = null;
    let activeExecutable: string | null = null;

    if (settings.tool === 'custom' && customValid) {
      activeTool = 'custom';
      activeExecutable = customValid;
    } else if (settings.tool === 'demucs' && demucsPath) {
      activeTool = 'demucs';
      activeExecutable = demucsPath;
    } else if (settings.tool === 'audio-separator' && audioSeparatorPath) {
      activeTool = 'audio-separator';
      activeExecutable = audioSeparatorPath;
    } else if (settings.tool === 'auto') {
      if (customValid) {
        activeTool = 'custom';
        activeExecutable = customValid;
      } else if (audioSeparatorPath) {
        activeTool = 'audio-separator';
        activeExecutable = audioSeparatorPath;
      } else if (demucsPath) {
        activeTool = 'demucs';
        activeExecutable = demucsPath;
      }
    }

    const available = Boolean(activeTool && activeExecutable);
    const message = available
      ? `Ready: ${activeTool === 'custom' ? path.basename(activeExecutable!) : activeTool}${
          cudaAvailable ? ' (CUDA GPU detected)' : ' (CPU mode)'
        }${!ffmpegPath ? ' — warning: ffmpeg not found on PATH' : ''}`
      : 'No local stem separator detected. Install demucs (pip install demucs) or audio-separator, or choose a custom CLI executable.';

    return {
      available,
      activeTool,
      activeExecutable,
      demucsPath,
      audioSeparatorPath,
      ffmpegPath,
      cudaAvailable,
      settings: { ...settings },
      message,
    };
  }

  private emitProgress(event: StemSeparatorProgressEvent): void {
    const win = this.getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('vocastudio:separator-progress', event);
    }
  }

  public cancelJob(jobId?: string): { canceled: boolean } {
    if (jobId) {
      this.canceledJobIds.add(jobId);
    } else if (this.activeJobId) {
      this.canceledJobIds.add(this.activeJobId);
    }
    const child = this.activeChild;
    if (!child || child.killed) {
      return { canceled: false };
    }
    try {
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
        });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      try {
        child.kill();
      } catch {
        // Ignore kill error
      }
    }
    return { canceled: true };
  }

  public async separateAudioBytes(request: {
    jobId: string;
    fileName: string;
    audioBytes: Uint8Array;
  }): Promise<{ ok: true; wavBytes: Uint8Array; toolUsed: string } | { ok: false; error: string }> {
    const status = await this.getStatus();
    if (!status.available || !status.activeExecutable || !status.activeTool) {
      return {
        ok: false,
        error: status.message,
      };
    }

    if (!request.audioBytes || request.audioBytes.byteLength === 0) {
      return { ok: false, error: 'Audio input buffer is empty.' };
    }
    if (request.audioBytes.byteLength > MAX_INPUT_BYTES) {
      return { ok: false, error: 'Audio file exceeds the 80 MB local separation safety cap.' };
    }

    const rawExt = path.extname(request.fileName || 'input.wav').toLowerCase();
    const safeExt = ALLOWED_AUDIO_EXTS.has(rawExt) ? rawExt : '.wav';
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'vocastudio-stem-'));
    const inputPath = path.join(tmpRoot, `input${safeExt}`);
    const outDir = path.join(tmpRoot, 'out');

    try {
      await fs.mkdir(outDir, { recursive: true });
      await fs.writeFile(inputPath, Buffer.from(request.audioBytes));

      const useCuda =
        status.settings.device === 'cuda' ||
        (status.settings.device === 'auto' && status.cudaAvailable);

      const exe = status.activeExecutable;
      const baseExe = path.basename(exe).toLowerCase();
      let args: string[];
      let toolLabel: string;

      if (
        status.activeTool === 'demucs' ||
        (status.activeTool === 'custom' && baseExe.includes('demucs'))
      ) {
        const model = ALLOWED_DEMUCS_MODELS.has(status.settings.model)
          ? status.settings.model
          : 'htdemucs';
        args = ['--two-stems=vocals', '-n', model, '-o', outDir];
        if (useCuda) {
          args.push('-d', 'cuda');
        } else {
          args.push('-d', 'cpu');
        }
        args.push(inputPath);
        toolLabel = `Demucs (${model})`;
      } else {
        args = [
          '--single_stem=Vocals',
          '--output_format=WAV',
          `--output_dir=${outDir}`,
          inputPath,
        ];
        toolLabel = status.activeTool === 'custom' ? path.basename(exe) : 'audio-separator';
      }

      this.activeJobId = request.jobId;
      this.emitProgress({
        jobId: request.jobId,
        stage: `Running ${toolLabel}`,
        pct: 12,
      });

      const exitInfo = await new Promise<{ code: number | null; stderrTail: string }>(
        (resolve, reject) => {
          const child = spawn(exe, args, {
            shell: false,
            windowsHide: true,
            cwd: tmpRoot,
          });
          this.activeChild = child;
          let stderrTail = '';
          let lastPct = 12;

          const parseLine = (chunk: Buffer) => {
            const text = chunk.toString('utf-8');
            stderrTail = (stderrTail + text).slice(-1600);
            const match = text.match(/(\d{1,3})\s*%/);
            if (match) {
              const p = Math.max(0, Math.min(100, Number(match[1])));
              const mapped = Math.min(92, Math.round(14 + p * 0.78));
              if (mapped > lastPct) {
                lastPct = mapped;
                this.emitProgress({
                  jobId: request.jobId,
                  stage: `Isolating vocal stem (${toolLabel})`,
                  pct: mapped,
                });
              }
            }
          };

          child.stdout?.on('data', parseLine);
          child.stderr?.on('data', parseLine);
          child.on('error', (err) => reject(err));
          child.on('close', (code) => resolve({ code, stderrTail }));
        }
      );

      if (this.canceledJobIds.has(request.jobId)) {
        this.canceledJobIds.delete(request.jobId);
        return { ok: false, error: 'Vocal isolation canceled.' };
      }

      if (exitInfo.code !== 0) {
        const snippet = exitInfo.stderrTail
          .split(/\r?\n/)
          .filter((l) => l.trim().length > 0)
          .slice(-3)
          .join(' ');
        return {
          ok: false,
          error: `${toolLabel} exited with code ${exitInfo.code ?? -1}. ${snippet}`.trim(),
        };
      }

      this.emitProgress({
        jobId: request.jobId,
        stage: 'Loading isolated vocal stem',
        pct: 95,
      });

      const vocalWavPath = await findOutputVocalWav(outDir);
      if (!vocalWavPath) {
        return {
          ok: false,
          error: `${toolLabel} finished but no isolated vocals WAV file was produced.`,
        };
      }

      const wavRaw = await fs.readFile(vocalWavPath);
      return {
        ok: true,
        wavBytes: new Uint8Array(wavRaw),
        toolUsed: toolLabel,
      };
    } catch (err) {
      if (this.canceledJobIds.has(request.jobId)) {
        this.canceledJobIds.delete(request.jobId);
        return { ok: false, error: 'Vocal isolation canceled.' };
      }
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Local stem separation failed.',
      };
    } finally {
      if (this.activeJobId === request.jobId) {
        this.activeJobId = null;
        this.activeChild = null;
      }
      this.canceledJobIds.delete(request.jobId);
      // Clean temporary folder securely after reading the vocal stem
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {
        // Ignore cleanup failure
      });
    }
  }

  public createJobId(): string {
    return crypto.randomUUID();
  }
}
