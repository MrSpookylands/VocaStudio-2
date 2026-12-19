import { app, type BrowserWindow } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  compareSemver,
  DEFAULT_PUBLISHED_WEB_URL,
  isSafeDownloadUrl,
  isValidGithubRepo,
  isValidSha256,
  normalizeBaseUrl,
  selectUpdateMode,
  type DesktopUpdateManifest,
  type DesktopUpdateMode,
  type DesktopUpdateSource,
  type DesktopUpdaterSettings,
  type DesktopUpdateStateSnapshot,
  type DesktopUpdateStatus,
} from '../shared/updateTypes';

interface PersistedUpdaterFile extends DesktopUpdaterSettings {
  pendingUpdatedFromVersion?: string | null;
  pendingTargetVersion?: string | null;
}

interface UpdateApplyConfig {
  targetPid: number;
  installDir: string;
  exePath: string;
  portableExePath: string | null;
  mode: 'patch' | 'full' | 'portable';
  payloadPath: string;
  expectedSha256: string;
  targetVersion: string;
  previousVersion: string;
  logPath: string;
  resultPath: string;
}

interface UpdateApplyResult {
  ok: boolean;
  mode?: string;
  targetVersion?: string;
  previousVersion?: string;
  message?: string;
  timestamp?: string;
}

const REQUEST_TIMEOUT_MS = 12_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_MANIFEST_BYTES = 1024 * 1024; // 1 MB
const MAX_PATCH_BYTES = 50 * 1024 * 1024; // 50 MB safety cap for app.asar
const MAX_ZIP_BYTES = 600 * 1024 * 1024; // 600 MB safety cap for full zip / portable exe

function getBakedDefaultWebUrl(): string {
  const envUrl = process.env.VOCASTUDIO_DEFAULT_WEB_URL || '';
  return normalizeBaseUrl(envUrl) || DEFAULT_PUBLISHED_WEB_URL;
}

function getBakedDefaultGithubRepo(): string {
  const envRepo = (process.env.VOCASTUDIO_GITHUB_REPO || '').trim();
  return isValidGithubRepo(envRepo) ? envRepo : '';
}

function getSettingsPath(): string {
  return path.join(app.getPath('userData'), 'updater-settings.json');
}

function getUpdatesDir(): string {
  return path.join(app.getPath('userData'), 'updates');
}

function getApplyLogPath(): string {
  return path.join(getUpdatesDir(), 'apply-update.log');
}

function getApplyResultPath(): string {
  return path.join(getUpdatesDir(), 'apply-update-result.json');
}

function getPortableExePath(): string | null {
  const raw = (process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (!raw || !raw.toLowerCase().endsWith('.exe')) return null;
  return path.resolve(raw);
}

function getWindowsPowerShellPath(): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const fullPath = path.join(
    systemRoot,
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe'
  );
  return fsSync.existsSync(fullPath) ? fullPath : 'powershell.exe';
}

function isDirWritable(dirPath: string): boolean {
  try {
    fsSync.accessSync(dirPath, fsSync.constants.W_OK);
    // Double-check with a tiny temp probe on Windows where accessSync can misreport ACLs
    if (process.platform === 'win32') {
      const probe = path.join(dirPath, `.vocastudio-write-test-${process.pid}`);
      fsSync.writeFileSync(probe, '');
      fsSync.unlinkSync(probe);
    }
    return true;
  } catch {
    return false;
  }
}

