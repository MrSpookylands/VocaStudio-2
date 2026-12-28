import type { ArrangementProject, SongResolveResult } from '../types/studio';
import type {
  FileDialogFilter,
  StemSeparatorProgressEvent,
  StemSeparatorSettings,
  StemSeparatorStatus,
} from '../types/desktop';

export interface SaveOutputOptions {
  filename: string;
  data: Blob | Uint8Array | string;
  mimeType: string;
  title?: string;
  filters?: FileDialogFilter[];
  kind?: 'project' | 'export';
}

export interface SaveOutputResult {
  saved: boolean;
  canceled?: boolean;
  filePath?: string;
}

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && Boolean(window.vocastudioDesktop?.isDesktop);
}

function getFiltersForFilename(filename: string): FileDialogFilter[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.svp')) return [{ name: 'Synthesizer V Project', extensions: ['svp'] }];
  if (lower.endsWith('.ustx')) return [{ name: 'OpenUTAU Project', extensions: ['ustx'] }];
  if (lower.endsWith('.vpr')) return [{ name: 'VOCALOID Project', extensions: ['vpr'] }];
  if (lower.endsWith('.vsqx')) return [{ name: 'VOCALOID4 / Piapro Sequence', extensions: ['vsqx'] }];
  if (lower.endsWith('.mid')) return [{ name: 'Standard MIDI', extensions: ['mid'] }];
  if (lower.endsWith('.midi')) return [{ name: 'Clean MIDI', extensions: ['midi'] }];
  if (lower.endsWith('.pyscript')) return [{ name: 'FL Studio Piano Roll Script', extensions: ['pyscript'] }];
  if (lower.endsWith('.vstpreset')) return [{ name: 'VST3 Preset', extensions: ['vstpreset'] }];
  if (lower.endsWith('.zip')) return [{ name: 'ZIP Archive', extensions: ['zip'] }];
  if (lower.endsWith('.vsp')) return [{ name: 'VocaStudio Project', extensions: ['vsp'] }];
  return [{ name: 'All Files', extensions: ['*'] }];
}

function triggerWebBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function saveOutputFile(
  options: SaveOutputOptions
): Promise<SaveOutputResult> {
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    let payload: Uint8Array | string;
    if (typeof options.data === 'string') {
      payload = options.data;
    } else if (options.data instanceof Uint8Array) {
      payload = options.data;
    } else {
      const buf = await options.data.arrayBuffer();
      payload = new Uint8Array(buf);
    }

    const res = await desktop.saveFileDialog({
      title: options.title || `Save ${options.filename}`,
      defaultFileName: options.filename,
      filters: options.filters || getFiltersForFilename(options.filename),
      data: payload,
      kind: options.kind || 'export',
    });

    if (res.canceled) {
      return { saved: false, canceled: true };
    }
    return { saved: true, filePath: res.filePath };
  }

  const blob =
    options.data instanceof Blob
      ? options.data
      : options.data instanceof Uint8Array
      ? new Blob([options.data.slice().buffer], { type: options.mimeType })
      : new Blob([options.data], { type: options.mimeType });
  triggerWebBlobDownload(blob, options.filename);
  return { saved: true };
}

export interface VspProjectEnvelope {
  format: 'vocastudio-project';
  version: number;
  savedAt: string;
  project: ArrangementProject;
}

export function serializeVspProject(project: ArrangementProject): string {
  const envelope: VspProjectEnvelope = {
    format: 'vocastudio-project',
    version: 1,
    savedAt: new Date().toISOString(),
    project,
  };
  return JSON.stringify(envelope, null, 2);
}

export function parseVspProjectText(rawText: string): ArrangementProject {
  const parsed = JSON.parse(rawText) as Partial<VspProjectEnvelope> &
    Partial<ArrangementProject>;
  const candidate =
    parsed && parsed.format === 'vocastudio-project' && parsed.project
      ? parsed.project
      : (parsed as Partial<ArrangementProject>);

  if (
    !candidate ||
    !Array.isArray(candidate.notes) ||
    !Array.isArray(candidate.lanes) ||
    typeof candidate.engine !== 'string'
  ) {
    throw new Error('This file is not a valid VocaStudio (.vsp) project.');
  }

  return candidate as ArrangementProject;
}

