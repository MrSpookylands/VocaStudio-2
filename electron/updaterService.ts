import { app, shell, type BrowserWindow } from 'electron';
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

export interface UpdateApplyConfig {
  targetPid: number;
  installDir: string;
  exePath: string;
  portableExePath: string | null;
  mode: 'patch' | 'full' | 'portable';
  payloadPath: string;
  expectedSha256: string;
  expectedSizeBytes: number;
  targetVersion: string;
  previousVersion: string;
  logPath: string;
  resultPath: string;
  startedFlagPath: string;
  updatesDir: string;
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
const HANDSHAKE_PRIMARY_TIMEOUT_MS = 6_000;
const HANDSHAKE_SHELL_OPEN_TIMEOUT_MS = 6_000;
const HANDSHAKE_FALLBACK_TIMEOUT_MS = 5_000;
const HANDSHAKE_POLL_INTERVAL_MS = 150;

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

function getApplyStartedFlagPath(): string {
  return path.join(getUpdatesDir(), 'apply-update-started.flag');
}

function getPortableExePath(): string | null {
  const raw = (process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (!raw || !raw.toLowerCase().endsWith('.exe')) return null;
  return path.resolve(raw);
}

function getWindowsSystemExe(name: string): string {
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';
  const fullPath = path.join(systemRoot, 'System32', name);
  return fsSync.existsSync(fullPath) ? fullPath : name;
}

export function isRunningFromTempZipPath(exePath: string): boolean {
  const normalized = exePath.replace(/\//g, '\\').toLowerCase();
  if (!normalized) return false;
  return (
    /\\temp\\temp\d+_.*\.zip\\/i.test(normalized) ||
    /\\temp\\rar\$/i.test(normalized) ||
    /\\temp\\7zo/i.test(normalized) ||
    /\\temp\\wz[0-9a-f]{4}/i.test(normalized) ||
    /\\inetcache\\/i.test(normalized)
  );
}

function sanitizeVersionToken(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .replace(/[^0-9A-Za-z._-]/g, '')
    .slice(0, 32);
}

function escapeCmdSetValue(raw: string): string {
  return String(raw || '')
    .replace(/[\r\n"]/g, '')
    .replace(/%/g, '%%')
    .trim();
}

export function serializeUpdateApplyConfig(cfg: UpdateApplyConfig): string {
  const lines = [
    '@echo off',
    `set "VS_PID=${Math.max(0, Math.floor(cfg.targetPid))}"`,
    `set "VS_INSTALL_DIR=${escapeCmdSetValue(cfg.installDir).replace(/[\\/]+$/, '')}"`,
    `set "VS_EXE_PATH=${escapeCmdSetValue(cfg.exePath)}"`,
    `set "VS_PORTABLE_EXE=${escapeCmdSetValue(cfg.portableExePath || '')}"`,
    `set "VS_MODE=${cfg.mode}"`,
    `set "VS_PAYLOAD=${escapeCmdSetValue(cfg.payloadPath)}"`,
    `set "VS_EXPECTED_SHA=${escapeCmdSetValue(cfg.expectedSha256).toLowerCase()}"`,
    `set "VS_EXPECTED_SIZE=${Math.max(0, Math.floor(cfg.expectedSizeBytes))}"`,
    `set "VS_TARGET_VER=${sanitizeVersionToken(cfg.targetVersion)}"`,
    `set "VS_PREV_VER=${sanitizeVersionToken(cfg.previousVersion)}"`,
    `set "VS_LOG=${escapeCmdSetValue(cfg.logPath)}"`,
    `set "VS_RESULT=${escapeCmdSetValue(cfg.resultPath)}"`,
    `set "VS_STARTED=${escapeCmdSetValue(cfg.startedFlagPath)}"`,
    `set "VS_UPDATES_DIR=${escapeCmdSetValue(cfg.updatesDir).replace(/[\\/]+$/, '')}"`,
  ];
  return lines.join('\r\n') + '\r\n';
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

/**
 * Generates an ASCII-safe, PowerShell-free Windows batch updater helper.
 * Writes the startup handshake immediately on entry via %~dp0, loads configuration via
 * call "%CFG_FILE%" with delayed expansion disabled (safe for spaces, parentheses, &, !, and %),
 * and avoids multi-line parenthesized blocks around user-provided paths.
 */
export function buildWindowsCmdUpdaterScript(): string {
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    '> "%~dp0apply-update-started.flag" echo STARTED',
    '>> "%~dp0apply-update.log" echo [%DATE% %TIME%] apply-update.cmd started (arg1=%~1)',
    'title VocaStudio Updater',
    'color 0F',
    '',
    'set "CFG_FILE=%~1"',
    'if "%CFG_FILE%"=="" set "CFG_FILE=%~dp0apply-update-config.cmd"',
    'if exist "%CFG_FILE%" goto load_cfg',
    '>> "%~dp0apply-update.log" echo [%DATE% %TIME%] ERROR: Update configuration file not found: %CFG_FILE%',
    'echo [ERROR] Update configuration file not found:',
    'echo   %CFG_FILE%',
    'echo.',
    'pause',
    'exit /b 10',
    '',
    ':load_cfg',
    'call "%CFG_FILE%"',
    'if errorlevel 1 (',
    '  >> "%~dp0apply-update.log" echo [%DATE% %TIME%] ERROR: Failed to load config file.',
    '  echo [ERROR] Failed to load update configuration file.',
    '  pause',
    '  exit /b 11',
    ')',
    '',
    'set "VS_LAUNCH_EXE=%VS_EXE_PATH%"',
    'if "%VS_MODE%"=="portable" if not "%VS_PORTABLE_EXE%"=="" set "VS_LAUNCH_EXE=%VS_PORTABLE_EXE%"',
    'set "VS_LAUNCH_DIR="',
    'if defined VS_LAUNCH_EXE for %%I in ("%VS_LAUNCH_EXE%") do set "VS_LAUNCH_DIR=%%~dpI"',
    'if defined VS_LAUNCH_DIR if "%VS_LAUNCH_DIR:~-1%"=="\\" set "VS_LAUNCH_DIR=%VS_LAUNCH_DIR:~0,-1%"',
    '',
    'title VocaStudio Updater v%VS_TARGET_VER%',
    'echo ============================================================',
    'echo   VocaStudio Updater  (v%VS_PREV_VER% -^> v%VS_TARGET_VER%)',
    'echo ============================================================',
    'echo.',
    '',
    'if defined VS_STARTED > "%VS_STARTED%" echo STARTED',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] === VocaStudio updater started mode=%VS_MODE% from=%VS_PREV_VER% to=%VS_TARGET_VER% ===',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] installDir=%VS_INSTALL_DIR%',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] payload=%VS_PAYLOAD%',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] launchExe=%VS_LAUNCH_EXE%',
    '',
    'set "VS_ERR_MSG="',
    'set "VS_DID_BACKUP=0"',
    'set "VS_RESOURCES=%VS_INSTALL_DIR%\\resources"',
    'set "VS_ASAR=%VS_RESOURCES%\\app.asar"',
    'set "VS_ASAR_BAK=%VS_RESOURCES%\\app.asar.bak"',
    'set "VS_ASAR_STG=%VS_RESOURCES%\\app.asar.staging"',
    'set "VS_PORTABLE_BAK=%VS_PORTABLE_EXE%.bak"',
    'set "VS_PORTABLE_STG=%VS_PORTABLE_EXE%.staging.new"',
    'set "VS_EXTRACT_DIR=%VS_UPDATES_DIR%\\extract-%VS_TARGET_VER%"',
    '',
    'echo [1/5] Waiting for VocaStudio to close...',
    'set /a VS_WAIT=0',
    ':wait_pid',
    'set /a VS_WAIT+=1',
    'tasklist /FI "PID eq %VS_PID%" /NH 2>NUL | findstr /R /C:" %VS_PID% " >NUL',
    'if errorlevel 1 goto pid_closed',
    'if %VS_WAIT% GEQ 60 (',
    '  if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] WARNING: PID %VS_PID% still running after 30s; proceeding with retry loop.',
    '  goto pid_closed',
    ')',
    'ping -n 2 127.0.0.1 >NUL',
    'goto wait_pid',
    '',
    ':pid_closed',
    'rem Wait briefly so Chromium GPU helpers and Electron single-instance lock release cleanly.',
    'ping -n 3 127.0.0.1 >NUL',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Main process exited; checking staged payload.',
    '',
    'if not exist "%VS_PAYLOAD%" (',
    '  set "VS_ERR_MSG=Staged update file was missing before install."',
    '  goto fail',
    ')',
    '',
    'call :compute_sha256 "%VS_PAYLOAD%" VS_ACTUAL_SHA',
    'if defined VS_ACTUAL_SHA (',
    '  if /I not "%VS_ACTUAL_SHA%"=="%VS_EXPECTED_SHA%" (',
    '    if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] ERROR: Staged SHA-256 mismatch expected=%VS_EXPECTED_SHA% actual=%VS_ACTUAL_SHA%',
    '    set "VS_ERR_MSG=SHA-256 integrity check failed before applying update."',
    '    goto fail',
    '  )',
    '  if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Verified staged SHA-256.',
    ')',
    '',
    'if "%VS_MODE%"=="patch" goto do_patch',
    'if "%VS_MODE%"=="portable" goto do_portable',
    'if "%VS_MODE%"=="full" goto do_full',
    'set "VS_ERR_MSG=Unknown update mode requested."',
    'goto fail',
    '',
    ':do_patch',
    'echo [2/5] Backing up current version...',
    'if not exist "%VS_RESOURCES%\\" (',
    '  set "VS_ERR_MSG=Resources folder not found next to VocaStudio.exe."',
    '  goto fail',
    ')',
    'if exist "%VS_ASAR%" (',
    '  copy /Y "%VS_ASAR%" "%VS_ASAR_BAK%" >NUL 2>&1',
    '  if not errorlevel 1 set "VS_DID_BACKUP=1"',
    ')',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Backup complete (flag=%VS_DID_BACKUP%).',
    '',
    'echo [3/5] Installing verified update patch...',
    'set /a VS_TRY=0',
    ':patch_retry',
    'set /a VS_TRY+=1',
    'copy /Y "%VS_PAYLOAD%" "%VS_ASAR_STG%" >NUL 2>&1',
    'if errorlevel 1 (',
    '  if %VS_TRY% GEQ 20 (',
    '    set "VS_ERR_MSG=Could not stage app.asar in resources folder (locked or read-only)."',
    '    goto rollback',
    '  )',
    '  if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Stage retry %VS_TRY%/20...',
    '  ping -n 2 127.0.0.1 >NUL',
    '  goto patch_retry',
    ')',
    '',
    'set /a VS_SWAP_TRY=0',
    ':patch_swap_retry',
    'set /a VS_SWAP_TRY+=1',
    'move /Y "%VS_ASAR_STG%" "%VS_ASAR%" >NUL 2>&1',
    'if errorlevel 1 (',
    '  copy /Y "%VS_ASAR_STG%" "%VS_ASAR%" >NUL 2>&1',
    '  if errorlevel 1 (',
    '    if %VS_SWAP_TRY% GEQ 20 (',
    '      set "VS_ERR_MSG=Could not replace resources\\app.asar (file locked or access denied)."',
    '      goto rollback',
    '    )',
    '    if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Swap retry %VS_SWAP_TRY%/20...',
    '    ping -n 2 127.0.0.1 >NUL',
    '    goto patch_swap_retry',
    '  )',
    '  del /F /Q "%VS_ASAR_STG%" >NUL 2>&1',
    ')',
    '',
    'echo [4/5] Verifying installed update...',
    'if not exist "%VS_ASAR%" (',
    '  set "VS_ERR_MSG=Installed app.asar was missing after swap."',
    '  goto rollback',
    ')',
    'call :compute_sha256 "%VS_ASAR%" VS_INSTALLED_SHA',
    'if not defined VS_INSTALLED_SHA goto verify_patch_size',
    'if /I not "%VS_INSTALLED_SHA%"=="%VS_EXPECTED_SHA%" (',
    '  if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] ERROR: Installed SHA-256 mismatch expected=%VS_EXPECTED_SHA% actual=%VS_INSTALLED_SHA%',
    '  set "VS_ERR_MSG=Installed app.asar checksum mismatch after swap."',
    '  goto rollback',
    ')',
    'goto patch_verified',
    '',
    ':verify_patch_size',
    'for %%F in ("%VS_ASAR%") do set "VS_INSTALLED_SIZE=%%~zF"',
    'if not "%VS_EXPECTED_SIZE%"=="0" if not "%VS_INSTALLED_SIZE%"=="%VS_EXPECTED_SIZE%" (',
    '  set "VS_ERR_MSG=Installed app.asar size mismatch after swap."',
    '  goto rollback',
    ')',
    '',
    ':patch_verified',
    'del /F /Q "%VS_PAYLOAD%" >NUL 2>&1',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Patch applied and verified successfully.',
    'goto success',
    '',
    ':do_portable',
    'echo [2/5] Backing up current portable executable...',
    'if "%VS_PORTABLE_EXE%"=="" (',
    '  set "VS_ERR_MSG=Portable executable path was missing."',
    '  goto fail',
    ')',
    'if exist "%VS_PORTABLE_EXE%" (',
    '  copy /Y "%VS_PORTABLE_EXE%" "%VS_PORTABLE_BAK%" >NUL 2>&1',
    '  if not errorlevel 1 set "VS_DID_BACKUP=1"',
    ')',
    'echo [3/5] Installing portable update...',
    'set /a VS_TRY=0',
    ':portable_retry',
    'set /a VS_TRY+=1',
    'copy /Y "%VS_PAYLOAD%" "%VS_PORTABLE_STG%" >NUL 2>&1',
    'if errorlevel 1 (',
    '  if %VS_TRY% GEQ 20 (',
    '    set "VS_ERR_MSG=Could not stage portable executable (locked or read-only)."',
    '    goto rollback',
    '  )',
    '  ping -n 2 127.0.0.1 >NUL',
    '  goto portable_retry',
    ')',
    'move /Y "%VS_PORTABLE_STG%" "%VS_PORTABLE_EXE%" >NUL 2>&1',
    'if errorlevel 1 (',
    '  copy /Y "%VS_PORTABLE_STG%" "%VS_PORTABLE_EXE%" >NUL 2>&1',
    '  if errorlevel 1 (',
    '    set "VS_ERR_MSG=Could not replace portable executable."',
    '    goto rollback',
    '  )',
    '  del /F /Q "%VS_PORTABLE_STG%" >NUL 2>&1',
    ')',
    'echo [4/5] Verifying installed portable executable...',
    'call :compute_sha256 "%VS_PORTABLE_EXE%" VS_INSTALLED_SHA',
    'if defined VS_INSTALLED_SHA (',
    '  if /I not "%VS_INSTALLED_SHA%"=="%VS_EXPECTED_SHA%" (',
    '    set "VS_ERR_MSG=Installed portable executable checksum mismatch."',
    '    goto rollback',
    '  )',
    ')',
    'del /F /Q "%VS_PAYLOAD%" >NUL 2>&1',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Portable executable updated and verified.',
    'goto success',
    '',
    ':do_full',
    'echo [2/5] Backing up current app bundle...',
    'if exist "%VS_ASAR%" (',
    '  copy /Y "%VS_ASAR%" "%VS_ASAR_BAK%" >NUL 2>&1',
    '  if not errorlevel 1 set "VS_DID_BACKUP=1"',
    ')',
    'echo [3/5] Extracting full update archive...',
    'if exist "%VS_EXTRACT_DIR%" rmdir /S /Q "%VS_EXTRACT_DIR%" >NUL 2>&1',
    'mkdir "%VS_EXTRACT_DIR%" >NUL 2>&1',
    'set "VS_EXTRACTED=0"',
    'where tar.exe >NUL 2>&1',
    'if not errorlevel 1 (',
    '  tar.exe -xf "%VS_PAYLOAD%" -C "%VS_EXTRACT_DIR%" >NUL 2>&1',
    '  if not errorlevel 1 set "VS_EXTRACTED=1"',
    ')',
    'set "VS_ZIP_IN=%VS_PAYLOAD%"',
    'set "VS_ZIP_OUT=%VS_EXTRACT_DIR%"',
    'if "%VS_EXTRACTED%"=="0" (',
    '  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath $env:VS_ZIP_IN -DestinationPath $env:VS_ZIP_OUT -Force" >NUL 2>&1',
    '  if not errorlevel 1 set "VS_EXTRACTED=1"',
    ')',
    'if "%VS_EXTRACTED%"=="0" (',
    '  set "VS_ERR_MSG=Could not extract VocaStudio update zip archive."',
    '  goto rollback',
    ')',
    'set "VS_SRC_ROOT=%VS_EXTRACT_DIR%"',
    'if not exist "%VS_SRC_ROOT%\\VocaStudio.exe" (',
    '  for /D %%D in ("%VS_EXTRACT_DIR%\\*") do (',
    '    if exist "%%~fD\\VocaStudio.exe" set "VS_SRC_ROOT=%%~fD"',
    '  )',
    ')',
    'if not exist "%VS_SRC_ROOT%\\VocaStudio.exe" (',
    '  set "VS_ERR_MSG=VocaStudio.exe was not found inside the extracted update archive."',
    '  goto rollback',
    ')',
    'echo [4/5] Copying updated files into VocaStudio folder...',
    'robocopy "%VS_SRC_ROOT%" "%VS_INSTALL_DIR%" /E /IS /IT /NFL /NDL /NJH /NJS /R:8 /W:1 >NUL 2>&1',
    'if errorlevel 8 (',
    '  set "VS_ERR_MSG=One or more files could not be copied while applying full update."',
    '  goto rollback',
    ')',
    'rmdir /S /Q "%VS_EXTRACT_DIR%" >NUL 2>&1',
    'del /F /Q "%VS_PAYLOAD%" >NUL 2>&1',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] Full update package applied successfully.',
    'goto success',
    '',
    ':success',
    'call :write_result true "Updated to v%VS_TARGET_VER%."',
    'echo.',
    'echo [5/5] Update complete! Relaunching VocaStudio v%VS_TARGET_VER%...',
    'ping -n 2 127.0.0.1 >NUL',
    'call :relaunch_app',
    'ping -n 2 127.0.0.1 >NUL',
    'exit /b 0',
    '',
    ':rollback',
    'echo.',
    'echo [WARN] Restoring previous version after error...',
    'del /F /Q "%VS_ASAR_STG%" >NUL 2>&1',
    'del /F /Q "%VS_PORTABLE_STG%" >NUL 2>&1',
    'if "%VS_MODE%"=="portable" if "%VS_DID_BACKUP%"=="1" if exist "%VS_PORTABLE_BAK%" copy /Y "%VS_PORTABLE_BAK%" "%VS_PORTABLE_EXE%" >NUL 2>&1',
    'if not "%VS_MODE%"=="portable" if "%VS_DID_BACKUP%"=="1" if exist "%VS_ASAR_BAK%" copy /Y "%VS_ASAR_BAK%" "%VS_ASAR%" >NUL 2>&1',
    'goto fail',
    '',
    ':fail',
    'if "%VS_ERR_MSG%"=="" set "VS_ERR_MSG=Update did not complete."',
    'if not "%VS_LOG%"=="" >> "%VS_LOG%" echo [%DATE% %TIME%] ERROR: %VS_ERR_MSG%',
    'call :write_result false "%VS_ERR_MSG%"',
    'echo.',
    'echo [ERROR] %VS_ERR_MSG%',
    'if not "%VS_LOG%"=="" echo Log file: %VS_LOG%',
    'echo.',
    'echo Relaunching your previous VocaStudio version...',
    'call :relaunch_app',
    'echo.',
    'echo Press any key to close this updater window.',
    'pause >NUL',
    'exit /b 1',
    '',
    ':compute_sha256',
    'set "%~2="',
    'set "VS_HASH_TMP="',
    'for /f "usebackq tokens=* delims=" %%H in (`certutil -hashfile "%~1" SHA256 2^>NUL`) do (',
    '  call :maybe_capture_hash "%%H"',
    ')',
    'if defined VS_HASH_TMP set "VS_HASH_TMP=%VS_HASH_TMP: =%"',
    'if defined VS_HASH_TMP set "%~2=%VS_HASH_TMP%"',
    'exit /b 0',
    '',
    ':maybe_capture_hash',
    'if defined VS_HASH_TMP exit /b 0',
    'set "VS_HASH_LINE=%~1"',
    'if not defined VS_HASH_LINE exit /b 0',
    'echo(%~1| findstr /R /I "^[0-9a-f][0-9a-f ]*$" >NUL',
    'if not errorlevel 1 set "VS_HASH_TMP=%~1"',
    'exit /b 0',
    '',
    ':write_result',
    'if not defined VS_RESULT exit /b 0',
    '> "%VS_RESULT%" echo {',
    '>> "%VS_RESULT%" echo   "ok": %~1,',
    '>> "%VS_RESULT%" echo   "mode": "%VS_MODE%",',
    '>> "%VS_RESULT%" echo   "targetVersion": "%VS_TARGET_VER%",',
    '>> "%VS_RESULT%" echo   "previousVersion": "%VS_PREV_VER%",',
    '>> "%VS_RESULT%" echo   "message": "%~2",',
    '>> "%VS_RESULT%" echo   "timestamp": "%DATE% %TIME%"',
    '>> "%VS_RESULT%" echo }',
    'exit /b 0',
    '',
    ':relaunch_app',
    'if not defined VS_LAUNCH_EXE goto relaunch_missing',
    'if not exist "%VS_LAUNCH_EXE%" goto relaunch_missing',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] Relaunching: %VS_LAUNCH_EXE%',
    'set "VOCASTUDIO_UPDATE_CONFIG="',
    'set "VS_ZIP_IN="',
    'set "VS_ZIP_OUT="',
    'if defined VS_LAUNCH_DIR start "" /D "%VS_LAUNCH_DIR%" "%VS_LAUNCH_EXE%"',
    'if not defined VS_LAUNCH_DIR start "" "%VS_LAUNCH_EXE%"',
    'if errorlevel 1 (',
    '  if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] start failed; trying explorer.exe fallback.',
    '  start "" explorer.exe "%VS_LAUNCH_EXE%"',
    ')',
    'exit /b 0',
    '',
    ':relaunch_missing',
    'if defined VS_LOG >> "%VS_LOG%" echo [%DATE% %TIME%] WARNING: Relaunch executable not found: %VS_LAUNCH_EXE%',
    'echo [WARN] Could not find VocaStudio executable to relaunch:',
    'echo   %VS_LAUNCH_EXE%',
    'exit /b 1',
    '',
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

  private readRecentLogLines(): string[] {
    try {
      const logPath = getApplyLogPath();
      if (!fsSync.existsSync(logPath)) return [];
      const stat = fsSync.statSync(logPath);
      if (!stat.isFile() || stat.size <= 0) return [];
      const maxRead = Math.min(stat.size, 4096);
      const fd = fsSync.openSync(logPath, 'r');
      try {
        const buf = Buffer.allocUnsafe(maxRead);
        fsSync.readSync(fd, buf, 0, maxRead, Math.max(0, stat.size - maxRead));
        const text = buf.toString('utf-8');
        return text
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(-12);
      } finally {
        fsSync.closeSync(fd);
      }
    } catch {
      return [];
    }
  }

  public async openUpdateLog(): Promise<{ ok: boolean; error?: string }> {
    try {
      const updatesDir = path.resolve(getUpdatesDir());
      const logPath = path.resolve(getApplyLogPath());
      if (!logPath.startsWith(updatesDir + path.sep)) {
        return { ok: false, error: 'Invalid update log path.' };
      }
      await fs.mkdir(updatesDir, { recursive: true });
      if (!fsSync.existsSync(logPath)) {
        await fs.writeFile(logPath, 'No update attempts have been logged yet.\r\n', 'utf-8');
      }
      const errMsg = await shell.openPath(logPath);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to open update log.',
      };
    }
  }

  public async openUpdatesFolder(): Promise<{ ok: boolean; error?: string }> {
    try {
      const updatesDir = path.resolve(getUpdatesDir());
      await fs.mkdir(updatesDir, { recursive: true });
      const errMsg = await shell.openPath(updatesDir);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to open updates folder.',
      };
    }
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
      isRunningFromTempZip:
        process.platform === 'win32' ? isRunningFromTempZipPath(process.execPath) : false,
      portableExePath,
      lastUpdateLogPath: process.platform === 'win32' ? getApplyLogPath() : null,
      recentLogLines: process.platform === 'win32' ? this.readRecentLogLines() : [],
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

  private async waitForStartedFlag(flagPath: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (fsSync.existsSync(flagPath)) {
        return true;
      }
      await new Promise((r) => setTimeout(r, HANDSHAKE_POLL_INTERVAL_MS));
    }
    return fsSync.existsSync(flagPath);
  }

