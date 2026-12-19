import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const outDir = path.join(root, 'dist-electron');
const buildResDir = path.join(root, 'electron', 'resources');

fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(buildResDir, { recursive: true });

// Ensure electron/resources/icon.png exists from the bundled 334x334 PNG icon
const srcPngIcon = path.join(root, 'public', 'favicon.ico');
const dstPngIcon = path.join(buildResDir, 'icon.png');
if (fs.existsSync(srcPngIcon) && !fs.existsSync(dstPngIcon)) {
  fs.copyFileSync(srcPngIcon, dstPngIcon);
}

await Promise.all([
  build({
    entryPoints: [path.join(root, 'electron', 'main.ts')],
    outfile: path.join(outDir, 'main.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron'],
    sourcemap: false,
    minify: true,
    define: {
      'process.env.VOCASTUDIO_DEFAULT_WEB_URL': JSON.stringify(
        process.env.VOCASTUDIO_DEFAULT_WEB_URL || ''
      ),
      'process.env.VOCASTUDIO_GITHUB_REPO': JSON.stringify(
        process.env.VOCASTUDIO_GITHUB_REPO || ''
      ),
    },
  }),
  build({
    entryPoints: [path.join(root, 'electron', 'preload.ts')],
    outfile: path.join(outDir, 'preload.cjs'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    external: ['electron'],
    sourcemap: false,
    minify: true,
  }),
]);

console.log('Built Electron main and preload bundles in dist-electron/.');
