import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderArchive,
  Plug,
  Terminal,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  VST3_BUNDLE_FILENAME,
  VST3_CONTROLLER_CLASS_ID,
  VST3_PROCESSOR_CLASS_ID,
  VST3_SOURCE_ZIP_FILENAME,
  VST3_WIN_INSTALL_PATH,
  VST3_WIN_ZIP_FILENAME,
  type Vst3ArtifactStatus,
} from '../../shared/vst3Constants';
import type { ArrangementProject } from '../types/studio';
import {
  buildFLStudioPyScript,
  buildVst3PresetBytes,
  getExportFileName,
} from '../utils/exporters';
import { isDesktopApp, saveOutputFile } from '../utils/platform';

interface Vst3ModalProps {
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

function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function Vst3Modal({ project, onClose, onNotify }: Vst3ModalProps) {
  const [status, setStatus] = useState<Vst3ArtifactStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [previewAudioEnabled, setPreviewAudioEnabled] = useState(true);
  const [loopArrangement, setLoopArrangement] = useState(true);
  const [tempoSync, setTempoSync] = useState(true);
  const [clearExisting, setClearExisting] = useState(true);
  const [showPyScript, setShowPyScript] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const desktopMode = isDesktopApp();

  useEffect(() => {
    if (desktopMode) return;
    let active = true;
    setLoadingStatus(true);
    fetch('/api/vst3/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Vst3ArtifactStatus | null) => {
        if (active && data) setStatus(data);
      })
      .catch(() => {
        // Ignore status lookup failures when running offline
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, [desktopMode]);

  const activeNotes = useMemo(
    () => project.notes.filter((n) => !n.isBreath),
    [project.notes]
  );

  const scriptContent = useMemo(
    () => buildFLStudioPyScript(project, { clearExisting }),
    [project, clearExisting]
  );

  const handleExportPreset = async () => {
    setErrorMsg(null);
    try {
      const presetBytes = buildVst3PresetBytes(project, {
        previewAudioEnabled,
        loopArrangement,
        tempoSync,
      });
      const filename = getExportFileName(project, '.vstpreset');
      const res = await saveOutputFile({
        filename,
        data: presetBytes,
        mimeType: 'application/octet-stream',
        title: 'Export Steinberg VST3 Preset (.vstpreset)',
      });
      if (res.saved) {
        onNotify(
          `Saved ${filename} (${activeNotes.length} notes, ready for ${VST3_BUNDLE_FILENAME})`
        );
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to export .vstpreset file.'
      );
    }
  };

  const handleCopyClassId = async () => {
    const ok = await copyTextWithFallback(VST3_PROCESSOR_CLASS_ID);
    if (ok) {
      setCopiedId(true);
      onNotify('Copied VST3 Processor Class ID.');
      setTimeout(() => setCopiedId(false), 2000);
    }
  };

  const handleCopyScript = async () => {
    const ok = await copyTextWithFallback(scriptContent);
    if (ok) {
      setCopiedScript(true);
      onNotify('Copied FL Studio Piano Roll script to clipboard.');
      setTimeout(() => setCopiedScript(false), 2000);
    } else {
      setErrorMsg('Clipboard access was blocked. Use Download .pyscript instead.');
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

  const winBinaryReady = Boolean(status?.winBinaryReady);
  const githubReleaseUrl = status?.githubReleaseUrl || null;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B0E14]/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vst3-modal-title"
    >
      <div className="w-full max-w-2xl rounded-lg bg-[#111620] border border-[#242D3D] overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-5 py-4 border-b border-[#242D3D] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <Plug className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <div>
              <h2
                id="vst3-modal-title"
                className="font-display text-base font-semibold text-[#F1F5F9]"
              >
                VocaStudio VST3 Plugin
              </h2>
              <p className="text-xs text-[#94A3B8] mt-0.5">
                Native .vst3 integration for FL Studio, Synthesizer V, and any VST 3.7+ DAW — zero localhost ports.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close VST3 plugin modal"
            className="p-1.5 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          {/* Section 1: Export .vstpreset for VocaStudio.vst3 */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-xs font-semibold text-[#F1F5F9]">
                1. Export Arrangement Preset (.vstpreset)
              </h3>
              <span className="text-[11px] font-mono text-[#38BDF8] tabular-nums">
                {activeNotes.length} notes · {Math.round(project.bpm)} BPM · {project.timeSignature}
              </span>
            </div>

            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Exports a standard Steinberg <code className="font-mono text-[#CBD5E1]">.vstpreset</code> containing your melody, lyrics metadata, tempo, vibrato, and expression lanes in <code className="font-mono text-[#CBD5E1]">VSP1</code> format. Load it straight into <strong className="text-[#E2E8F0]">{VST3_BUNDLE_FILENAME}</strong> inside FL Studio, Patcher, or any VST3 host — no server or open ports required.
            </p>

            <div className="flex flex-wrap items-center gap-4 text-xs text-[#CBD5E1]">
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={tempoSync}
                  onChange={(e) => setTempoSync(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Sync to DAW tempo</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={loopArrangement}
                  onChange={(e) => setLoopArrangement(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Loop arrangement</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={previewAudioEnabled}
                  onChange={(e) => setPreviewAudioEnabled(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Guide preview audio</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[11px] font-mono text-[#64748B] truncate">
                  CID: {VST3_PROCESSOR_CLASS_ID}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyClassId()}
                  className="p-1 rounded text-[#94A3B8] hover:text-[#F1F5F9] cursor-pointer shrink-0"
                  title="Copy VST3 Processor Class ID"
                  aria-label="Copy VST3 Processor Class ID"
                >
                  {copiedId ? (
                    <Check className="w-3.5 h-3.5 text-[#22C55E]" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleExportPreset()}
                className="px-3.5 py-2 rounded bg-[#38BDF8] text-[#0B0E14] text-xs font-semibold hover:bg-[#7DD3FC] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export .vstpreset</span>
              </button>
            </div>
          </div>

          {/* Section 2: Get VocaStudio.vst3 Plugin Bundle */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-xs font-semibold text-[#F1F5F9]">
                2. Install {VST3_BUNDLE_FILENAME} (Windows x64)
              </h3>
              <span className="text-[11px] font-mono text-[#94A3B8]">
                {loadingStatus
                  ? 'Checking...'
                  : winBinaryReady
                  ? `Compiled · ${formatBytes(status?.winBinarySizeBytes ?? null)}`
                  : 'Built via GitHub Releases / CMake'}
              </span>
            </div>

            <p className="text-xs text-[#94A3B8] leading-relaxed">
              The compiled Windows <code className="font-mono text-[#CBD5E1]">{VST3_BUNDLE_FILENAME}</code> binary is automatically built with MSVC and the official Steinberg VST3 SDK on GitHub Releases (<code className="font-mono text-[#CBD5E1]">{VST3_WIN_ZIP_FILENAME}</code>). You can also download the complete C++17 source kit below to compile locally on Windows, macOS, or Linux.
            </p>

            <div className="flex flex-wrap items-center gap-2">
              {winBinaryReady && !desktopMode && (
                <a
                  href="/api/vst3/download"
                  download={VST3_WIN_ZIP_FILENAME}
                  className="px-3 py-1.5 rounded bg-[#22C55E] text-[#0B0E14] text-xs font-semibold hover:bg-[#4ADE80] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download {VST3_BUNDLE_FILENAME} (.zip)</span>
                </a>
              )}

              {!desktopMode && (
                <a
                  href="/api/vst3/source-zip"
                  download={VST3_SOURCE_ZIP_FILENAME}
                  className="px-3 py-1.5 rounded bg-[#1E293B] border border-[#334155] text-xs font-medium text-[#F1F5F9] hover:border-[#38BDF8] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FolderArchive className="w-3.5 h-3.5 text-[#38BDF8]" />
                  <span>Download C++ VST3 Source Kit</span>
                </a>
              )}

              {githubReleaseUrl && (
                <a
                  href={githubReleaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-xs font-medium text-[#CBD5E1] hover:border-[#38BDF8] flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>GitHub Releases</span>
                </a>
              )}
            </div>

            {desktopMode && (
              <p className="text-[11px] text-[#94A3B8] bg-[#0B0E14] border border-[#242D3D] rounded px-2.5 py-1.5 leading-relaxed">
                Download <code className="font-mono text-[#CBD5E1]">{VST3_WIN_ZIP_FILENAME}</code> from your published web app&apos;s VST3 tab or your GitHub Releases page, then extract <code className="font-mono text-[#CBD5E1]">{VST3_BUNDLE_FILENAME}</code> into your Windows VST3 folder.
              </p>
            )}

            <ol className="text-xs text-[#94A3B8] space-y-1.5 list-decimal list-inside leading-relaxed pt-1">
              <li>
                Extract and copy <code className="font-mono text-[#CBD5E1]">{VST3_BUNDLE_FILENAME}</code> into{' '}
                <code className="font-mono text-[#CBD5E1]">{VST3_WIN_INSTALL_PATH}</code>
              </li>
              <li>
                <strong className="text-[#E2E8F0]">FL Studio:</strong> open{' '}
                <span className="text-[#CBD5E1]">Options → Manage Plugins → Find installed plugins</span>, add <strong className="text-[#E2E8F0]">VocaStudio</strong> to the Channel Rack or Patcher, then load your exported <code className="font-mono text-[#CBD5E1]">.vstpreset</code> via the plugin wrapper menu.
              </li>
              <li>
                <strong className="text-[#E2E8F0]">Synthesizer V:</strong> pair <strong className="text-[#E2E8F0]">VocaStudio.vst3</strong> and the <strong className="text-[#E2E8F0]">Synthesizer V Studio Plugin</strong> in the same DAW (route MIDI Out from VocaStudio → Synthesizer V and turn off Guide Preview Audio), or export a <code className="font-mono text-[#CBD5E1]">.svp</code> file directly for standalone Synthesizer V Studio.
              </li>
            </ol>

            <div className="text-[11px] font-mono text-[#64748B] pt-1">
              Controller CID: {VST3_CONTROLLER_CLASS_ID}
            </div>
          </div>

          {/* Section 3: Optional FL Studio Piano Roll Script fallback */}
          <div className="p-4 rounded-md bg-[#161C28] border border-[#242D3D] space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setShowPyScript((prev) => !prev)}
                className="flex items-center gap-2 text-left cursor-pointer"
              >
                <Terminal className="w-4 h-4 text-[#F59E0B]" />
                <h3 className="text-xs font-semibold text-[#F1F5F9]">
                  3. Optional: FL Studio Piano Roll Script (.pyscript)
                </h3>
                <span className="text-[11px] text-[#64748B]">
                  {showPyScript ? 'Hide' : 'Show'}
                </span>
              </button>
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
                  <span>{copiedScript ? 'Copied' : 'Copy'}</span>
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

            {showPyScript && (
              <div className="space-y-2.5 pt-1">
                <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={clearExisting}
                    onChange={(e) => setClearExisting(e.target.checked)}
                    className="accent-[#38BDF8]"
                  />
                  <span>Clear existing Piano Roll notes before inserting</span>
                </label>
                <p className="text-[11px] text-[#94A3B8] leading-relaxed">
                  Drop into <code className="font-mono text-[#CBD5E1]">Documents/Image-Line/FL Studio/Settings/Piano roll scripts/</code> and run from <strong className="text-[#E2E8F0]">Tools → Scripts</strong> in FL Studio 21.1+ for direct Piano Roll note injection without loading a plugin.
                </p>
                <pre className="p-3 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] font-mono text-[#94A3B8] overflow-x-auto max-h-44 leading-relaxed">
                  {scriptContent}
                </pre>
              </div>
            )}
          </div>

          {errorMsg && (
            <p className="text-xs text-[#FCA5A5] bg-[#EF4444]/10 border border-[#EF4444]/30 rounded px-3 py-2">
              {errorMsg}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