export function buildPowerShellSwapScript(): string {
  return [
    'param(',
    '  [string]$ConfigPath = $env:VOCASTUDIO_UPDATE_CONFIG',
    ')',
    '$ErrorActionPreference = "Stop"',
    'if (-not $ConfigPath -or -not (Test-Path -LiteralPath $ConfigPath)) {',
    '  Write-Error "Missing update config path."',
    '  exit 10',
    '}',
    '$cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json',
    '$logPath = [string]$cfg.logPath',
    '$resultPath = [string]$cfg.resultPath',
    'function Write-Log([string]$msg) {',
    '  $ts = (Get-Date).ToString("o")',
    '  $line = "[$ts] $msg"',
    '  try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch {}',
    '}',
    'function Write-Result([bool]$ok, [string]$message) {',
    '  $obj = @{',
    '    ok = $ok',
    '    mode = [string]$cfg.mode',
    '    targetVersion = [string]$cfg.targetVersion',
    '    previousVersion = [string]$cfg.previousVersion',
    '    message = $message',
    '    timestamp = (Get-Date).ToString("o")',
    '  }',
    '  try { $obj | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $resultPath -Encoding UTF8 } catch {}',
    '}',
    'function Invoke-WithRetry([string]$label, [scriptblock]$action, [int]$maxAttempts = 30, [int]$delayMs = 400) {',
    '  for ($i = 1; $i -le $maxAttempts; $i++) {',
    '    try {',
    '      & $action',
    '      return',
    '    } catch {',
    '      if ($i -eq $maxAttempts) {',
    '        throw "$label failed after $maxAttempts attempts: $($_.Exception.Message)"',
    '      }',
    '      if ($i -eq 1 -or ($i % 5) -eq 0) {',
    '        Write-Log "$label retry $i/$maxAttempts: $($_.Exception.Message)"',
    '      }',
    '      Start-Sleep -Milliseconds $delayMs',
    '    }',
    '  }',
    '}',
    'function Launch-App([string]$exe, [string]$workDir) {',
    '  Write-Log "Launching updated app: $exe (cwd: $workDir)"',
    '  try {',
    '    Start-Process -FilePath $exe -WorkingDirectory $workDir | Out-Null',
    '    return',
    '  } catch {',
    '    Write-Log "Start-Process failed ($($_.Exception.Message)); falling back to explorer.exe"',
    '  }',
    '  try {',
    '    Start-Process -FilePath "explorer.exe" -ArgumentList (\'"\' + $exe + \'"\') | Out-Null',
    '  } catch {',
    '    Write-Log "explorer.exe launch fallback failed: $($_.Exception.Message)"',
    '  }',
    '}',
    '$targetPid = [int]$cfg.targetPid',
    '$installDir = [IO.Path]::GetFullPath([string]$cfg.installDir).TrimEnd("\\")',
    '$exePath = [string]$cfg.exePath',
    '$portableExePath = [string]$cfg.portableExePath',
    '$mode = [string]$cfg.mode',
    '$payloadPath = [string]$cfg.payloadPath',
    '$expectedSha = ([string]$cfg.expectedSha256).ToLowerInvariant()',
    '$launchExe = if ($mode -eq "portable" -and $portableExePath) { $portableExePath } else { $exePath }',
    '$launchDir = [IO.Path]::GetDirectoryName($launchExe)',
    'Write-Log "=== VocaStudio updater started (mode=$mode, from=$($cfg.previousVersion) -> $($cfg.targetVersion)) ==="',
    'Write-Log "installDir=$installDir payload=$payloadPath launchExe=$launchExe"',
    '$deadline = (Get-Date).AddSeconds(30)',
    'while ((Get-Process -Id $targetPid -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) {',
    '  Start-Sleep -Milliseconds 250',
    '}',
    'if ($mode -ne "portable") {',
    '  $installPrefix = $installDir + "\\"',
    '  $subDeadline = (Get-Date).AddSeconds(12)',
    '  while ((Get-Date) -lt $subDeadline) {',
    '    $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {',
    '      try {',
    '        $p = $_.Path',
    '        $p -and $p.StartsWith($installPrefix, [System.StringComparison]::OrdinalIgnoreCase)',
    '      } catch { $false }',
    '    })',
    '    if ($running.Count -eq 0) { break }',
    '    if ((Get-Date) -ge $subDeadline.AddSeconds(-4)) {',
    '      foreach ($proc in $running) {',
    '        Write-Log "Stopping lingering app subprocess PID=$($proc.Id) ($($proc.ProcessName))"',
    '        try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}',
    '      }',
    '    }',
    '    Start-Sleep -Milliseconds 300',
    '  }',
    '} else {',
    '  # Give the NSIS portable wrapper a moment to clean up %TEMP%',
    '  Start-Sleep -Milliseconds 900',
    '}',
    'Start-Sleep -Milliseconds 350',
    'if (-not (Test-Path -LiteralPath $payloadPath)) {',
    '  Write-Log "ERROR: Staged payload not found: $payloadPath"',
    '  Write-Result $false "Staged update payload was missing before apply."',
    '  if (Test-Path -LiteralPath $launchExe) { Launch-App $launchExe $launchDir }',
    '  exit 1',
    '}',
    '$actualHash = (Get-FileHash -LiteralPath $payloadPath -Algorithm SHA256).Hash.ToLowerInvariant()',
    'if ($actualHash -ne $expectedSha) {',
    '  Write-Log "ERROR: SHA-256 mismatch expected=$expectedSha actual=$actualHash"',
    '  Write-Result $false "SHA-256 verification failed before applying update."',
    '  if (Test-Path -LiteralPath $launchExe) { Launch-App $launchExe $launchDir }',
    '  exit 2',
    '}',
    'try { Unblock-File -LiteralPath $payloadPath -ErrorAction SilentlyContinue } catch {}',
    '$resourcesDir = Join-Path $installDir "resources"',
    '$asarPath = Join-Path $resourcesDir "app.asar"',
    '$backupAsar = Join-Path $resourcesDir "app.asar.bak"',
    '$stagingAsar = Join-Path $resourcesDir "app.asar.staging"',
    '$backupExe = ""',
    'try {',
    '  if ($mode -eq "patch") {',
    '    if (-not (Test-Path -LiteralPath $resourcesDir)) {',
    '      throw "Resources folder not found at $resourcesDir"',
    '    }',
    '    Write-Log "Staging app.asar patch..."',
    '    Invoke-WithRetry "Copy staging app.asar" {',
    '      Copy-Item -LiteralPath $payloadPath -Destination $stagingAsar -Force',
    '    }',
    '    try { Unblock-File -LiteralPath $stagingAsar -ErrorAction SilentlyContinue } catch {}',
    '    if (Test-Path -LiteralPath $asarPath) {',
    '      Invoke-WithRetry "Backup app.asar" {',
    '        Copy-Item -LiteralPath $asarPath -Destination $backupAsar -Force',
    '      }',
    '    }',
    '    Write-Log "Swapping resources/app.asar..."',
    '    Invoke-WithRetry "Swap app.asar" {',
    '      try {',
    '        Move-Item -LiteralPath $stagingAsar -Destination $asarPath -Force',
    '      } catch {',
    '        Copy-Item -LiteralPath $stagingAsar -Destination $asarPath -Force',
    '        Remove-Item -LiteralPath $stagingAsar -Force -ErrorAction SilentlyContinue',
    '      }',
    '    }',
    '    $installedHash = (Get-FileHash -LiteralPath $asarPath -Algorithm SHA256).Hash.ToLowerInvariant()',
    '    if ($installedHash -ne $expectedSha) {',
    '      throw "Installed app.asar hash mismatch after swap ($installedHash != $expectedSha)"',
    '    }',
    '    Remove-Item -LiteralPath $payloadPath -Force -ErrorAction SilentlyContinue',
    '    Write-Log "Patch applied and verified successfully."',
    '  } elseif ($mode -eq "portable") {',
    '    if (-not $portableExePath) { throw "Portable executable path was not provided." }',
    '    $portableDir = [IO.Path]::GetDirectoryName($portableExePath)',
    '    $portableName = [IO.Path]::GetFileName($portableExePath)',
    '    $stagingExe = Join-Path $portableDir ("." + $portableName + ".new.tmp")',
    '    $backupExe = $portableExePath + ".bak"',
    '    Write-Log "Staging portable executable..."',
    '    Invoke-WithRetry "Copy staging portable exe" {',
    '      Copy-Item -LiteralPath $payloadPath -Destination $stagingExe -Force',
    '    }',
    '    try { Unblock-File -LiteralPath $stagingExe -ErrorAction SilentlyContinue } catch {}',
    '    if (Test-Path -LiteralPath $portableExePath) {',
    '      Invoke-WithRetry "Backup portable exe" {',
    '        Copy-Item -LiteralPath $portableExePath -Destination $backupExe -Force',
    '      }',
    '    }',
    '    Write-Log "Swapping portable executable..."',
    '    Invoke-WithRetry "Swap portable exe" {',
    '      try {',
    '        Move-Item -LiteralPath $stagingExe -Destination $portableExePath -Force',
    '      } catch {',
    '        Copy-Item -LiteralPath $stagingExe -Destination $portableExePath -Force',
    '        Remove-Item -LiteralPath $stagingExe -Force -ErrorAction SilentlyContinue',
    '      }',
    '    }',
    '    $installedExeHash = (Get-FileHash -LiteralPath $portableExePath -Algorithm SHA256).Hash.ToLowerInvariant()',
    '    if ($installedExeHash -ne $expectedSha) {',
    '      throw "Installed portable exe hash mismatch after swap."',
    '    }',
    '    Remove-Item -LiteralPath $payloadPath -Force -ErrorAction SilentlyContinue',
    '    Write-Log "Portable executable updated and verified successfully."',
    '  } else {',
    '    Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '    $extractRoot = Join-Path ([IO.Path]::GetDirectoryName($payloadPath)) ("extract-" + [Guid]::NewGuid().ToString("N"))',
    '    New-Item -ItemType Directory -Path $extractRoot -Force | Out-Null',
    '    $extractFull = [IO.Path]::GetFullPath($extractRoot).TrimEnd("\\") + "\\"',
    '    Write-Log "Extracting full update zip..."',
    '    $zip = [IO.Compression.ZipFile]::OpenRead($payloadPath)',
    '    try {',
    '      foreach ($entry in $zip.Entries) {',
    '        $destPath = [IO.Path]::GetFullPath((Join-Path $extractRoot $entry.FullName))',
    '        if (-not $destPath.StartsWith($extractFull, [System.StringComparison]::OrdinalIgnoreCase)) {',
    '          throw "Unsafe archive path detected."',
    '        }',
    '        if ($entry.FullName.EndsWith("/") -or $entry.FullName.EndsWith("\\")) {',
    '          New-Item -ItemType Directory -Path $destPath -Force | Out-Null',
    '        } else {',
    '          $parent = [IO.Path]::GetDirectoryName($destPath)',
    '          if ($parent -and -not (Test-Path -LiteralPath $parent)) {',
    '            New-Item -ItemType Directory -Path $parent -Force | Out-Null',
    '          }',
    '          [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $destPath, $true)',
    '        }',
    '      }',
    '    } finally {',
    '      $zip.Dispose()',
    '    }',
    '    $sourceRoot = $extractRoot',
    '    if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot "VocaStudio.exe"))) {',
    '      $subDir = Get-ChildItem -LiteralPath $extractRoot -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName "VocaStudio.exe") } | Select-Object -First 1',
    '      if (-not $subDir) { throw "VocaStudio.exe not found in extracted update archive." }',
    '      $sourceRoot = $subDir.FullName',
    '    }',
    '    if (Test-Path -LiteralPath $asarPath) {',
    '      Invoke-WithRetry "Backup app.asar" {',
    '        Copy-Item -LiteralPath $asarPath -Destination $backupAsar -Force',
    '      }',
    '    }',
    '    Write-Log "Copying updated files from $sourceRoot to $installDir..."',
    '    $srcTrim = [IO.Path]::GetFullPath($sourceRoot).TrimEnd("\\")',
    '    $allFiles = Get-ChildItem -LiteralPath $sourceRoot -Recurse -File',
    '    foreach ($f in $allFiles) {',
    '      $rel = $f.FullName.Substring($srcTrim.Length).TrimStart("\\", "/")',
    '      $dst = Join-Path $installDir $rel',
    '      $dstDir = [IO.Path]::GetDirectoryName($dst)',
    '      if ($dstDir -and -not (Test-Path -LiteralPath $dstDir)) {',
    '        New-Item -ItemType Directory -Path $dstDir -Force | Out-Null',
    '      }',
    '      Invoke-WithRetry ("Copy " + $rel) {',
    '        Copy-Item -LiteralPath $f.FullName -Destination $dst -Force',
    '      }',
    '      try { Unblock-File -LiteralPath $dst -ErrorAction SilentlyContinue } catch {}',
    '    }',
    '    Remove-Item -LiteralPath $extractRoot -Recurse -Force -ErrorAction SilentlyContinue',
    '    Remove-Item -LiteralPath $payloadPath -Force -ErrorAction SilentlyContinue',
    '    Write-Log "Full package updated successfully."',
    '  }',
    '  Write-Result $true ("Updated to v" + [string]$cfg.targetVersion + ".")',
    '} catch {',
    '  $errMsg = $_.Exception.Message',
    '  Write-Log "ERROR during update apply: $errMsg"',
    '  try { Remove-Item -LiteralPath $stagingAsar -Force -ErrorAction SilentlyContinue } catch {}',
    '  if ($mode -eq "portable" -and $backupExe -and (Test-Path -LiteralPath $backupExe)) {',
    '    Copy-Item -LiteralPath $backupExe -Destination $portableExePath -Force -ErrorAction SilentlyContinue',
    '  } elseif (Test-Path -LiteralPath $backupAsar) {',
    '    Copy-Item -LiteralPath $backupAsar -Destination $asarPath -Force -ErrorAction SilentlyContinue',
    '  }',
    '  Write-Result $false $errMsg',
    '  if (Test-Path -LiteralPath $launchExe) { Launch-App $launchExe $launchDir }',
    '  exit 3',
    '}',
    'if (Test-Path -LiteralPath $launchExe) {',
    '  Launch-App $launchExe $launchDir',
    '} else {',
    '  Write-Log "WARNING: Relaunch executable not found: $launchExe"',
    '}',
    'exit 0',
  ].join('\r\n');
}

