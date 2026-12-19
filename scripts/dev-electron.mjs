import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');

const root = process.cwd();
const buildScript = path.join(root, 'scripts', 'build-electron.mjs');
const mainEntry = path.join(root, 'dist-electron', 'main.cjs');

// Build Electron main & preload bundles first
await import(buildScript);

if (!fs.existsSync(mainEntry)) {
  throw new Error('Missing dist-electron/main.cjs after build.');
}

// Start Vite dev server on an ephemeral local port for Electron desktop dev
const viteProc = spawn(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--port', '5173', '--strictPort'],
  {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env },
  }
);

const waitForVite = async () => {
  const url = 'http://localhost:5173';
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return url;
    } catch {
      // Retry until Vite responds
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error('Timed out waiting for Vite dev server on port 5173.');
};

const devUrl = await waitForVite();
const electronProc = spawn(electronBinary, [mainEntry], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    VITE_DEV_SERVER_URL: devUrl,
  },
});

const shutdown = () => {
  if (!electronProc.killed) electronProc.kill();
  if (!viteProc.killed) viteProc.kill();
};

electronProc.on('exit', (code) => {
  shutdown();
  process.exit(code ?? 0);
});

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
