export interface DesktopUpdateAsset {
  fileName: string;
  sizeBytes: number;
  sha256: string;
  url?: string;
}

export interface DesktopUpdateManifest {
  version: string;
  electronVersion: string;
  minFullUpdateVersion?: string;
  releasedAt: string;
  releaseNotes: string[];
  patch?: DesktopUpdateAsset;
  fullZip?: DesktopUpdateAsset;
  portableExe?: DesktopUpdateAsset;
}

export interface DesktopUpdaterSettings {
  webBaseUrl: string;
  githubRepo: string;
  autoCheckOnLaunch: boolean;
  lastCheckedAt: string | null;
  skippedVersion: string | null;
}

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready-to-install'
  | 'error';

export type DesktopUpdateSource = 'web' | 'github' | null;
export type DesktopUpdateMode = 'patch' | 'full' | 'portable' | null;

export interface DesktopUpdateStateSnapshot {
  installedVersion: string;
  installedElectronVersion: string;
  status: DesktopUpdateStatus;
  sourceUsed: DesktopUpdateSource;
  updateMode: DesktopUpdateMode;
  availableManifest: DesktopUpdateManifest | null;
  progressPercent: number;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  isPortableWritable: boolean;
  isPortableExecutable: boolean;
  isRunningFromTempZip?: boolean;
  portableExePath: string | null;
  lastUpdateLogPath: string | null;
  recentLogLines?: string[];
  settings: DesktopUpdaterSettings;
  justUpdatedFromVersion: string | null;
  lastNotice: string | null;
}

export const DEFAULT_PUBLISHED_WEB_URL =
  'https://ais-pre-rmmmqigyskoy27doa6jhkb-482245914780.us-east1.run.app';

export function parseSemverParts(raw: string): [number, number, number] | null {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0];
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(cleaned);
  if (!match) return null;
  return [
    Number.parseInt(match[1], 10),
    Number.parseInt(match[2], 10),
    Number.parseInt(match[3], 10),
  ];
}

/**
 * Returns >0 if a > b, <0 if a < b, 0 if equal (or invalid fallback).
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function isValidGithubRepo(slug: string): boolean {
  const trimmed = slug.trim();
  if (!trimmed) return false;
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed);
}

export function normalizeBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      return parsed.origin + parsed.pathname.replace(/\/+$/, '');
    }
    return null;
  } catch {
    return null;
  }
}

export function isValidSha256(raw: string | undefined): boolean {
  return typeof raw === 'string' && /^[a-fA-F0-9]{64}$/.test(raw.trim());
}

export function isSafeDownloadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback);
  } catch {
    return false;
  }
}

export function selectUpdateMode(
  manifest: DesktopUpdateManifest,
  installedVersion: string,
  installedElectronVersion: string,
  options?: { isPortableExecutable?: boolean }
): DesktopUpdateMode {
  if (options?.isPortableExecutable) {
    if (manifest.portableExe?.url && isValidSha256(manifest.portableExe?.sha256)) {
      return 'portable';
    }
    return null;
  }

  const requiresFullForMin =
    Boolean(manifest.minFullUpdateVersion) &&
    compareSemver(installedVersion, manifest.minFullUpdateVersion || '0.0.0') < 0;

  const canPatch =
    !requiresFullForMin &&
    Boolean(manifest.patch?.url) &&
    isValidSha256(manifest.patch?.sha256) &&
    Boolean(manifest.electronVersion) &&
    manifest.electronVersion === installedElectronVersion;

  if (canPatch) return 'patch';

  if (manifest.fullZip?.url && isValidSha256(manifest.fullZip?.sha256)) {
    return 'full';
  }
  return null;
}
