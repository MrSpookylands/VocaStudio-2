import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT_DIR = path.resolve(process.cwd());
const ZIP_FILE_NAME = 'VocaStudio-Windows-x64.zip';
const PATCH_FILE_NAME = 'app.asar';
const MANIFEST_FILE_NAME = 'update-manifest.json';
const CHECKSUMS_FILE_NAME = 'SHA256SUMS.txt';

function printHelp() {
  console.log(`Usage: node scripts/prepare-github-release.mjs [options]

Options:
  --release <dir>    Release output directory (default: ./release)
  --unpacked <dir>   Unpacked Windows directory (default: <release>/win-unpacked)
  --skip-zip         Copy app.asar and write manifest/checksums without rebuilding zip
  --checksums-only   Only refresh update-manifest.json and SHA256SUMS.txt from existing artifacts
  --help             Show this help message
`);
}

function parseArgs(argv) {
  const opts = {
    releaseDir: path.join(ROOT_DIR, 'release'),
    unpackedDir: null,
    skipZip: false,
    checksumsOnly: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--skip-zip') {
      opts.skipZip = true;
    } else if (arg === '--checksums-only') {
      opts.checksumsOnly = true;
    } else if (arg === '--release' && argv[i + 1]) {
      opts.releaseDir = path.resolve(argv[++i]);
    } else if (arg === '--unpacked' && argv[i + 1]) {
      opts.unpackedDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!opts.unpackedDir) {
    opts.unpackedDir = path.join(opts.releaseDir, 'win-unpacked');
  }
  return opts;
}

function readPackageVersion() {
  const raw = fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf-8');
  const parsed = JSON.parse(raw);
  if (typeof parsed.version !== 'string' || !parsed.version.trim()) {
    throw new Error('package.json is missing a valid version string.');
  }
  return parsed.version.trim();
}

function readInstalledElectronVersion() {
  try {
    const raw = fs.readFileSync(
      path.join(ROOT_DIR, 'node_modules', 'electron', 'package.json'),
      'utf-8'
    );
    const parsed = JSON.parse(raw);
    return typeof parsed.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return '';
  }
}

