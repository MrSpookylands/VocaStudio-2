import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Download,
  HardDriveDownload,
  Loader2,
  MonitorDown,
  RefreshCw,
  Terminal,
} from 'lucide-react';
import { isDesktopApp } from '../utils/platform';
import { APP_VERSION } from '../data/patchNotes';
import { DesktopUpdaterPanel } from './DesktopUpdaterPanel';

type DesktopBuildStatus = 'idle' | 'building' | 'ready' | 'error';

interface DesktopBuildStage {
  index: number;
  label: string;
  done: boolean;
  active: boolean;
}

interface DesktopBuildStateResponse {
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
  patchFileName?: string | null;
  patchSizeBytes?: number | null;
  patchSha256?: string | null;
  zipSha256?: string | null;
  manifestReady?: boolean;
  version: string;
  error: string | null;
  stages: DesktopBuildStage[];
}

interface DesktopBuildPanelProps {
  onOpenVst3: () => void;
  onNotify: (msg: string) => void;
}

const DEFAULT_STAGES: DesktopBuildStage[] = [
  { index: 0, label: 'Preparing web interface bundle', done: false, active: false },
  { index: 1, label: 'Compiling Windows desktop shell', done: false, active: false },
  { index: 2, label: 'Packaging VocaStudio.exe runtime', done: false, active: false },
  { index: 3, label: 'Compressing ready-to-run .zip archive', done: false, active: false },
];

const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MiB keeps each HTTP/1.1 response well below proxy caps
const MAX_CHUNK_RETRIES = 3;
const MAX_EOCD_TAIL_BYTES = 65557; // 22-byte EOCD + 65535-byte max zip comment