  private async launchVisibleCmdUpdater(
    scriptPath: string,
    updatesDir: string,
    logPath: string
  ): Promise<{ ok: boolean; error?: string }> {
    const cmdExe = getWindowsSystemExe('cmd.exe');
    const safeScript = scriptPath.replace(/"/g, '');
    const safeDir = updatesDir.replace(/"/g, '');

    return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const done = (res: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      try {
        // First char after /c is "s" (not a quote), so cmd.exe preserves all quotes verbatim:
        //   cmd.exe /d /c start "VocaStudio Updater" /D "<updatesDir>" "<scriptPath>"
        // This opens a clean, independent console window that survives app.exit(0).
        const args = [
          '/d',
          '/c',
          'start',
          '"VocaStudio Updater"',
          '/D',
          `"${safeDir}"`,
          `"${safeScript}"`,
        ];
        const child = spawn(cmdExe, args, {
          detached: true,
          shell: false,
          windowsHide: false,
          windowsVerbatimArguments: true,
          cwd: updatesDir,
          stdio: 'ignore',
        });

        child.once('error', (err) => {
          void fs
            .appendFile(logPath, `[${new Date().toISOString()}] Primary cmd launch error: ${err.message}\r\n`, 'utf-8')
            .catch(() => {});
          done({ ok: false, error: err.message });
        });

        child.once('exit', (code) => {
          if (code && code !== 0) {
            void fs
              .appendFile(logPath, `[${new Date().toISOString()}] Primary cmd launcher exited with code ${code}.\r\n`, 'utf-8')
              .catch(() => {});
          }
        });

        child.once('spawn', () => {
          child.unref();
          done({ ok: true });
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start cmd.exe updater.';
        void fs
          .appendFile(logPath, `[${new Date().toISOString()}] Primary cmd launch exception: ${msg}\r\n`, 'utf-8')
          .catch(() => {});
        done({ ok: false, error: msg });
      }
    });
  }

  private async launchShellOpenFallback(
    scriptPath: string,
    logPath: string
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      // Electron shell.openPath invokes Windows ShellExecuteW("open", scriptPath), matching a user double-click.
      const errMsg = await shell.openPath(scriptPath);
      if (errMsg) {
        await fs
          .appendFile(logPath, `[${new Date().toISOString()}] shell.openPath fallback error: ${errMsg}\r\n`, 'utf-8')
          .catch(() => {});
        return { ok: false, error: errMsg };
      }
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to open updater via ShellExecute.';
      await fs
        .appendFile(logPath, `[${new Date().toISOString()}] shell.openPath fallback exception: ${msg}\r\n`, 'utf-8')
        .catch(() => {});
      return { ok: false, error: msg };
    }
  }

  private async launchExplorerFallback(
    scriptPath: string,
    updatesDir: string,
    logPath: string
  ): Promise<{ ok: boolean; error?: string }> {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const explorerCandidate = path.join(systemRoot, 'explorer.exe');
    const explorerExe = fsSync.existsSync(explorerCandidate) ? explorerCandidate : 'explorer.exe';

    return await new Promise<{ ok: boolean; error?: string }>((resolve) => {
      let settled = false;
      const done = (res: { ok: boolean; error?: string }) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };

      try {
        // Explorer launches apply-update.cmd in the user's desktop session outside Electron's Job Object.
        const child = spawn(explorerExe, [scriptPath], {
          detached: true,
          shell: false,
          windowsHide: false,
          cwd: updatesDir,
          stdio: 'ignore',
        });

        child.once('error', (err) => {
          void fs
            .appendFile(logPath, `[${new Date().toISOString()}] Explorer fallback error: ${err.message}\r\n`, 'utf-8')
            .catch(() => {});
          done({ ok: false, error: err.message });
        });

        child.once('exit', (code) => {
          if (code && code !== 0 && code !== 1) {
            void fs
              .appendFile(logPath, `[${new Date().toISOString()}] Explorer fallback exited with code ${code}.\r\n`, 'utf-8')
              .catch(() => {});
          }
        });

        child.once('spawn', () => {
          child.unref();
          done({ ok: true });
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to start explorer.exe fallback.';
        void fs
          .appendFile(logPath, `[${new Date().toISOString()}] Explorer fallback exception: ${msg}\r\n`, 'utf-8')
          .catch(() => {});
        done({ ok: false, error: msg });
      }
    });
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

    const exePath = process.execPath;
    if (isRunningFromTempZipPath(exePath)) {
      return {
        ok: false,
        error:
          'VocaStudio appears to be running directly inside a temporary ZIP preview folder. Extract VocaStudio-Windows-x64.zip to a permanent folder (such as Desktop or Documents), launch VocaStudio.exe from there, and retry.',
      };
    }

    const portableExePath = getPortableExePath();
    if (portableExePath && this.stagedMode !== 'portable') {
      return {
        ok: false,
        error:
          'You are running the single-file Portable .exe, so an app.asar patch cannot replace it. Update from GitHub Releases or extract VocaStudio-Windows-x64.zip.',
      };
    }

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

    let expectedSizeBytes = 0;
    try {
      const payloadStat = await fs.stat(this.stagedPayloadPath);
      if (!payloadStat.isFile() || payloadStat.size <= 0) {
        return { ok: false, error: 'Staged update file is missing or empty. Please re-download.' };
      }
      expectedSizeBytes = payloadStat.size;
    } catch {
      return { ok: false, error: 'Staged update file could not be accessed. Please re-download.' };
    }

    const updatesDir = getUpdatesDir();
    const scriptPath = path.join(updatesDir, 'apply-update.cmd');
    const configPath = path.join(updatesDir, 'apply-update-config.cmd');
    const legacyConfigPath = path.join(updatesDir, 'apply-update-config.txt');
    const logPath = getApplyLogPath();
    const resultPath = getApplyResultPath();
    const startedFlagPath = getApplyStartedFlagPath();

    await fs.mkdir(updatesDir, { recursive: true });
    await fs.rm(resultPath, { force: true }).catch(() => {});
    await fs.rm(startedFlagPath, { force: true }).catch(() => {});
    await fs.rm(legacyConfigPath, { force: true }).catch(() => {});

    const targetVersion = this.availableManifest?.version || '';
    const applyConfig: UpdateApplyConfig = {
      targetPid: process.pid,
      installDir,
      exePath,
      portableExePath,
      mode: this.stagedMode,
      payloadPath: this.stagedPayloadPath,
      expectedSha256: this.stagedSha256,
      expectedSizeBytes,
      targetVersion,
      previousVersion: app.getVersion(),
      logPath,
      resultPath,
      startedFlagPath,
      updatesDir,
    };

    await fs.writeFile(scriptPath, buildWindowsCmdUpdaterScript(), 'ascii');
    await fs.writeFile(configPath, serializeUpdateApplyConfig(applyConfig), 'utf-8');
    await fs
      .appendFile(
        logPath,
        `[${new Date().toISOString()}] Preparing visible Windows updater (mode=${applyConfig.mode}, ${applyConfig.previousVersion} -> ${applyConfig.targetVersion})\r\n`,
        'utf-8'
      )
      .catch(() => {});
    await this.persistSettings(app.getVersion(), targetVersion || null);

    // Attempt 1: Visible independent console via clean cmd.exe /d /c start
    const primary = await this.launchVisibleCmdUpdater(
      scriptPath,
      updatesDir,
      logPath
    );
    let confirmedStarted = false;
    if (primary.ok) {
      confirmedStarted = await this.waitForStartedFlag(
        startedFlagPath,
        HANDSHAKE_PRIMARY_TIMEOUT_MS
      );
    }

    // Attempt 2: Native Windows ShellExecuteW ("open") via Electron shell.openPath
    if (!confirmedStarted) {
      await fs
        .appendFile(
          logPath,
          `[${new Date().toISOString()}] Startup handshake not seen from cmd start; trying shell.openPath fallback.\r\n`,
          'utf-8'
        )
        .catch(() => {});
      const shellRes = await this.launchShellOpenFallback(scriptPath, logPath);
      if (shellRes.ok) {
        confirmedStarted = await this.waitForStartedFlag(
          startedFlagPath,
          HANDSHAKE_SHELL_OPEN_TIMEOUT_MS
        );
      }
    }

    // Attempt 3: Launch apply-update.cmd via Explorer outside Electron's process tree
    if (!confirmedStarted) {
      await fs
        .appendFile(
          logPath,
          `[${new Date().toISOString()}] Startup handshake not seen from shell.openPath; trying explorer.exe fallback.\r\n`,
          'utf-8'
        )
        .catch(() => {});
      const fallback = await this.launchExplorerFallback(scriptPath, updatesDir, logPath);
      if (fallback.ok) {
        confirmedStarted = await this.waitForStartedFlag(
          startedFlagPath,
          HANDSHAKE_FALLBACK_TIMEOUT_MS
        );
      }
    }

    // Never close VocaStudio if the updater helper did not prove it actually started!
    if (!confirmedStarted) {
      await fs
        .appendFile(
          logPath,
          `[${new Date().toISOString()}] ERROR: Updater handshake timed out. Keeping VocaStudio open.\r\n`,
          'utf-8'
        )
        .catch(() => {});
      await this.persistSettings(null, null).catch(() => {});
      const errorMsg =
        'Could not confirm that the Windows updater window started, so VocaStudio stayed open. Open the Updates Folder to run apply-update.cmd manually or check apply-update.log.';
      this.status = 'error';
      this.error = errorMsg;
      this.emitState();
      return { ok: false, error: errorMsg };
    }

    await fs
      .appendFile(
        logPath,
        `[${new Date().toISOString()}] Handshake confirmed; closing VocaStudio so updater can apply.\r\n`,
        'utf-8'
      )
      .catch(() => {});

    setTimeout(() => {
      app.exit(0);
    }, 300);

    return { ok: true };
  }
}