function resolveAssetUrl(rawUrl: string | undefined, baseUrl: string): string | undefined {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return isSafeDownloadUrl(trimmed) ? trimmed : undefined;
    }
    const resolved = new URL(trimmed, `${baseUrl}/`).toString();
    return isSafeDownloadUrl(resolved) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function parseSha256Sums(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match) {
      map.set(path.basename(match[2].trim()), match[1].toLowerCase());
    }
  }
  return map;
}

export class DesktopUpdaterService {
  private getMainWindow: () => BrowserWindow | null;
  private status: DesktopUpdateStatus = 'idle';
  private sourceUsed: DesktopUpdateSource = null;
  private updateMode: DesktopUpdateMode = null;
  private availableManifest: DesktopUpdateManifest | null = null;
  private progressPercent = 0;
  private downloadedBytes = 0;
  private totalBytes = 0;
  private error: string | null = null;
  private lastNotice: string | null = null;
  private justUpdatedFromVersion: string | null = null;
  private stagedPayloadPath: string | null = null;
  private stagedSha256: string | null = null;
  private stagedMode: DesktopUpdateMode = null;
  private activeAbortController: AbortController | null = null;
  private settings: DesktopUpdaterSettings;

  constructor(getMainWindow: () => BrowserWindow | null) {
    this.getMainWindow = getMainWindow;
    this.settings = {
      webBaseUrl: getBakedDefaultWebUrl(),
      githubRepo: getBakedDefaultGithubRepo(),
      autoCheckOnLaunch: true,
      lastCheckedAt: null,
      skippedVersion: null,
    };
  }