export async function saveVspProject(options: {
  project: ArrangementProject;
  defaultFileName: string;
  currentPath?: string | null;
  saveAs?: boolean;
}): Promise<SaveOutputResult> {
  const serialized = serializeVspProject(options.project);
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    if (options.currentPath && !options.saveAs) {
      const res = await desktop.writeProjectFile(options.currentPath, serialized);
      return { saved: res.ok, filePath: res.filePath };
    }

    return await saveOutputFile({
      filename: options.defaultFileName,
      data: serialized,
      mimeType: 'application/json',
      title: 'Save VocaStudio Project (.vsp)',
      filters: [{ name: 'VocaStudio Project', extensions: ['vsp'] }],
      kind: 'project',
    });
  }

  triggerWebBlobDownload(
    new Blob([serialized], { type: 'application/json' }),
    options.defaultFileName
  );
  return { saved: true };
}

function pickWebFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('focus', onFocusReturn);
      if (input.parentNode) input.parentNode.removeChild(input);
    };

    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(file);
    };

    const onFocusReturn = () => {
      window.setTimeout(() => {
        if (!settled && (!input.files || input.files.length === 0)) {
          finish(null);
        }
      }, 300);
    };

    input.addEventListener('change', () => {
      finish(input.files?.[0] || null);
    });

    window.addEventListener('focus', onFocusReturn, { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

export async function openVspProjectWithPlatform(): Promise<{
  canceled: boolean;
  filePath?: string;
  fileName?: string;
  project?: ArrangementProject;
}> {
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    const res = await desktop.openFileDialog({
      title: 'Open VocaStudio Project',
      mode: 'project',
      filters: [
        { name: 'VocaStudio Project', extensions: ['vsp'] },
        { name: 'JSON Snapshot', extensions: ['json'] },
      ],
    });
    if (res.canceled || !res.data) {
      return { canceled: true };
    }
    const text = new TextDecoder('utf-8').decode(res.data);
    return {
      canceled: false,
      filePath: res.filePath,
      fileName: res.fileName,
      project: parseVspProjectText(text),
    };
  }

  const file = await pickWebFile('.vsp,.json');
  if (!file) return { canceled: true };
  const text = await file.text();
  return {
    canceled: false,
    fileName: file.name,
    project: parseVspProjectText(text),
  };
}

export async function openMidiFileWithPlatform(): Promise<{
  canceled: boolean;
  fileName?: string;
  buffer?: ArrayBuffer;
}> {
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    const res = await desktop.openFileDialog({
      title: 'Import Standard MIDI Melody',
      mode: 'midi',
      filters: [{ name: 'Standard MIDI', extensions: ['mid', 'midi'] }],
    });
    if (res.canceled || !res.data || !res.fileName) {
      return { canceled: true };
    }
    return {
      canceled: false,
      fileName: res.fileName,
      buffer: res.data.slice().buffer,
    };
  }

  const file = await pickWebFile('.mid,.midi');
  if (!file) return { canceled: true };
  return {
    canceled: false,
    fileName: file.name,
    buffer: await file.arrayBuffer(),
  };
}

export async function openSongImportFileWithPlatform(): Promise<{
  canceled: boolean;
  file?: File;
}> {
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    const res = await desktop.openFileDialog({
      title: 'Load Local Audio or Synced Lyrics (.lrc)',
      mode: 'song-import',
      filters: [
        {
          name: 'Audio & Lyrics',
          extensions: [
            'mp3',
            'wav',
            'ogg',
            'flac',
            'm4a',
            'aac',
            'webm',
            'lrc',
            'txt',
          ],
        },
      ],
    });
    if (res.canceled || !res.data || !res.fileName) {
      return { canceled: true };
    }
    const blobPart = res.data.slice().buffer;
    const file = new File([blobPart], res.fileName);
    return { canceled: false, file };
  }

  const file = await pickWebFile(
    '.mp3,.wav,.ogg,.flac,.m4a,.aac,.webm,.lrc,.txt'
  );
  if (!file) return { canceled: true };
  return { canceled: false, file };
}