function readLatestReleaseNotes() {
  try {
    const src = fs.readFileSync(
      path.join(ROOT_DIR, 'src', 'data', 'patchNotes.ts'),
      'utf-8'
    );
    const changesBlock = /changes:\s*\[([\s\S]*?)\]\s*,/.exec(src);
    if (!changesBlock) return [];
    const items = [];
    const strRegex = /'((?:\\'|[^'])*)'/g;
    let m;
    while ((m = strRegex.exec(changesBlock[1])) !== null && items.length < 8) {
      items.push(m[1].replace(/\\'/g, "'"));
    }
    return items;
  } catch {
    return [];
  }
}

function buildWindowsReadme(version) {
  return [
    `VocaStudio Windows Desktop v${version}`,
    '======================================',
    '',
    'HOW TO RUN (NO INSTALLATION NEEDED)',
    '1. Extract this entire zip folder to a permanent location',
    '   (for example: Documents\\VocaStudio or Desktop\\VocaStudio).',
    '2. Double-click "VocaStudio.exe" to launch the studio.',
    '   Note: Keep the other files and folders next to VocaStudio.exe.',
    '   If Windows SmartScreen appears for an unsigned indie app,',
    '   click "More info" -> "Run anyway".',
    '',
    'IN-APP UPDATES',
    '- Open the "Desktop App" tab inside VocaStudio.exe to check for updates.',
    '- Updates can check both the published web app URL and GitHub Releases.',
    '- Compatible releases install as a small app.asar patch; runtime upgrades',
    '  fall back automatically to the full Windows zip package.',
    '',
    'RUNNING SIDE-BY-SIDE WITH FL STUDIO & SYNTHESIZER V',
    '- Opens zero localhost ports (no firewall prompts or port conflicts).',
    '- Uses shared-mode audio preview (does not lock ASIO drivers).',
    '- Saves and opens .vsp projects, .vstpreset files, and synth exports via native Windows dialogs.',
    '',
    'VST3 PLUGIN INTEGRATION (VocaStudio.vst3)',
    '1. Click "VST3" in the VocaStudio top bar.',
    '2. Export a Steinberg .vstpreset arrangement for your project.',
    '3. Copy VocaStudio.vst3 into C:\\Program Files\\Common Files\\VST3\\',
    '   and rescan plugins in FL Studio or your VST3 host.',
    '4. Load the .vstpreset in VocaStudio.vst3 to drive MIDI notes directly into',
    '   FL Studio instruments or Synthesizer V Studio Plugin.',
    '',
    'OTHER SUPPORTED WORKFLOWS',
    '- Standard MIDI (.mid) with lyrics & pitch bends, or clean .midi.',
    '- Synthesizer V (.svp), OpenUTAU (.ustx), Vocaloid 5-7 (.vpr),',
    '  and Vocaloid 4 / Piapro Studio (.vsqx).',
    '- Optional FL Studio 21.1+ Piano Roll .pyscript helper inside the VST3 tab.',
    '- Native .vsp project files (Ctrl+O to open, Ctrl+S to save).',
    '',
  ].join('\r\n');
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    while (true) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead === 0) break;
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function createWindowsZipWithPowerShell(srcDir, dstZip) {
  if (fs.existsSync(dstZip)) fs.unlinkSync(dstZip);
  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$src = [System.IO.Path]::GetFullPath($env:VS_ZIP_SRC)
$dst = [System.IO.Path]::GetFullPath($env:VS_ZIP_DST)
if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Force }
$zip = [System.IO.Compression.ZipFile]::Open($dst, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  $srcTrim = $src.TrimEnd('\\', '/')
  Get-ChildItem -LiteralPath $src -Recurse -Force | ForEach-Object {
    $rel = $_.FullName.Substring($srcTrim.Length).TrimStart('\\', '/').Replace('\\', '/')
    if ($_.PSIsContainer) {
      [void]$zip.CreateEntry($rel + '/')
    } else {
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal
      ) | Out-Null
    }
  }
} finally {
  $zip.Dispose()
}
`;
  const res = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    {
      stdio: 'inherit',
      env: { ...process.env, VS_ZIP_SRC: srcDir, VS_ZIP_DST: dstZip },
    }
  );
  if (res.status !== 0) {
    throw new Error(`PowerShell zip creation failed (exit ${res.status ?? 'unknown'}).`);
  }
}

function createWindowsZipWithPython(srcDir, dstZip) {
  const py = `
import os, sys, zipfile
src = os.path.abspath(sys.argv[1])
dst = os.path.abspath(sys.argv[2])
tmp = dst + '.tmp'
if os.path.exists(tmp):
    os.remove(tmp)
with zipfile.ZipFile(tmp, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=False) as zf:
    for root, dirs, files in os.walk(src):
        dirs.sort()
        files.sort()
        rel_root = os.path.relpath(root, src).replace('\\\\', '/')
        if rel_root != '.':
            di = zipfile.ZipInfo(rel_root + '/')
            di.create_system = 0
            di.external_attr = 0x10
            zf.writestr(di, b'')
        for name in files:
            full = os.path.join(root, name)
            rel = os.path.relpath(full, src).replace('\\\\', '/')
            st = os.stat(full)
            zi = zipfile.ZipInfo(rel)
            zi.create_system = 0
            zi.external_attr = 0x20
            zi.compress_type = zipfile.ZIP_DEFLATED
            with open(full, 'rb') as f:
                zf.writestr(zi, f.read())
os.replace(tmp, dst)
`;
  for (const bin of ['python3', 'python']) {
    const res = spawnSync(bin, ['-c', py, srcDir, dstZip], { stdio: 'inherit' });
    if (!res.error && res.status === 0) return;
  }
  throw new Error('Could not find python3/python to build Windows zip archive.');
}

function writeFileAtomic(targetPath, content) {
  const tmpPath = `${targetPath}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf-8');
  fs.renameSync(tmpPath, targetPath);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const version = readPackageVersion();
  const electronVersion = readInstalledElectronVersion();
  const notes = readLatestReleaseNotes();

  fs.mkdirSync(opts.releaseDir, { recursive: true });

  const zipPath = path.join(opts.releaseDir, ZIP_FILE_NAME);
  const patchPath = path.join(opts.releaseDir, PATCH_FILE_NAME);
  const manifestPath = path.join(opts.releaseDir, MANIFEST_FILE_NAME);
  const checksumsPath = path.join(opts.releaseDir, CHECKSUMS_FILE_NAME);

  if (!opts.checksumsOnly) {
    if (!fs.existsSync(opts.unpackedDir)) {
      throw new Error(`Unpacked directory not found: ${opts.unpackedDir}`);
    }
    const exePath = path.join(opts.unpackedDir, 'VocaStudio.exe');
    if (!fs.existsSync(exePath)) {
      throw new Error(`VocaStudio.exe not found inside ${opts.unpackedDir}`);
    }
    const asarSrc = path.join(opts.unpackedDir, 'resources', PATCH_FILE_NAME);
    if (!fs.existsSync(asarSrc)) {
      throw new Error(`resources/app.asar not found inside ${opts.unpackedDir}`);
    }

    fs.writeFileSync(
      path.join(opts.unpackedDir, 'README.txt'),
      buildWindowsReadme(version),
      'utf-8'
    );

    const tmpPatch = `${patchPath}.tmp`;
    fs.copyFileSync(asarSrc, tmpPatch);
    fs.renameSync(tmpPatch, patchPath);
    console.log(`Copied ${PATCH_FILE_NAME} (${fs.statSync(patchPath).size} bytes).`);

    if (!opts.skipZip) {
      if (process.platform === 'win32') {
        createWindowsZipWithPowerShell(opts.unpackedDir, zipPath);
      } else {
        createWindowsZipWithPython(opts.unpackedDir, zipPath);
      }
      console.log(`Created ${ZIP_FILE_NAME} (${fs.statSync(zipPath).size} bytes).`);
    }
  }

  const checksumLines = [];
  let patchAsset = null;
  let fullAsset = null;

  if (fs.existsSync(patchPath)) {
    const patchSize = fs.statSync(patchPath).size;
    const patchSha = sha256File(patchPath);
    patchAsset = {
      fileName: PATCH_FILE_NAME,
      sizeBytes: patchSize,
      sha256: patchSha,
    };
    checksumLines.push(`${patchSha}  ${PATCH_FILE_NAME}`);
  }

  if (fs.existsSync(zipPath)) {
    const zipSize = fs.statSync(zipPath).size;
    const zipSha = sha256File(zipPath);
    fullAsset = {
      fileName: ZIP_FILE_NAME,
      sizeBytes: zipSize,
      sha256: zipSha,
    };
    checksumLines.push(`${zipSha}  ${ZIP_FILE_NAME}`);
  }

  // Include any NSIS / Portable installers and VST3 plugin archives present in releaseDir
  let portableAsset = null;
  const entries = fs.readdirSync(opts.releaseDir).sort();
  for (const name of entries) {
    if (name === ZIP_FILE_NAME) continue;
    if (!name.endsWith('.exe') && !(name.startsWith('VocaStudio-VST3-') && name.endsWith('.zip'))) {
      continue;
    }
    const fullPath = path.join(opts.releaseDir, name);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    const sha = sha256File(fullPath);
    checksumLines.push(`${sha}  ${name}`);
    if (/^VocaStudio-Portable-.*\.exe$/i.test(name)) {
      portableAsset = {
        fileName: name,
        sizeBytes: stat.size,
        sha256: sha,
      };
    }
  }

  if (!fullAsset && !patchAsset && !portableAsset) {
    throw new Error(`No release artifacts found in ${opts.releaseDir}.`);
  }

  let existingManifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      existingManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch {
      existingManifest = null;
    }
  }

  if (patchAsset) {
    patchAsset.url =
      typeof existingManifest?.patch?.url === 'string' && existingManifest.patch.url
        ? existingManifest.patch.url
        : '/api/desktop-update/patch';
  }
  if (fullAsset) {
    fullAsset.url =
      typeof existingManifest?.fullZip?.url === 'string' && existingManifest.fullZip.url
        ? existingManifest.fullZip.url
        : '/api/desktop-build/download';
  }

  const manifest = {
    version,
    electronVersion,
    releasedAt: new Date().toISOString(),
    releaseNotes: notes,
    ...(patchAsset ? { patch: patchAsset } : {}),
    ...(fullAsset ? { fullZip: fullAsset } : {}),
    ...(portableAsset ? { portableExe: portableAsset } : {}),
  };

  writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileAtomic(checksumsPath, `${checksumLines.join('\n')}\n`);

  console.log(`Wrote ${MANIFEST_FILE_NAME} and ${CHECKSUMS_FILE_NAME} for v${version}.`);
}

main();