  public async init(): Promise<void> {
    await this.loadSettings();
    const installedVersion = app.getVersion();

    // Read outcome of the last Windows update helper run (if any)
    try {
      const resultPath = getApplyResultPath();
      if (fsSync.existsSync(resultPath)) {
        const raw = await fs.readFile(resultPath, 'utf-8');
        const res = JSON.parse(raw) as UpdateApplyResult;
        await fs.rm(resultPath, { force: true }).catch(() => {});
        if (res.ok && res.previousVersion && res.previousVersion !== installedVersion) {
          this.justUpdatedFromVersion = res.previousVersion;
        } else if (!res.ok) {
          this.status = 'error';
          this.error = `Previous update did not finish: ${res.message || 'Unknown error'}. Check log: ${getApplyLogPath()}`;
        } else if (
          res.ok &&
          res.targetVersion &&
          res.targetVersion !== installedVersion &&
          compareSemver(res.targetVersion, installedVersion) > 0
        ) {
          this.status = 'error';
          this.error = `Update helper reported completion, but VocaStudio is still on v${installedVersion} instead of v${res.targetVersion}. Check log: ${getApplyLogPath()}`;
        }
      }
    } catch {
      // Ignore unreadable previous result marker
    }

    // Clean up backup after a successful launch on the new version
    const portableExe = getPortableExePath();
    if (this.justUpdatedFromVersion && this.justUpdatedFromVersion !== installedVersion) {
      const backupAsar = path.join(path.dirname(process.execPath), 'resources', 'app.asar.bak');
      await fs.rm(backupAsar, { force: true }).catch(() => {});
      if (portableExe) {
        await fs.rm(`${portableExe}.bak`, { force: true }).catch(() => {});
      }
    }

    this.emitState();

    if (this.settings.autoCheckOnLaunch) {
      setTimeout(() => {
        if (this.status === 'idle') {
          void this.checkForUpdates(true);
        }
      }, 4000);
    }
  }

  private async loadSettings(): Promise<void> {
    try {
      const raw = await fs.readFile(getSettingsPath(), 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PersistedUpdaterFile>;
      this.settings = {
        webBaseUrl:
          typeof parsed.webBaseUrl === 'string' && normalizeBaseUrl(parsed.webBaseUrl)
            ? normalizeBaseUrl(parsed.webBaseUrl)!
            : getBakedDefaultWebUrl(),
        githubRepo:
          typeof parsed.githubRepo === 'string' && isValidGithubRepo(parsed.githubRepo)
            ? parsed.githubRepo.trim()
            : getBakedDefaultGithubRepo(),
        autoCheckOnLaunch:
          typeof parsed.autoCheckOnLaunch === 'boolean'
            ? parsed.autoCheckOnLaunch
            : true,
        lastCheckedAt:
          typeof parsed.lastCheckedAt === 'string' ? parsed.lastCheckedAt : null,
        skippedVersion:
          typeof parsed.skippedVersion === 'string' ? parsed.skippedVersion : null,
      };

      const installedVersion = app.getVersion();
      if (
        typeof parsed.pendingUpdatedFromVersion === 'string' &&
        parsed.pendingUpdatedFromVersion !== installedVersion
      ) {
        this.justUpdatedFromVersion = parsed.pendingUpdatedFromVersion;
        await this.persistSettings(null, null);
      } else if (
        typeof parsed.pendingTargetVersion === 'string' &&
        parsed.pendingTargetVersion !== installedVersion &&
        compareSemver(parsed.pendingTargetVersion, installedVersion) > 0
      ) {
        this.lastNotice = `Previous update to v${parsed.pendingTargetVersion} did not apply (still running v${installedVersion}).`;
        await this.persistSettings(null, null);
      }
    } catch {
      // First run or unreadable settings file — keep defaults
    }
  }

  private async persistSettings(
    pendingUpdatedFromVersion?: string | null,
    pendingTargetVersion?: string | null
  ): Promise<void> {
    const payload: PersistedUpdaterFile = {
      ...this.settings,
      pendingUpdatedFromVersion:
        pendingUpdatedFromVersion === undefined
          ? null
          : pendingUpdatedFromVersion,
      pendingTargetVersion:
        pendingTargetVersion === undefined ? null : pendingTargetVersion,
    };
    const filePath = getSettingsPath();
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
  }

  public getState(): DesktopUpdateStateSnapshot {
    const portableExePath = getPortableExePath();
    const targetDir = portableExePath
      ? path.dirname(portableExePath)
      : path.dirname(process.execPath);

    return {
      installedVersion: app.getVersion(),
      installedElectronVersion: process.versions.electron || '',
      status: this.status,
      sourceUsed: this.sourceUsed,
      updateMode: this.updateMode,
      availableManifest: this.availableManifest,
      progressPercent: this.progressPercent,
      downloadedBytes: this.downloadedBytes,
      totalBytes: this.totalBytes,
      error: this.error,
      isPortableWritable: process.platform === 'win32' ? isDirWritable(targetDir) : false,
      isPortableExecutable: Boolean(portableExePath),
      portableExePath,
      lastUpdateLogPath: process.platform === 'win32' ? getApplyLogPath() : null,
      settings: { ...this.settings },
      justUpdatedFromVersion: this.justUpdatedFromVersion,
      lastNotice: this.lastNotice,
    };
  }

  private emitState(): void {
    const win = this.getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('vocastudio:updater-state-changed', this.getState());
    }
  }