export async function resolveSongWithPlatform(
  cleanedQuery: string
): Promise<SongResolveResult> {
  const looksLikeUrl =
    /^[a-z][a-z0-9+.-]*:\/\//i.test(cleanedQuery) ||
    /^(file|ftp|javascript|data|mailto):/i.test(cleanedQuery) ||
    (!cleanedQuery.includes(' ') &&
      /\.[a-z]{2,}(?:[/:?#]|$)/i.test(cleanedQuery));

  const params = looksLikeUrl ? { url: cleanedQuery } : { query: cleanedQuery };
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    return (await desktop.resolveSongLink(params)) as SongResolveResult;
  }

  const paramKey = looksLikeUrl ? 'url' : 'q';
  const resp = await fetch(
    `/api/song-link/resolve?${paramKey}=${encodeURIComponent(cleanedQuery)}`
  );
  const data = await resp.json();
  if (!resp.ok) {
    throw new Error(data?.error || 'Could not resolve this song input.');
  }
  return data as SongResolveResult;
}

export async function fetchResolvedSongAudioBuffer(
  resolved: SongResolveResult
): Promise<ArrayBuffer> {
  const desktop = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;

  if (desktop?.isDesktop) {
    const rawUrl = resolved.directAudioUrl || resolved.previewAudioUrl;
    if (!rawUrl) {
      throw new Error(
        'No downloadable audio stream found for this provider. Load a local audio file below to copy its vocal pitch.'
      );
    }
    const fetched = await desktop.fetchSongAudio(rawUrl);
    return fetched.data.slice().buffer;
  }

  if (!resolved.playableAudioProxyUrl) {
    throw new Error(
      'No downloadable audio stream found for this provider. Upload a local audio file below to copy its vocal pitch.'
    );
  }

  const resp = await fetch(resolved.playableAudioProxyUrl);
  if (!resp.ok) {
    let errText = 'Could not download audio stream for pitch analysis.';
    try {
      const j = await resp.json();
      if (j?.error) errText = j.error;
    } catch {
      // ignore JSON parse failure
    }
    throw new Error(errText);
  }
  return await resp.arrayBuffer();
}

export async function getDesktopStemSeparatorStatus(): Promise<StemSeparatorStatus | null> {
  const api = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;
  if (!api?.isDesktop || !api.getStemSeparatorStatus) return null;
  return await api.getStemSeparatorStatus();
}

export async function saveDesktopStemSeparatorSettings(
  patch: Partial<StemSeparatorSettings>
): Promise<StemSeparatorStatus | null> {
  const api = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;
  if (!api?.isDesktop || !api.saveStemSeparatorSettings) return null;
  return await api.saveStemSeparatorSettings(patch);
}

export async function pickDesktopStemSeparatorExecutable(): Promise<{
  canceled: boolean;
  filePath?: string;
}> {
  const api = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;
  if (!api?.isDesktop || !api.pickStemSeparatorExecutable) {
    return { canceled: true };
  }
  return await api.pickStemSeparatorExecutable();
}

export async function runDesktopStemSeparator(request: {
  jobId: string;
  fileName: string;
  audioBuffer: ArrayBuffer;
  onProgress?: (event: StemSeparatorProgressEvent) => void;
}): Promise<
  | { ok: true; wavBuffer: ArrayBuffer; toolUsed: string }
  | { ok: false; error: string }
> {
  const api = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;
  if (!api?.isDesktop || !api.runStemSeparator) {
    return {
      ok: false,
      error: 'Local stem separator is available only in the VocaStudio Windows Desktop app.',
    };
  }
  const unsubscribe =
    api.onStemSeparatorProgress && request.onProgress
      ? api.onStemSeparatorProgress((ev) => {
          if (ev.jobId === request.jobId) {
            request.onProgress?.(ev);
          }
        })
      : null;
  try {
    const res = await api.runStemSeparator({
      jobId: request.jobId,
      fileName: request.fileName,
      audioBytes: new Uint8Array(request.audioBuffer),
    });
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    return {
      ok: true,
      wavBuffer: res.wavBytes.slice().buffer,
      toolUsed: res.toolUsed,
    };
  } finally {
    unsubscribe?.();
  }
}

export async function cancelDesktopStemSeparator(jobId?: string): Promise<void> {
  const api = typeof window !== 'undefined' ? window.vocastudioDesktop : undefined;
  if (!api?.isDesktop || !api.cancelStemSeparator) return;
  await api.cancelStemSeparator(jobId);
}

