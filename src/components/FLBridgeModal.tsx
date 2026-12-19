import { Check, Copy, Download, Play, Square, Terminal, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { FlLocalServerStatus } from '../types/desktop';
import type { ArrangementProject } from '../types/studio';
import {
  buildFLStudioPyScript,
  buildFruityHtmlLauncher,
  getExportFileName,
} from '../utils/exporters';
import { isDesktopApp, saveOutputFile } from '../utils/platform';

interface FLBridgeModalProps {
  project: ArrangementProject;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback for restricted WebViews/iframes
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function FLBridgeModal({
  project,
  onClose,
  onNotify,
}: FLBridgeModalProps) {
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [clearExisting, setClearExisting] = useState(true);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverStatus, setServerStatus] = useState<FlLocalServerStatus>({
    running: false,
    url: null,
    port: null,
  });

  const desktopMode = isDesktopApp();
  const rawOrigin =
    typeof window !== 'undefined' ? window.location.origin : '';
  const defaultWebUrl =
    !desktopMode && rawOrigin.startsWith('http') ? rawOrigin : '';

  const [targetUrl, setTargetUrl] = useState(defaultWebUrl);
  const [urlError, setUrlError] = useState<string | null>(null);

  useEffect(() => {
    if (!desktopMode || !window.vocastudioDesktop?.getFlServerStatus) return;
    let active = true;
    window.vocastudioDesktop
      .getFlServerStatus()
      .then((status) => {
        if (!active) return;
        setServerStatus(status);
        if (status.running && status.url) {
          setTargetUrl(status.url);
        }
      })
      .catch(() => {
        // Ignore status lookup failures
      });
    return () => {
      active = false;
    };
  }, [desktopMode]);

  const scriptContent = useMemo(
    () => buildFLStudioPyScript(project, { clearExisting }),
    [project, clearExisting]
  );

  const isLocalhostCloudWarning =
    !desktopMode &&
    targetUrl.trim().length > 0 &&
    !targetUrl.includes('127.0.0.1') &&
    !targetUrl.includes('localhost') &&
    targetUrl.includes('.run.app');

  const handleToggleLocalServer = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    setServerBusy(true);
    setUrlError(null);
    try {
      const next = serverStatus.running
        ? await api.stopFlServer()
        : await api.startFlServer();
      setServerStatus(next);
      if (next.running && next.url) {
        setTargetUrl(next.url);
        onNotify(`Local FL Studio host running at ${next.url}`);
      } else if (next.error) {
        setUrlError(next.error);
      } else {
        onNotify('Local FL Studio host stopped.');
      }
    } catch (err) {
      setUrlError(
        err instanceof Error
          ? err.message
          : 'Unable to update local FL Studio host.'
      );
    } finally {
      setServerBusy(false);
    }
  };

  const handleCopyScript = async () => {
    const ok = await copyTextWithFallback(scriptContent);
    if (ok) {
      setCopiedScript(true);
      onNotify('Copied FL Studio Piano Roll script to clipboard.');
      setTimeout(() => setCopiedScript(false), 2000);
    } else {
      setUrlError('Clipboard access was blocked. Use Download .pyscript instead.');
    }
  };

  const handleDownloadScript = async () => {
    const filename = getExportFileName(project, '.pyscript');
    const res = await saveOutputFile({
      filename,
      data: scriptContent,
      mimeType: 'text/x-python',
    });
    if (res.saved) {
      onNotify(`Saved ${filename}`);
    }
  };

  const handleCopyUrl = async () => {
    const trimmed = targetUrl.trim();
    if (!isValidHttpUrl(trimmed)) {
      setUrlError(
        desktopMode && !serverStatus.running
          ? 'Start the Local FL Host first or enter a valid http(s):// URL.'
          : 'Enter a valid http:// or https:// URL first.'
      );
      return;
    }
    setUrlError(null);
    const ok = await copyTextWithFallback(trimmed);
    if (ok) {
      setCopiedUrl(true);
      onNotify('Copied VocaStudio URL for Fruity HTML NoteBook.');
      setTimeout(() => setCopiedUrl(false), 2000);
    } else {
      setUrlError('Clipboard access was blocked. Select and copy the URL manually.');
    }
  };

  const handleDownloadHtmlLauncher = async () => {
    const trimmed = targetUrl.trim();
    if (!isValidHttpUrl(trimmed)) {
      setUrlError(
        desktopMode && !serverStatus.running
          ? 'Start the Local FL Host first or enter a valid http(s):// URL.'
          : 'Enter a valid http:// or https:// URL first.'
      );
      return;
    }
    setUrlError(null);
    try {
      const html = buildFruityHtmlLauncher(trimmed);
      const res = await saveOutputFile({
        filename: 'vocastudio-fl-launcher.html',
        data: html,
        mimeType: 'text/html',
      });
      if (res.saved) {
        onNotify(
          'Saved Fruity HTML NoteBook launcher (vocastudio-fl-launcher.html)'
        );
      }
    } catch (err) {
      setUrlError(
        err instanceof Error ? err.message : 'Unable to save HTML launcher.'
      );
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0E14]/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fl-bridge-title"
    >
      <div className="w-full max-w-2xl rounded-lg bg-[#111620] border border-[#242D3D] overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#242D3D] flex items-center justify-between shrink-0">
          <div>
            <h2
              id="fl-bridge-title"
              className="font-display text-base font-semibold text-[#F1F5F9]"
            >
              FL Studio Integration &amp; Native Dock
            </h2>
            <p className="text-xs text-[#94A3B8] mt-0.5">
              Inject phrased notes into FL Studio Piano Roll or dock VocaStudio inside Fruity HTML NoteBook.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close FL Studio bridge modal"
            className="p-1.5 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-xs font-semibold text-[#F1F5F9]">
                1. Open Natively Inside FL Studio (Fruity HTML NoteBook)
              </h3>
              <span className="text-[11px] font-mono text-[#38BDF8]">
                {desktopMode
                  ? serverStatus.running
                    ? `Localhost Active · Port ${serverStatus.port}`
                    : 'Localhost Stopped'
                  : 'FL Studio Effect Slot'}
              </span>
            </div>

            <p className="text-xs text-[#94A3B8] leading-relaxed">
              {desktopMode ? (
                <>
                  For security, <strong className="text-[#E2E8F0]">VocaStudio.exe</strong> does not leave any network port open on startup. Click <strong className="text-[#E2E8F0]">Start Local Host</strong> to serve a loopback-only (<code className="font-mono text-[#CBD5E1]">127.0.0.1</code>) page that Fruity HTML NoteBook can load directly while VocaStudio Desktop stays open.
                </>
              ) : (
                <>
                  Load <strong className="text-[#E2E8F0]">Fruity HTML NoteBook</strong> on your Master or Vocal Mixer track, paste the studio URL (or load the launcher HTML file), and keep VocaStudio docked inside your <code className="font-mono text-[#CBD5E1]">.flp</code> project.
                </>
              )}
            </p>

            {isLocalhostCloudWarning && (
              <p className="text-[11px] text-[#F59E0B] bg-[#F59E0B]/10 border border-[#F59E0B]/30 rounded px-2.5 py-1.5 leading-relaxed">
                This cloud preview URL may require sign-in inside FL Studio&apos;s embedded browser. For offline/direct localhost docking, run the Windows Desktop app and click <strong>Start Local Host</strong>, or use option 2 (.pyscript) below.
              </p>
            )}

            {desktopMode && (
              <div className="flex items-center justify-between gap-3 rounded bg-[#0B0E14] border border-[#242D3D] px-3 py-2">
                <div className="text-xs text-[#CBD5E1] font-mono truncate">
                  {serverStatus.running && serverStatus.url
                    ? `Serving on ${serverStatus.url} (127.0.0.1 only)`
                    : 'Local FL Studio host is off (zero open ports)'}
                </div>
                <button
                  type="button"
                  disabled={serverBusy}
                  onClick={() => void handleToggleLocalServer()}
                  className={`px-3 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-60 ${
                    serverStatus.running
                      ? 'bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#FCA5A5] hover:bg-[#EF4444]/25'
                      : 'bg-[#22C55E] text-[#0B0E14] hover:bg-[#4ADE80]'
                  }`}
                >
                  {serverStatus.running ? (
                    <>
                      <Square className="w-3 h-3 fill-current" />
                      <span>{serverBusy ? 'Stopping...' : 'Stop Local Host'}</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3 h-3 fill-current" />
                      <span>{serverBusy ? 'Starting...' : 'Start Local Host'}</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="url"
                value={targetUrl}
                onChange={(e) => {
                  setTargetUrl(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                placeholder={
                  desktopMode
                    ? 'Click Start Local Host or paste http://127.0.0.1:3000'
                    : 'http://localhost:3000'
                }
                aria-label="Fruity HTML NoteBook URL"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-xs font-mono text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8]"
              />
              <button
                type="button"
                onClick={() => void handleCopyUrl()}
                disabled={!targetUrl.trim()}
                className="px-3 py-1.5 rounded bg-[#1E293B] border border-[#334155] text-xs font-medium text-[#F1F5F9] hover:border-[#38BDF8] flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                {copiedUrl ? (
                  <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedUrl ? 'Copied' : 'Copy URL'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleDownloadHtmlLauncher()}
                disabled={!targetUrl.trim()}
                className="px-3 py-1.5 rounded bg-[#38BDF8] text-[#0B0E14] text-xs font-semibold hover:bg-[#7DD3FC] flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                <span>HTML Launcher</span>
              </button>
            </div>

            {urlError && (
              <p className="text-[11px] text-[#FCA5A5]">{urlError}</p>
            )}
          </div>

          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-[#F59E0B]" />
                <h3 className="text-xs font-semibold text-[#F1F5F9]">
                  2. FL Studio Piano Roll Python Script (.pyscript)
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyScript()}
                  className="px-2.5 py-1 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] font-medium text-[#CBD5E1] hover:border-[#38BDF8] flex items-center gap-1 cursor-pointer"
                >
                  {copiedScript ? (
                    <Check className="w-3 h-3 text-[#22C55E]" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  <span>{copiedScript ? 'Copied' : 'Copy Script'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadScript()}
                  className="px-2.5 py-1 rounded bg-[#1E293B] border border-[#334155] text-[11px] font-medium text-[#F1F5F9] hover:border-[#38BDF8] flex items-center gap-1 cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>Download .pyscript</span>
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={clearExisting}
                onChange={(e) => setClearExisting(e.target.checked)}
                className="accent-[#38BDF8]"
              />
              <span>Clear existing Piano Roll notes before inserting</span>
            </label>

            <ol className="text-xs text-[#94A3B8] space-y-1 list-decimal list-inside">
              <li>
                Save the <code className="font-mono text-[#CBD5E1]">.pyscript</code> file into{' '}
                <code className="font-mono text-[#CBD5E1]">
                  Documents/Image-Line/FL Studio/Settings/Piano roll scripts/
                </code>
              </li>
              <li>
                Open your vocal channel&apos;s Piano Roll in FL Studio (v21.1+) and select{' '}
                <strong className="text-[#E2E8F0]">Tools → Scripts</strong>.
              </li>
              <li>
                Breath notes are assigned Color Group 3 (orange) for clean visual separation.
              </li>
            </ol>

            <pre className="p-3 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] font-mono text-[#94A3B8] overflow-x-auto max-h-48 leading-relaxed">
              {scriptContent}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