  private async fetchJsonSafe(
    url: string,
    extraHeaders: Record<string, string> = {}
  ): Promise<{ ok: true; data: unknown } | { ok: false; reason: string }> {
    if (!isSafeDownloadUrl(url)) {
      return { ok: false, reason: 'Update URL must use HTTPS (or localhost for testing).' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': `VocaStudio-Desktop/${app.getVersion()}`,
          ...extraHeaders,
        },
        redirect: 'follow',
        signal: controller.signal,
      });

      if (!res.ok) {
        return {
          ok: false,
          reason:
            res.status === 401 || res.status === 403
              ? 'Update server requires sign-in.'
              : res.status === 404
              ? 'No update manifest published at this source yet.'
              : `Update source returned HTTP ${res.status}.`,
        };
      }

      const contentType = (res.headers.get('content-type') || '').toLowerCase();
      const text = await res.text();
      if (text.length > MAX_MANIFEST_BYTES) {
        return { ok: false, reason: 'Update manifest exceeded size safety limit.' };
      }

      if (contentType.includes('text/html') || text.trimStart().startsWith('<!')) {
        return {
          ok: false,
          reason: 'Published web URL returned a sign-in or HTML page instead of update metadata.',
        };
      }

      return { ok: true, data: JSON.parse(text) };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        return { ok: false, reason: 'Update check timed out.' };
      }
      return {
        ok: false,
        reason: err instanceof Error ? err.message : 'Unable to reach update source.',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchWebManifest(
    baseUrl: string
  ): Promise<{ manifest: DesktopUpdateManifest | null; notice?: string }> {
    const cleanBase = normalizeBaseUrl(baseUrl);
    if (!cleanBase) return { manifest: null, notice: 'Published web URL is not a valid HTTPS URL.' };

    const res = await this.fetchJsonSafe(`${cleanBase}/api/desktop-update/manifest`);
    if (!res.ok) return { manifest: null, notice: res.reason };

    const raw = res.data as Partial<DesktopUpdateManifest>;
    if (!raw || typeof raw.version !== 'string') {
      return { manifest: null, notice: 'Published web manifest is missing version info.' };
    }

    const manifest: DesktopUpdateManifest = {
      version: raw.version.trim().replace(/^v/i, ''),
      electronVersion: typeof raw.electronVersion === 'string' ? raw.electronVersion.trim() : '',
      minFullUpdateVersion:
        typeof raw.minFullUpdateVersion === 'string'
          ? raw.minFullUpdateVersion.trim()
          : undefined,
      releasedAt: typeof raw.releasedAt === 'string' ? raw.releasedAt : new Date().toISOString(),
      releaseNotes: Array.isArray(raw.releaseNotes)
        ? raw.releaseNotes.filter((n): n is string => typeof n === 'string').slice(0, 10)
        : [],
      patch: raw.patch
        ? {
            fileName: String(raw.patch.fileName || 'app.asar'),
            sizeBytes: Number(raw.patch.sizeBytes || 0),
            sha256: String(raw.patch.sha256 || '').toLowerCase(),
            url: resolveAssetUrl(raw.patch.url || '/api/desktop-update/patch', cleanBase),
          }
        : undefined,
      fullZip: raw.fullZip
        ? {
            fileName: String(raw.fullZip.fileName || 'VocaStudio-Windows-x64.zip'),
            sizeBytes: Number(raw.fullZip.sizeBytes || 0),
            sha256: String(raw.fullZip.sha256 || '').toLowerCase(),
            url: resolveAssetUrl(raw.fullZip.url || '/api/desktop-build/download', cleanBase),
          }
        : undefined,
      portableExe: raw.portableExe
        ? {
            fileName: String(raw.portableExe.fileName || 'VocaStudio-Portable.exe'),
            sizeBytes: Number(raw.portableExe.sizeBytes || 0),
            sha256: String(raw.portableExe.sha256 || '').toLowerCase(),
            url: resolveAssetUrl(raw.portableExe.url, cleanBase),
          }
        : undefined,
    };

    return { manifest };
  }

  private async fetchGithubManifest(
    repoSlug: string
  ): Promise<{ manifest: DesktopUpdateManifest | null; notice?: string }> {
    if (!isValidGithubRepo(repoSlug)) {
      return { manifest: null };
    }
    const apiUrl = `https://api.github.com/repos/${repoSlug.trim()}/releases/latest`;
    const res = await this.fetchJsonSafe(apiUrl, {
      Accept: 'application/vnd.github+json',
    });
    if (!res.ok) return { manifest: null, notice: `GitHub Releases: ${res.reason}` };

    const release = res.data as {
      tag_name?: string;
      published_at?: string;
      body?: string;
      assets?: Array<{
        name?: string;
        size?: number;
        browser_download_url?: string;
      }>;
    };

    const assets = Array.isArray(release.assets) ? release.assets : [];
    const manifestAsset = assets.find((a) => a.name === 'update-manifest.json');
    const patchAsset = assets.find((a) => a.name === 'app.asar');
    const zipAsset = assets.find((a) => a.name === 'VocaStudio-Windows-x64.zip');
    const portableAsset = assets.find((a) =>
      /^VocaStudio-Portable-.*\.exe$/i.test(a.name || '')
    );
    const sumsAsset = assets.find((a) => a.name === 'SHA256SUMS.txt');

    let sumsMap = new Map<string, string>();
    if (sumsAsset?.browser_download_url) {
      try {
        const sumsRes = await fetch(sumsAsset.browser_download_url, {
          headers: { 'User-Agent': `VocaStudio-Desktop/${app.getVersion()}` },
        });
        if (sumsRes.ok) {
          sumsMap = parseSha256Sums(await sumsRes.text());
        }
      } catch {
        // Continue with manifest hashes if SHA256SUMS.txt cannot be fetched
      }
    }

    if (manifestAsset?.browser_download_url) {
      const mRes = await this.fetchJsonSafe(manifestAsset.browser_download_url);
      if (mRes.ok && mRes.data && typeof (mRes.data as { version?: string }).version === 'string') {
        const raw = mRes.data as Partial<DesktopUpdateManifest>;
        const portableSha =
          (isValidSha256(raw.portableExe?.sha256)
            ? raw.portableExe!.sha256
            : undefined) ||
          (portableAsset?.name ? sumsMap.get(portableAsset.name) : undefined);

        return {
          manifest: {
            version: String(raw.version).trim().replace(/^v/i, ''),
            electronVersion:
              typeof raw.electronVersion === 'string' ? raw.electronVersion.trim() : '',
            minFullUpdateVersion:
              typeof raw.minFullUpdateVersion === 'string'
                ? raw.minFullUpdateVersion.trim()
                : undefined,
            releasedAt:
              typeof raw.releasedAt === 'string'
                ? raw.releasedAt
                : release.published_at || new Date().toISOString(),
            releaseNotes: Array.isArray(raw.releaseNotes)
              ? raw.releaseNotes.filter((n): n is string => typeof n === 'string').slice(0, 10)
              : [],
            patch:
              patchAsset?.browser_download_url && isValidSha256(raw.patch?.sha256)
                ? {
                    fileName: 'app.asar',
                    sizeBytes: patchAsset.size || Number(raw.patch?.sizeBytes || 0),
                    sha256: String(raw.patch?.sha256).toLowerCase(),
                    url: patchAsset.browser_download_url,
                  }
                : undefined,
            fullZip:
              zipAsset?.browser_download_url && isValidSha256(raw.fullZip?.sha256)
                ? {
                    fileName: 'VocaStudio-Windows-x64.zip',
                    sizeBytes: zipAsset.size || Number(raw.fullZip?.sizeBytes || 0),
                    sha256: String(raw.fullZip?.sha256).toLowerCase(),
                    url: zipAsset.browser_download_url,
                  }
                : undefined,
            portableExe:
              portableAsset?.browser_download_url && isValidSha256(portableSha)
                ? {
                    fileName: portableAsset.name || 'VocaStudio-Portable.exe',
                    sizeBytes: portableAsset.size || Number(raw.portableExe?.sizeBytes || 0),
                    sha256: portableSha!.toLowerCase(),
                    url: portableAsset.browser_download_url,
                  }
                : undefined,
          },
        };
      }
    }

    // Fallback: synthesize manifest directly from GitHub Release assets + SHA256SUMS.txt
    if (sumsMap.size === 0 || (!patchAsset && !zipAsset && !portableAsset)) {
      return {
        manifest: null,
        notice: 'GitHub release is missing update-manifest.json or SHA256SUMS.txt.',
      };
    }

    const tagVersion = String(release.tag_name || '').trim().replace(/^v/i, '');
    const notes = String(release.body || '')
      .split(/\r?\n/)
      .map((l) => l.replace(/^[-*]\s+/, '').trim())
      .filter(Boolean)
      .slice(0, 8);

    const patchSha = sumsMap.get('app.asar');
    const zipSha = sumsMap.get('VocaStudio-Windows-x64.zip');
    const portableSha = portableAsset?.name ? sumsMap.get(portableAsset.name) : undefined;

    return {
      manifest: {
        version: tagVersion,
        electronVersion: '',
        releasedAt: release.published_at || new Date().toISOString(),
        releaseNotes: notes,
        patch:
          patchAsset?.browser_download_url && isValidSha256(patchSha)
            ? {
                fileName: 'app.asar',
                sizeBytes: patchAsset.size || 0,
                sha256: patchSha!,
                url: patchAsset.browser_download_url,
              }
            : undefined,
        fullZip:
          zipAsset?.browser_download_url && isValidSha256(zipSha)
            ? {
                fileName: 'VocaStudio-Windows-x64.zip',
                sizeBytes: zipAsset.size || 0,
                sha256: zipSha!,
                url: zipAsset.browser_download_url,
              }
            : undefined,
        portableExe:
          portableAsset?.browser_download_url && isValidSha256(portableSha)
            ? {
                fileName: portableAsset.name || 'VocaStudio-Portable.exe',
                sizeBytes: portableAsset.size || 0,
                sha256: portableSha!,
                url: portableAsset.browser_download_url,
              }
            : undefined,
      },
    };
  }

  public async checkForUpdates(silent = false): Promise<DesktopUpdateStateSnapshot> {
    if (this.status === 'downloading' || this.status === 'verifying') {
      return this.getState();
    }

    this.status = 'checking';
    this.error = null;
    this.lastNotice = null;
    this.emitState();

    const notices: string[] = [];
    const candidates: Array<{ source: 'web' | 'github'; manifest: DesktopUpdateManifest }> = [];

    if (this.settings.webBaseUrl) {
      const webRes = await this.fetchWebManifest(this.settings.webBaseUrl);
      if (webRes.manifest) {
        candidates.push({ source: 'web', manifest: webRes.manifest });
      } else if (webRes.notice) {
        notices.push(webRes.notice);
      }
    }

    if (this.settings.githubRepo) {
      const ghRes = await this.fetchGithubManifest(this.settings.githubRepo);
      if (ghRes.manifest) {
        candidates.push({ source: 'github', manifest: ghRes.manifest });
      } else if (ghRes.notice) {
        notices.push(ghRes.notice);
      }
    }

    this.settings.lastCheckedAt = new Date().toISOString();
    await this.persistSettings(null, null).catch(() => {});

    if (candidates.length === 0) {
      this.status = silent ? 'idle' : 'error';
      this.error = silent
        ? null
        : notices.join(' ') || 'No update source is reachable right now.';
      this.lastNotice = notices[0] || null;
      this.emitState();
      return this.getState();
    }

    const installedVersion = app.getVersion();
    const installedElectron = process.versions.electron || '';
    const isPortableExecutable = Boolean(getPortableExePath());

    candidates.sort((a, b) => {
      const cmp = compareSemver(b.manifest.version, a.manifest.version);
      if (cmp !== 0) return cmp;
      const modeA = selectUpdateMode(a.manifest, installedVersion, installedElectron, {
        isPortableExecutable,
      });
      const modeB = selectUpdateMode(b.manifest, installedVersion, installedElectron, {
        isPortableExecutable,
      });
      if (modeA && !modeB) return -1;
      if (!modeA && modeB) return 1;
      return 0;
    });

    const best = candidates[0];

    if (compareSemver(best.manifest.version, installedVersion) <= 0) {
      this.status = 'up-to-date';
      this.sourceUsed = best.source;
      this.availableManifest = null;
      this.updateMode = null;
      this.lastNotice = notices.length > 0 ? notices[0] : null;
      this.emitState();
      return this.getState();
    }

    const mode = selectUpdateMode(best.manifest, installedVersion, installedElectron, {
      isPortableExecutable,
    });
    if (!mode) {
      this.status = 'error';
      this.error = isPortableExecutable
        ? `Found v${best.manifest.version}, but you are running the single-file Portable .exe and this source does not publish VocaStudio-Portable-${best.manifest.version}.exe. Add your GitHub Releases repo in Update Sources, or extract VocaStudio-Windows-x64.zip for fast in-app updates.`
        : `Found v${best.manifest.version}, but it is missing a verified download asset or SHA-256 checksum.`;
      this.emitState();
      return this.getState();
    }

    this.status = 'available';
    this.sourceUsed = best.source;
    this.availableManifest = best.manifest;
    this.updateMode = mode;
    this.lastNotice = notices.length > 0 ? notices[0] : null;
    this.emitState();
    return this.getState();
  }

  public async saveSettings(
    patch: Partial<Pick<DesktopUpdaterSettings, 'webBaseUrl' | 'githubRepo' | 'autoCheckOnLaunch'>>
  ): Promise<DesktopUpdateStateSnapshot> {
    if (typeof patch.webBaseUrl === 'string') {
      const trimmed = patch.webBaseUrl.trim();
      if (!trimmed) {
        this.settings.webBaseUrl = '';
      } else {
        const normalized = normalizeBaseUrl(trimmed);
        if (!normalized) {
          throw new Error('Published Web URL must start with https:// (or http://127.0.0.1 for local testing).');
        }
        this.settings.webBaseUrl = normalized;
      }
    }

    if (typeof patch.githubRepo === 'string') {
      const trimmed = patch.githubRepo.trim();
      if (!trimmed) {
        this.settings.githubRepo = '';
      } else if (!isValidGithubRepo(trimmed)) {
        throw new Error('GitHub repository must be formatted as owner/repo (for example: username/vocastudio).');
      } else {
        this.settings.githubRepo = trimmed;
      }
    }

    if (typeof patch.autoCheckOnLaunch === 'boolean') {
      this.settings.autoCheckOnLaunch = patch.autoCheckOnLaunch;
    }

    await this.persistSettings(null, null);
    this.emitState();
    return this.getState();
  }

  public async skipVersion(version: string | null): Promise<DesktopUpdateStateSnapshot> {
    this.settings.skippedVersion = version;
    await this.persistSettings(null, null);
    this.emitState();
    return this.getState();
  }

  public cancelDownload(): DesktopUpdateStateSnapshot {
    if (this.activeAbortController) {
      this.activeAbortController.abort();
      this.activeAbortController = null;
    }
    this.progressPercent = 0;
    this.downloadedBytes = 0;
    this.totalBytes = 0;
    this.status = this.availableManifest ? 'available' : 'idle';
    this.error = null;
    this.emitState();
    return this.getState();
  }

  public async downloadUpdate(): Promise<DesktopUpdateStateSnapshot> {
    if (!this.availableManifest || !this.updateMode) {
      throw new Error('No update is currently available to download.');
    }

    const mode = this.updateMode;
    const asset =
      mode === 'patch'
        ? this.availableManifest.patch
        : mode === 'portable'
        ? this.availableManifest.portableExe
        : this.availableManifest.fullZip;
    if (!asset?.url || !isSafeDownloadUrl(asset.url) || !isValidSha256(asset.sha256)) {
      throw new Error('Selected update asset URL or SHA-256 checksum is invalid.');
    }

    const maxBytes = mode === 'patch' ? MAX_PATCH_BYTES : MAX_ZIP_BYTES;
    const updatesDir = getUpdatesDir();
    await fs.mkdir(updatesDir, { recursive: true });
    const fileName =
      mode === 'patch'
        ? 'app.asar.new'
        : mode === 'portable'
        ? 'VocaStudio-Portable-update.exe'
        : 'VocaStudio-update.zip';
    const targetPath = path.join(updatesDir, fileName);
    const tmpPath = `${targetPath}.part`;
    await fs.rm(tmpPath, { force: true }).catch(() => {});

    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);

    this.status = 'downloading';
    this.error = null;
    this.progressPercent = 0;
    this.downloadedBytes = 0;
    this.totalBytes = asset.sizeBytes || 0;
    this.emitState();

    try {
      const res = await fetch(asset.url, {
        method: 'GET',
        headers: { 'User-Agent': `VocaStudio-Desktop/${app.getVersion()}` },
        redirect: 'follow',
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        throw new Error(`Update download failed (HTTP ${res.status}).`);
      }

      const contentLen = Number(res.headers.get('content-length') || 0);
      if (contentLen > 0) {
        if (contentLen > maxBytes) {
          throw new Error('Update file exceeded safety size limit.');
        }
        this.totalBytes = contentLen;
      }

      const handle = await fs.open(tmpPath, 'w');
      const hasher = crypto.createHash('sha256');
      let received = 0;
      let firstChunkBytes: Uint8Array | null = null;
      const reader = res.body.getReader();

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;

          received += value.byteLength;
          if (received > maxBytes) {
            throw new Error('Update download exceeded safety size limit.');
          }
          if (!firstChunkBytes) {
            firstChunkBytes = value.subarray(0, 4).slice();
          }

          hasher.update(value);
          await handle.write(value);
          this.downloadedBytes = received;
          if (this.totalBytes > 0) {
            this.progressPercent = Math.min(99, Math.round((received / this.totalBytes) * 100));
          }
          this.emitState();
        }
      } finally {
        await handle.close();
      }

      this.status = 'verifying';
      this.progressPercent = 100;
      this.emitState();

      if (mode === 'full') {
        if (
          !firstChunkBytes ||
          firstChunkBytes.byteLength < 4 ||
          firstChunkBytes[0] !== 0x50 ||
          firstChunkBytes[1] !== 0x4b ||
          firstChunkBytes[2] !== 0x03 ||
          firstChunkBytes[3] !== 0x04
        ) {
          throw new Error('Downloaded update archive is not a valid ZIP file.');
        }
      } else if (mode === 'portable') {
        if (
          !firstChunkBytes ||
          firstChunkBytes.byteLength < 2 ||
          firstChunkBytes[0] !== 0x4d ||
          firstChunkBytes[1] !== 0x5a
        ) {
          throw new Error('Downloaded portable update is not a valid Windows executable.');
        }
      }

      const actualHash = hasher.digest('hex').toLowerCase();
      if (actualHash !== asset.sha256.toLowerCase()) {
        throw new Error('SHA-256 integrity check failed. Refusing to install corrupted update.');
      }

      await fs.rm(targetPath, { force: true }).catch(() => {});
      await fs.rename(tmpPath, targetPath);

      this.stagedPayloadPath = targetPath;
      this.stagedSha256 = actualHash;
      this.stagedMode = mode;
      this.status = 'ready-to-install';
      this.emitState();
      return this.getState();
    } catch (err) {
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      if (controller.signal.aborted) {
        this.status = this.availableManifest ? 'available' : 'idle';
        this.progressPercent = 0;
        this.downloadedBytes = 0;
        this.emitState();
        return this.getState();
      }
      this.status = 'error';
      this.error = err instanceof Error ? err.message : 'Unable to download update.';
      this.emitState();
      return this.getState();
    } finally {
      clearTimeout(timer);
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
      }
    }
  }

  public async installAndRestart(): Promise<{ ok: boolean; error?: string }> {
    if (process.platform !== 'win32') {
      return {
        ok: false,
        error: 'Automatic in-place update swapping runs on Windows VocaStudio.exe builds.',
      };
    }

    if (
      !this.stagedPayloadPath ||
      !this.stagedSha256 ||
      !this.stagedMode ||
      !isValidSha256(this.stagedSha256)
    ) {
      return { ok: false, error: 'No verified update payload is staged yet.' };
    }

    const portableExePath = getPortableExePath();
    if (portableExePath && this.stagedMode !== 'portable') {
      return {
        ok: false,
        error:
          'You are running the single-file Portable .exe, so an app.asar patch cannot replace it. Update from GitHub Releases or extract VocaStudio-Windows-x64.zip.',
      };
    }

    const exePath = process.execPath;
    const installDir = path.dirname(exePath);
    const writeCheckDir =
      this.stagedMode === 'portable' && portableExePath
        ? path.dirname(portableExePath)
        : installDir;

    if (!isDirWritable(writeCheckDir)) {
      return {
        ok: false,
        error:
          'This VocaStudio folder is read-only (e.g. Program Files). Move VocaStudio to a writable folder or download the latest .zip manually.',
      };
    }

    const updatesDir = getUpdatesDir();
    const scriptPath = path.join(updatesDir, 'apply-update.ps1');
    const configPath = path.join(updatesDir, 'apply-update-config.json');
    const logPath = getApplyLogPath();
    const helperLogPath = path.join(updatesDir, 'apply-update-helper.log');
    const resultPath = getApplyResultPath();

    await fs.mkdir(updatesDir, { recursive: true });
    await fs.rm(resultPath, { force: true }).catch(() => {});

    const targetVersion = this.availableManifest?.version || '';
    const applyConfig: UpdateApplyConfig = {
      targetPid: process.pid,
      installDir,
      exePath,
      portableExePath,
      mode: this.stagedMode,
      payloadPath: this.stagedPayloadPath,
      expectedSha256: this.stagedSha256,
      targetVersion,
      previousVersion: app.getVersion(),
      logPath,
      resultPath,
    };

    await fs.writeFile(scriptPath, buildPowerShellSwapScript(), 'utf-8');
    await fs.writeFile(configPath, JSON.stringify(applyConfig, null, 2), 'utf-8');
    await this.persistSettings(app.getVersion(), targetVersion || null);

    const psExe = getWindowsPowerShellPath();
    let logFd: number | null = null;
    try {
      logFd = fsSync.openSync(helperLogPath, 'w');
    } catch {
      logFd = null;
    }

    const spawnResult = await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const done = (res: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      try {
        const child = spawn(
          psExe,
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            scriptPath,
          ],
          {
            detached: true,
            shell: false,
            windowsHide: true,
            cwd: updatesDir,
            env: {
              ...process.env,
              VOCASTUDIO_UPDATE_CONFIG: configPath,
            },
            stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore',
          }
        );

        child.once('error', (err) => {
          if (logFd !== null) {
            try { fsSync.closeSync(logFd); } catch {}
          }
          done({
            ok: false,
            error: `Could not launch Windows PowerShell updater: ${err.message}`,
          });
        });

        child.once('spawn', () => {
          child.unref();
          if (logFd !== null) {
            try { fsSync.closeSync(logFd); } catch {}
          }
          done({ ok: true });
        });
      } catch (err) {
        if (logFd !== null) {
          try { fsSync.closeSync(logFd); } catch {}
        }
        done({
          ok: false,
          error:
            err instanceof Error
              ? `Could not launch Windows PowerShell updater: ${err.message}`
              : 'Could not launch Windows PowerShell updater.',
        });
      }
    });

    if (!spawnResult.ok) {
      await this.persistSettings(null, null).catch(() => {});
      this.status = 'error';
      this.error = spawnResult.error || 'Unable to launch updater helper.';
      this.emitState();
      return spawnResult;
    }

    // Give Windows a brief moment to initialize PowerShell before releasing Electron locks
    setTimeout(() => {
      app.exit(0);
    }, 450);

    return { ok: true };
  }
}