function formatBytes(bytes: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${mb.toFixed(0)} MB`;
  return `${mb.toFixed(1)} MB`;
}

function formatElapsed(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0s';
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return mins > 0 ? `${mins}m ${rem}s` : `${rem}s`;
}

function formatCompletedTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function buildArtifactKey(data: {
  version?: string | null;
  completedAt?: string | null;
  fileSizeBytes?: number | null;
}): string {
  return `${data.version || ''}:${data.completedAt || ''}:${data.fileSizeBytes || 0}`;
}

function verifyZipBuffers(chunks: Uint8Array[], expectedSize: number): boolean {
  if (chunks.length === 0) return false;
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  if (total !== expectedSize || total < 22) return false;

  // Check Local File Header magic PK\x03\x04
  const head = chunks[0];
  if (
    head.byteLength < 4 ||
    head[0] !== 0x50 ||
    head[1] !== 0x4b ||
    head[2] !== 0x03 ||
    head[3] !== 0x04
  ) {
    return false;
  }

  // Collect tail bytes to verify End of Central Directory (PK\x05\x06)
  const tailLen = Math.min(total, MAX_EOCD_TAIL_BYTES);
  const tail = new Uint8Array(tailLen);
  let remaining = tailLen;
  for (let i = chunks.length - 1; i >= 0 && remaining > 0; i--) {
    const chunk = chunks[i];
    const take = Math.min(chunk.byteLength, remaining);
    const dstStart = remaining - take;
    tail.set(chunk.subarray(chunk.byteLength - take), dstStart);
    remaining -= take;
  }

  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (
      tail[i] === 0x50 &&
      tail[i + 1] === 0x4b &&
      tail[i + 2] === 0x05 &&
      tail[i + 3] === 0x06
    ) {
      return true;
    }
  }
  return false;
}

function saveBlobUrl(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Download cancelled', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Download cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function DesktopBuildPanel({
  onOpenVst3,
  onNotify,
}: DesktopBuildPanelProps) {
  const desktopMode = isDesktopApp();
  const [buildState, setBuildState] = useState<DesktopBuildStateResponse | null>(
    null
  );
  const [loadingInitial, setLoadingInitial] = useState(!desktopMode);
  const [starting, setStarting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);

  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [downloadTotalBytes, setDownloadTotalBytes] = useState(0);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const shouldAutoDownloadRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const cachedBlobRef = useRef<{
    key: string;
    url: string;
    fileName: string;
    sizeBytes: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
      if (cachedBlobRef.current) {
        URL.revokeObjectURL(cachedBlobRef.current.url);
        cachedBlobRef.current = null;
      }
    };
  }, []);

  const cancelDownload = useCallback(() => {
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
    setDownloading(false);
    setDownloadProgress(0);
    setDownloadedBytes(0);
    setDownloadTotalBytes(0);
  }, []);

  const triggerDownload = useCallback(
    async (overrideMeta?: DesktopBuildStateResponse) => {
      const targetMeta = overrideMeta || buildState;
      const fileName = targetMeta?.fileName || 'VocaStudio-Windows-x64.zip';
      let totalSize = targetMeta?.fileSizeBytes ?? 0;
      let key = targetMeta ? buildArtifactKey(targetMeta) : '';

      // If we already verified & assembled this exact build in memory, save instantly
      if (
        cachedBlobRef.current &&
        key &&
        cachedBlobRef.current.key === key
      ) {
        saveBlobUrl(cachedBlobRef.current.url, cachedBlobRef.current.fileName);
        onNotify(
          `Saved ${cachedBlobRef.current.fileName} (${formatBytes(cachedBlobRef.current.sizeBytes)})`
        );
        return;
      }

      if (downloadAbortRef.current) {
        return;
      }

      const controller = new AbortController();
      downloadAbortRef.current = controller;
      setDownloadError(null);
      setDownloading(true);
      setDownloadProgress(0);
      setDownloadedBytes(0);
      setDownloadTotalBytes(totalSize);

      try {
        // Ensure we have fresh authoritative file size before chunked Range requests
        if (!totalSize || totalSize <= 0) {
          const statusRes = await fetch('/api/desktop-build/status', {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!statusRes.ok) {
            throw new Error('Could not read Windows archive details.');
          }
          const fresh = (await statusRes.json()) as DesktopBuildStateResponse;
          if (fresh.status !== 'ready' || !fresh.fileSizeBytes) {
            throw new Error('Windows package is not ready yet. Please build it first.');
          }
          setBuildState(fresh);
          totalSize = fresh.fileSizeBytes;
          key = buildArtifactKey(fresh);
          setDownloadTotalBytes(totalSize);
        }

        const chunks: Uint8Array[] = [];
        let offset = 0;
        const querySuffix = key ? `?v=${encodeURIComponent(key)}` : '';

        while (offset < totalSize) {
          const end = Math.min(offset + CHUNK_SIZE_BYTES - 1, totalSize - 1);
          const expectedLen = end - offset + 1;
          let chunkData: Uint8Array | null = null;
          let lastErr: Error | null = null;

          for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
            try {
              const res = await fetch(`/api/desktop-build/download${querySuffix}`, {
                method: 'GET',
                headers: {
                  Range: `bytes=${offset}-${end}`,
                },
                cache: 'no-store',
                signal: controller.signal,
              });

              if (res.status === 404) {
                throw new Error(
                  'Windows package is no longer available on the server. Please rebuild.'
                );
              }

              const isWholeSingleResponse =
                res.status === 200 && offset === 0 && expectedLen === totalSize;

              if (res.status !== 206 && !isWholeSingleResponse) {
                throw new Error(
                  `Unexpected server response (HTTP ${res.status}) while downloading archive.`
                );
              }

              if (res.status === 206) {
                const contentRange = res.headers.get('content-range') || '';
                if (!contentRange.startsWith(`bytes ${offset}-${end}/`)) {
                  throw new Error('Server returned an unexpected byte range.');
                }
              }

              const buffer = await res.arrayBuffer();
              if (buffer.byteLength !== expectedLen) {
                throw new Error(
                  `Incomplete download chunk (${buffer.byteLength} of ${expectedLen} bytes).`
                );
              }

              chunkData = new Uint8Array(buffer);
              break;
            } catch (err) {
              if (err instanceof DOMException && err.name === 'AbortError') {
                throw err;
              }
              lastErr =
                err instanceof Error
                  ? err
                  : new Error('Network interruption during download.');
              if (
                lastErr.message.includes('no longer available') ||
                attempt === MAX_CHUNK_RETRIES
              ) {
                throw lastErr;
              }
              await waitMs(400 * attempt, controller.signal);
            }
          }

          if (!chunkData) {
            throw lastErr || new Error('Failed to download archive chunk.');
          }

          chunks.push(chunkData);
          offset += chunkData.byteLength;
          setDownloadedBytes(offset);
          setDownloadProgress(Math.min(100, Math.round((offset / totalSize) * 100)));
        }

        if (!verifyZipBuffers(chunks, totalSize)) {
          throw new Error(
            'Downloaded archive failed integrity check. Please click Rebuild Fresh Copy.'
          );
        }

        const blobParts = chunks.map(
          (chunk) => chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
        );
        const blob = new Blob(blobParts, { type: 'application/zip' });
        if (cachedBlobRef.current) {
          URL.revokeObjectURL(cachedBlobRef.current.url);
        }
        const blobUrl = URL.createObjectURL(blob);
        cachedBlobRef.current = {
          key: key || `build:${Date.now()}`,
          url: blobUrl,
          fileName,
          sizeBytes: totalSize,
        };

        saveBlobUrl(blobUrl, fileName);
        onNotify(`Verified & saved ${fileName} (${formatBytes(totalSize)})`);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        setDownloadError(
          err instanceof Error
            ? err.message
            : 'Unable to download the Windows zip archive.'
        );
      } finally {
        if (downloadAbortRef.current === controller) {
          downloadAbortRef.current = null;
        }
        setDownloading(false);
      }
    },
    [buildState, onNotify]
  );

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/desktop-build/status', {
        cache: 'no-store',
      });
      if (!res.ok) {
        throw new Error('Unable to check Windows build status.');
      }
      const data = (await res.json()) as DesktopBuildStateResponse;
      setBuildState(data);
      setRequestError(null);

      if (data.status === 'ready' && shouldAutoDownloadRef.current) {
        shouldAutoDownloadRef.current = false;
        void triggerDownload(data);
      } else if (data.status === 'error') {
        shouldAutoDownloadRef.current = false;
      }
      return data;
    } catch (err) {
      setRequestError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the Windows build service.'
      );
      return null;
    } finally {
      setLoadingInitial(false);
    }
  }, [triggerDownload]);

  useEffect(() => {
    if (desktopMode) return;
    void fetchStatus();
  }, [desktopMode, fetchStatus]);

  useEffect(() => {
    if (desktopMode) return;
    if (buildState?.status !== 'building') {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      return;
    }

    pollTimerRef.current = window.setInterval(() => {
      void fetchStatus();
    }, 1000);

    return () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
    };
  }, [buildState?.status, desktopMode, fetchStatus]);

  const handleStartBuild = async (force = false) => {
    if (starting) return;
    if (force) {
      cancelDownload();
      setDownloadError(null);
      if (cachedBlobRef.current) {
        URL.revokeObjectURL(cachedBlobRef.current.url);
        cachedBlobRef.current = null;
      }
    }
    setStarting(true);
    setRequestError(null);
    shouldAutoDownloadRef.current = true;

    try {
      const res = await fetch('/api/desktop-build/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || 'Could not start Windows packaging.');
      }
      const data = (await res.json()) as DesktopBuildStateResponse;
      setBuildState(data);

      if (data.status === 'ready' && !force) {
        shouldAutoDownloadRef.current = false;
        void triggerDownload(data);
      } else {
        onNotify('Building VocaStudio for Windows...');
      }
    } catch (err) {
      shouldAutoDownloadRef.current = false;
      setRequestError(
        err instanceof Error
          ? err.message
          : 'Failed to start the Windows desktop build.'
      );
    } finally {
      setStarting(false);
    }
  };

  if (desktopMode) {
    return (
      <DesktopUpdaterPanel
        onOpenVst3={onOpenVst3}
        onNotify={onNotify}
      />
    );
  }

  const status: DesktopBuildStatus = buildState?.status || 'idle';
  const isBuilding = status === 'building';
  const isReady = status === 'ready';
  const isError = status === 'error';
  const stages = buildState?.stages || DEFAULT_STAGES;
  const progress = Math.max(0, Math.min(100, buildState?.progress ?? 0));
  const version = buildState?.version || APP_VERSION;
  const errorText = requestError || downloadError || buildState?.error || null;
  const entryCount = buildState?.entryCount ?? null;
  const readyBlobMatches =
    Boolean(cachedBlobRef.current) &&
    Boolean(buildState) &&
    cachedBlobRef.current?.key === buildArtifactKey(buildState!);

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-[#F1F5F9]">
            Windows Desktop App
          </h2>
          <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
            Windows x64 · v{version}
          </span>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Compile VocaStudio into a ready-to-run Windows zip containing{' '}
          <code className="font-mono text-[#CBD5E1]">VocaStudio.exe</code>—no terminal or coding setup needed.
        </p>
      </div>

      {/* Primary Action & Live Build Panel */}
      <div className="p-3.5 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
        {loadingInitial ? (
          <div className="flex items-center gap-2 py-2 text-xs text-[#94A3B8]">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#38BDF8] shrink-0" />
            <span>Checking existing Windows package...</span>
          </div>
        ) : (
          <>
            {isReady ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
                    <CheckCircle2 className="w-4 h-4 text-[#22C55E] shrink-0" />
                    <span>Package ready</span>
                  </div>
                  <span className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
                    {formatBytes(buildState?.fileSizeBytes ?? null)}
                  </span>
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#64748B] leading-snug">
                  {buildState?.fileName || 'VocaStudio-Windows-x64.zip'} · Built{' '}
                  {formatCompletedTime(buildState?.completedAt ?? null)}
                  {entryCount ? ` · ${entryCount} items` : ''}
                </div>

                {downloading ? (
                  <div className="p-2.5 rounded-md bg-[#0B0E14] border border-[#242D3D] space-y-2">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-[#CBD5E1] font-medium flex items-center gap-1.5 min-w-0 truncate">
                        <Loader2 className="w-3 h-3 animate-spin text-[#38BDF8] shrink-0" />
                        <span>Downloading &amp; verifying...</span>
                      </span>
                      <span className="font-mono tabular-nums text-[#38BDF8] shrink-0">
                        {downloadProgress}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded bg-[#161C28] overflow-hidden">
                      <div
                        className="h-full bg-[#38BDF8] transition-transform duration-150 origin-left"
                        style={{ transform: `scaleX(${downloadProgress / 100})` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[10px] font-mono tabular-nums text-[#64748B]">
                      <span>
                        {formatBytes(downloadedBytes)} / {formatBytes(downloadTotalBytes || buildState?.fileSizeBytes || 0)}
                      </span>
                      <button
                        type="button"
                        onClick={cancelDownload}
                        className="text-[#94A3B8] hover:text-[#F1F5F9] font-sans font-medium cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void triggerDownload(buildState ?? undefined)}
                    className="w-full py-2.5 px-3 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-4 h-4 shrink-0" />
                    <span>
                      {readyBlobMatches ? 'Save Verified Zip Again' : 'Download Windows Zip'}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={starting || downloading}
                  onClick={() => void handleStartBuild(true)}
                  className="w-full py-1.5 px-3 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[11px] font-medium text-[#CBD5E1] flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3 shrink-0" />
                  <span>Rebuild Fresh Copy</span>
                </button>

                {buildState?.manifestReady && (
                  <div className="pt-2 border-t border-[#242D3D] space-y-1.5">
                    <div className="flex items-center justify-between text-[10px] font-medium text-[#94A3B8]">
                      <span>Release Artifacts</span>
                      {buildState.patchSizeBytes ? (
                        <span className="font-mono tabular-nums text-[#64748B]">
                          Patch: {formatBytes(buildState.patchSizeBytes)}
                        </span>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <a
                        href="/api/desktop-update/patch"
                        download={buildState.patchFileName || 'app.asar'}
                        className="px-2 py-1 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[10px] font-mono text-[#CBD5E1] transition-colors"
                      >
                        app.asar
                      </a>
                      <a
                        href="/api/desktop-update/manifest"
                        download="update-manifest.json"
                        className="px-2 py-1 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[10px] font-mono text-[#CBD5E1] transition-colors"
                      >
                        update-manifest.json
                      </a>
                      <a
                        href="/api/desktop-update/checksums"
                        download="SHA256SUMS.txt"
                        className="px-2 py-1 rounded bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-[10px] font-mono text-[#CBD5E1] transition-colors"
                      >
                        SHA256SUMS.txt
                      </a>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={isBuilding || starting}
                  onClick={() => void handleStartBuild(isError)}
                  className="w-full py-2.5 px-3 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {isBuilding || starting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                      <span>Building Windows App...</span>
                    </>
                  ) : isError ? (
                    <>
                      <RefreshCw className="w-4 h-4 shrink-0" />
                      <span>Retry Build</span>
                    </>
                  ) : (
                    <>
                      <MonitorDown className="w-4 h-4 shrink-0" />
                      <span>Build &amp; Download Windows App</span>
                    </>
                  )}
                </button>
                {!isBuilding && !isError && (
                  <p className="text-[11px] text-[#64748B] leading-snug">
                    Your download starts automatically once packaging completes.
                  </p>
                )}
              </div>
            )}

            {(isBuilding || (isReady && (buildState?.elapsedSec ?? 0) > 0)) && (
              <div className="pt-2 border-t border-[#242D3D] space-y-2.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#CBD5E1] font-medium truncate">
                    {buildState?.stageLabel}
                  </span>
                  <span className="font-mono tabular-nums text-[#38BDF8] shrink-0">
                    {progress}%
                  </span>
                </div>
                <div className="h-1.5 w-full rounded bg-[#0B0E14] overflow-hidden">
                  <div
                    className={`h-full transition-transform duration-200 origin-left ${
                      isReady ? 'bg-[#22C55E]' : 'bg-[#38BDF8]'
                    }`}
                    style={{ transform: `scaleX(${progress / 100})` }}
                  />
                </div>
                <ul className="space-y-1.5">
                  {stages.map((stage) => (
                    <li
                      key={stage.index}
                      className="flex items-center gap-2 text-[11px]"
                    >
                      {stage.done ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                      ) : stage.active ? (
                        <Loader2 className="w-3.5 h-3.5 text-[#F59E0B] animate-spin shrink-0" />
                      ) : (
                        <Circle className="w-3.5 h-3.5 text-[#475569] shrink-0" />
                      )}
                      <span
                        className={
                          stage.done
                            ? 'text-[#CBD5E1]'
                            : stage.active
                            ? 'text-[#F1F5F9] font-medium'
                            : 'text-[#64748B]'
                        }
                      >
                        {stage.label}
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="text-[10px] font-mono tabular-nums text-[#64748B]">
                  Elapsed: {formatElapsed(buildState?.elapsedSec ?? 0)}
                </div>
              </div>
            )}

            {errorText && (
              <div
                role="alert"
                className="p-2.5 rounded-md bg-[#450A0A]/70 border border-[#DC2626]/70 text-[11px] text-[#FECACA] flex items-start gap-2"
              >
                <AlertCircle className="w-3.5 h-3.5 text-[#F87171] shrink-0 mt-0.5" />
                <span>{errorText}</span>
              </div>
            )}
          </>
        )}
      </div>

      {/* Simple 3-Step Launch Guide */}
      <div className="space-y-2 pt-1">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F1F5F9]">
          <HardDriveDownload className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>How to Run on Windows</span>
        </div>
        <ol className="space-y-1.5 text-[11px] text-[#94A3B8] list-decimal list-inside leading-relaxed">
          <li>Download the ready-to-run Windows zip archive.</li>
          <li>Extract the entire folder to your Desktop or Documents.</li>
          <li>
            Double-click <code className="font-mono text-[#CBD5E1]">VocaStudio.exe</code> to open the studio.
          </li>
        </ol>
        <p className="text-[10px] text-[#64748B] leading-snug">
          If Windows SmartScreen shows a notice for an unsigned indie app, select More info → Run anyway.
        </p>
      </div>

      {/* VST3 & DAW Compatibility Section */}
      <div className="pt-3 border-t border-[#242D3D] space-y-2">
        <h3 className="text-xs font-semibold text-[#F1F5F9]">
          VST3 &amp; DAW Compatibility
        </h3>
        <ul className="space-y-1.5 text-[11px] text-[#94A3B8] leading-snug">
          <li className="flex items-start gap-1.5">
            <span className="text-[#38BDF8]" aria-hidden="true">·</span>
            <span>Zero localhost ports or ASIO locks — runs cleanly beside any DAW.</span>
          </li>
          <li className="flex items-start gap-1.5">
            <span className="text-[#38BDF8]" aria-hidden="true">·</span>
            <span>Export Steinberg .vstpreset files for VocaStudio.vst3 in FL Studio &amp; Synthesizer V.</span>
          </li>
          <li className="flex items-start gap-1.5">
            <span className="text-[#38BDF8]" aria-hidden="true">·</span>
            <span>Native Open/Save dialogs for .vsp, .vstpreset, .mid, .svp, .ustx, .vpr, and .vsqx.</span>
          </li>
        </ul>
        <button
          type="button"
          onClick={onOpenVst3}
          className="w-full py-2 px-3 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-medium text-[#CBD5E1] flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Terminal className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
          <span>Open VST3</span>
        </button>
      </div>
    </div>
  );
}
