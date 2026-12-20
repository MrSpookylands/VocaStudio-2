import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  FileText,
  FolderOpen,
  Loader2,
  RefreshCw,
  RotateCw,
  Settings2,
  Terminal,
  X,
} from 'lucide-react';
import type { DesktopUpdateStateSnapshot } from '../../shared/updateTypes';
import { APP_VERSION } from '../data/patchNotes';

interface DesktopUpdaterPanelProps {
  onOpenVst3: () => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${mb.toFixed(0)} MB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function DesktopUpdaterPanel({
  onOpenVst3,
  onNotify,
}: DesktopUpdaterPanelProps) {
  const [updater, setUpdater] = useState<DesktopUpdateStateSnapshot | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [webUrlInput, setWebUrlInput] = useState('');
  const [githubRepoInput, setGithubRepoInput] = useState('');
  const [autoCheckInput, setAutoCheckInput] = useState(true);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    const api = window.vocastudioDesktop;
    if (!api?.getUpdaterState) return;
    let active = true;

    api
      .getUpdaterState()
      .then((snap) => {
        if (!active) return;
        setUpdater(snap);
        setWebUrlInput(snap.settings.webBaseUrl || '');
        setGithubRepoInput(snap.settings.githubRepo || '');
        setAutoCheckInput(snap.settings.autoCheckOnLaunch);
      })
      .catch(() => {
        // Ignore initial state fetch errors
      });

    const unsub = api.onUpdaterStateChanged((snap) => {
      if (!active) return;
      setUpdater(snap);
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  const installedVersion = updater?.installedVersion || APP_VERSION;
  const status = updater?.status || 'idle';
  const available = updater?.availableManifest || null;
  const mode = updater?.updateMode || null;
  const isChecking = status === 'checking';
  const isDownloading = status === 'downloading' || status === 'verifying';
  const isReadyToInstall = status === 'ready-to-install';
  const isAvailable = status === 'available' || isReadyToInstall || isDownloading;
  const recentLogLines = updater?.recentLogLines || [];
  const sourceLabel =
    updater?.sourceUsed === 'github'
      ? 'GitHub Releases'
      : updater?.sourceUsed === 'web'
      ? 'Published Web URL'
      : null;

  const activeAsset =
    mode === 'patch'
      ? available?.patch
      : mode === 'portable'
      ? available?.portableExe
      : mode === 'full'
      ? available?.fullZip
      : null;

  const handleCheckNow = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    setInstallError(null);
    try {
      const next = await api.checkForUpdates(false);
      setUpdater(next);
      if (next.status === 'up-to-date') {
        onNotify(`VocaStudio v${next.installedVersion} is up to date.`);
      } else if (next.status === 'available' && next.availableManifest) {
        onNotify(`Update v${next.availableManifest.version} is available.`);
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Unable to check for updates.');
    }
  };

  const handleDownload = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    setInstallError(null);
    try {
      const next = await api.downloadUpdate();
      setUpdater(next);
      if (next.status === 'ready-to-install' && next.availableManifest) {
        onNotify(`Update v${next.availableManifest.version} verified and ready to install.`);
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Update download failed.');
    }
  };

  const handleCancel = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    await api.cancelUpdateDownload();
  };

  const handleInstallAndRestart = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    setInstallError(null);
    setApplyingUpdate(true);
    try {
      const res = await api.installUpdateAndRestart();
      if (!res.ok) {
        setApplyingUpdate(false);
        setInstallError(res.error || 'Unable to launch Windows updater window.');
        setShowLog(true);
      }
    } catch (err) {
      setApplyingUpdate(false);
      setInstallError(
        err instanceof Error ? err.message : 'Unable to launch Windows updater window.'
      );
      setShowLog(true);
    }
  };

  const handleOpenUpdateLog = async () => {
    const api = window.vocastudioDesktop;
    if (!api?.openUpdateLog) return;
    const res = await api.openUpdateLog();
    if (!res.ok) {
      onNotify(res.error || 'Unable to open update log.');
    }
  };

  const handleOpenUpdatesFolder = async () => {
    const api = window.vocastudioDesktop;
    if (!api?.openUpdatesFolder) return;
    const res = await api.openUpdatesFolder();
    if (!res.ok) {
      onNotify(res.error || 'Unable to open updates folder.');
    }
  };

  const handleSaveSettings = async () => {
    const api = window.vocastudioDesktop;
    if (!api) return;
    setSettingsError(null);
    setSavingSettings(true);
    try {
      const next = await api.saveUpdaterSettings({
        webBaseUrl: webUrlInput,
        githubRepo: githubRepoInput,
        autoCheckOnLaunch: autoCheckInput,
      });
      setUpdater(next);
      setWebUrlInput(next.settings.webBaseUrl);
      setGithubRepoInput(next.settings.githubRepo);
      setAutoCheckInput(next.settings.autoCheckOnLaunch);
      onNotify('Saved update source settings.');
      const checked = await api.checkForUpdates(false);
      setUpdater(checked);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Invalid update source settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-display text-sm font-semibold text-[#F1F5F9]">
            Desktop App &amp; Updates
          </h2>
          <span className="text-[11px] font-mono tabular-nums text-[#38BDF8]">
            v{installedVersion}
          </span>
        </div>
        <p className="text-xs text-[#94A3B8] leading-relaxed">
          Check the published web app or GitHub Releases and apply verified updates right inside VocaStudio.exe.
        </p>
      </div>

      {/* Live Status Card */}
      <div
        className={`p-3.5 rounded-md bg-[#161C28] border space-y-2.5 ${
          isAvailable
            ? 'border-[#38BDF8]/60'
            : status === 'up-to-date'
            ? 'border-[#22C55E]/50'
            : status === 'error'
            ? 'border-[#EF4444]/50'
            : 'border-[#242D3D]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F1F5F9]">
            {isChecking || isDownloading ? (
              <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin shrink-0" />
            ) : isAvailable ? (
              <Download className="w-4 h-4 text-[#38BDF8] shrink-0" />
            ) : status === 'error' ? (
              <AlertCircle className="w-4 h-4 text-[#F87171] shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#22C55E] shrink-0" />
            )}
            <span>
              {status === 'checking'
                ? 'Checking for updates...'
                : status === 'downloading'
                ? `Downloading v${available?.version || ''}...`
                : status === 'verifying'
                ? 'Verifying SHA-256 checksum...'
                : status === 'ready-to-install'
                ? `Ready to install v${available?.version || ''}`
                : status === 'available'
                ? `Update available: v${available?.version || ''}`
                : status === 'up-to-date'
                ? 'Up to date'
                : status === 'error'
                ? 'Update needs attention'
                : 'Native desktop active'}
            </span>
          </div>
          {sourceLabel && (
            <span className="text-[10px] font-mono text-[#94A3B8]">
              {sourceLabel}
            </span>
          )}
        </div>

        <div className="text-[11px] font-mono tabular-nums text-[#94A3B8]">
          Windows x64 · v{installedVersion}
          {updater?.isPortableExecutable ? ' · Portable .exe' : ''}
          {available && mode && (
            <>
              {' '}
              ·{' '}
              {mode === 'patch'
                ? 'App Patch'
                : mode === 'portable'
                ? 'Portable Update'
                : 'Full Package'}{' '}
              ({formatBytes(activeAsset?.sizeBytes)})
            </>
          )}
        </div>

        {updater?.justUpdatedFromVersion &&
          updater.justUpdatedFromVersion !== installedVersion &&
          !isAvailable && (
            <p className="text-[11px] text-[#4ADE80] bg-[#22C55E]/10 border border-[#22C55E]/30 rounded px-2.5 py-1.5 leading-relaxed">
              Successfully updated from v{updater.justUpdatedFromVersion} to v{installedVersion}.
            </p>
          )}

        {updater?.isRunningFromTempZip && (
          <p className="text-[11px] text-[#F59E0B] bg-[#F59E0B]/10 border border-[#F59E0B]/30 rounded px-2.5 py-1.5 leading-relaxed">
            VocaStudio is running from a temporary ZIP preview folder. Extract VocaStudio-Windows-x64.zip to Desktop or Documents before applying updates.
          </p>
        )}

        {available && available.releaseNotes.length > 0 && (
          <ul className="space-y-1 pt-2 border-t border-[#242D3D] text-[11px] text-[#CBD5E1]">
            {available.releaseNotes.slice(0, 4).map((note, idx) => (
              <li key={idx} className="leading-snug flex items-start gap-1.5">
                <span className="text-[#38BDF8] shrink-0">·</span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
        )}

        {isDownloading && (
          <div className="space-y-1.5 pt-1">
            <div className="h-2 rounded-full bg-[#0B0E14] border border-[#242D3D] overflow-hidden">
              <div
                className="h-full bg-[#38BDF8] transition-all duration-150"
                style={{ width: `${Math.max(2, updater?.progressPercent ?? 0)}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#94A3B8]">
              <span>
                {formatBytes(updater?.downloadedBytes)}
                {updater?.totalBytes ? ` / ${formatBytes(updater.totalBytes)}` : ''}
              </span>
              <span>{updater?.progressPercent ?? 0}%</span>
            </div>
          </div>
        )}

        {(updater?.error || installError) && (
          <p className="text-[11px] text-[#FCA5A5] leading-relaxed">
            {installError || updater?.error}
          </p>
        )}

        {updater?.lastNotice && status !== 'error' && (
          <p className="text-[11px] text-[#F59E0B] leading-relaxed">
            {updater.lastNotice}
          </p>
        )}

        {updater && !updater.isPortableWritable && isReadyToInstall && (
          <p className="text-[11px] text-[#F59E0B] leading-relaxed">
            This folder appears read-only (for example Program Files). Move VocaStudio to a writable folder to install in place.
          </p>
        )}

        {/* Primary Action Buttons */}
        <div className="flex flex-wrap gap-2 pt-1">
          {isReadyToInstall ? (
            <button
              type="button"
              disabled={applyingUpdate}
              onClick={() => void handleInstallAndRestart()}
              className="flex-1 py-2 px-3 rounded-md bg-[#22C55E] text-[#0B0E14] hover:bg-[#4ADE80] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-70"
            >
              {applyingUpdate ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <RotateCw className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{applyingUpdate ? 'Launching Updater...' : 'Restart & Apply'}</span>
            </button>
          ) : isDownloading ? (
            <button
              type="button"
              onClick={() => void handleCancel()}
              className="flex-1 py-2 px-3 rounded-md bg-[#1E293B] border border-[#334155] text-[#F1F5F9] hover:border-[#EF4444] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5 shrink-0" />
              <span>Cancel Download</span>
            </button>
          ) : status === 'available' ? (
            <button
              type="button"
              onClick={() => void handleDownload()}
              className="flex-1 py-2 px-3 rounded-md bg-[#38BDF8] text-[#0B0E14] hover:bg-[#7DD3FC] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 shrink-0" />
              <span>Download v{available?.version}</span>
            </button>
          ) : null}

          <button
            type="button"
            disabled={isChecking || isDownloading}
            onClick={() => void handleCheckNow()}
            className="py-2 px-3 rounded-md bg-[#0B0E14] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-medium text-[#CBD5E1] flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${isChecking ? 'animate-spin' : ''}`} />
            <span>Check Now</span>
          </button>
        </div>

        {/* Update Diagnostics & Log Controls */}
        {(updater?.lastUpdateLogPath || recentLogLines.length > 0) && (
          <div className="pt-2 border-t border-[#242D3D] space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              {recentLogLines.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowLog((v) => !v)}
                  className="text-[11px] font-medium text-[#94A3B8] hover:text-[#F1F5F9] flex items-center gap-1 cursor-pointer"
                >
                  <FileText className="w-3 h-3 text-[#38BDF8]" />
                  <span>{showLog ? 'Hide Log' : 'View Log'}</span>
                </button>
              )}
              {window.vocastudioDesktop?.openUpdateLog && (
                <button
                  type="button"
                  onClick={() => void handleOpenUpdateLog()}
                  className="text-[11px] font-medium text-[#94A3B8] hover:text-[#38BDF8] cursor-pointer"
                >
                  Open Log File
                </button>
              )}
              {window.vocastudioDesktop?.openUpdatesFolder && (
                <button
                  type="button"
                  onClick={() => void handleOpenUpdatesFolder()}
                  className="text-[11px] font-medium text-[#94A3B8] hover:text-[#38BDF8] flex items-center gap-1 cursor-pointer"
                >
                  <FolderOpen className="w-3 h-3" />
                  <span>Open Updates Folder</span>
                </button>
              )}
            </div>

            {showLog && recentLogLines.length > 0 && (
              <pre className="p-2 rounded bg-[#0B0E14] border border-[#242D3D] text-[10px] font-mono text-[#CBD5E1] whitespace-pre-wrap break-all max-h-36 overflow-y-auto leading-relaxed">
                {recentLogLines.join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Collapsible Update Sources Settings */}
      <div className="rounded-md bg-[#161C28] border border-[#242D3D] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-[#F1F5F9] hover:bg-[#1C2434] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Settings2 className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span>Update Sources</span>
          </span>
          {showSettings ? (
            <ChevronUp className="w-3.5 h-3.5 text-[#94A3B8]" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-[#94A3B8]" />
          )}
        </button>

        {showSettings && (
          <div className="p-3.5 pt-2 border-t border-[#242D3D] space-y-3">
            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#CBD5E1]">
                Published Web URL
              </label>
              <input
                type="url"
                value={webUrlInput}
                onChange={(e) => setWebUrlInput(e.target.value)}
                placeholder="https://your-vocastudio-url.example"
                className="w-full px-2.5 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] font-mono text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div className="space-y-1">
              <label className="block text-[11px] font-medium text-[#CBD5E1]">
                GitHub Repository (optional)
              </label>
              <input
                type="text"
                value={githubRepoInput}
                onChange={(e) => setGithubRepoInput(e.target.value)}
                placeholder="owner/vocastudio"
                className="w-full px-2.5 py-1.5 rounded bg-[#0B0E14] border border-[#242D3D] text-[11px] font-mono text-[#CBD5E1] focus:outline-none focus:border-[#38BDF8]"
              />
              <p className="text-[10px] text-[#64748B]">
                Checks the latest GitHub Release automatically if the web URL is unreachable or requires sign-in.
              </p>
            </div>

            <label className="flex items-center gap-2 text-[11px] text-[#CBD5E1] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoCheckInput}
                onChange={(e) => setAutoCheckInput(e.target.checked)}
                className="accent-[#38BDF8]"
              />
              <span>Check for updates automatically on launch</span>
            </label>

            {settingsError && (
              <p className="text-[11px] text-[#FCA5A5]">{settingsError}</p>
            )}

            <button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleSaveSettings()}
              className="w-full py-1.5 px-3 rounded bg-[#1E293B] border border-[#334155] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] cursor-pointer disabled:opacity-60"
            >
              {savingSettings ? 'Saving & Checking...' : 'Save & Check Updates'}
            </button>
          </div>
        )}
      </div>

      {/* VST3 Plugin Integration */}
      <div className="pt-2 border-t border-[#242D3D] space-y-2.5">
        <div className="text-xs font-semibold text-[#F1F5F9]">
          VST3 Plugin Integration
        </div>
        <p className="text-[11px] text-[#94A3B8] leading-relaxed">
          Export standard Steinberg .vstpreset arrangements for VocaStudio.vst3 inside FL Studio, Synthesizer V, and other VST3 hosts with zero localhost ports.
        </p>
        <button
          type="button"
          onClick={onOpenVst3}
          className="w-full py-2 px-3 rounded-md bg-[#161C28] border border-[#242D3D] hover:border-[#38BDF8] text-xs font-semibold text-[#F1F5F9] flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap"
        >
          <Terminal className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
          <span>Open VST3</span>
        </button>
      </div>
    </div>
  );
}
