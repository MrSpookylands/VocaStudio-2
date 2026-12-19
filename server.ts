import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'node:fs';
import { resolveSongLinkOrQuery, safeFetchBinary } from './server/songLinkService.ts';
import {
  getDesktopBuildStatus,
  getDesktopUpdateManifest,
  resolveReadyChecksumsPath,
  resolveReadyDesktopZipPath,
  resolveReadyPatchAsarPath,
  startDesktopBuild,
} from './server/desktopBuildService.ts';
import {
  ensureVst3SourceZip,
  getVst3ArtifactStatus,
  resolveReadyVst3WinZip,
} from './server/vst3PackageService.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/song-link/resolve', async (req, res) => {
    try {
      const url = typeof req.query.url === 'string' ? req.query.url : undefined;
      const query = typeof req.query.q === 'string' ? req.query.q : undefined;
      const title = typeof req.query.title === 'string' ? req.query.title : undefined;
      const artist = typeof req.query.artist === 'string' ? req.query.artist : undefined;

      const result = await resolveSongLinkOrQuery({ url, query, title, artist });
      res.json(result);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to resolve this song link.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/song-link/audio-proxy', async (req, res) => {
    try {
      const url = typeof req.query.url === 'string' ? req.query.url : '';
      if (!url) {
        res.status(400).json({ error: 'Missing url query parameter.' });
        return;
      }
      const fetched = await safeFetchBinary(url);
      res.setHeader('Content-Type', fetched.contentType);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(fetched.data);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to proxy audio stream.';
      res.status(400).json({ error: message });
    }
  });

  app.get('/api/desktop-build/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getDesktopBuildStatus());
  });

  app.post('/api/desktop-build/start', (req, res) => {
    const force = req.body?.force === true;
    res.setHeader('Cache-Control', 'no-store');
    res.json(startDesktopBuild(force));
  });

  function streamArtifactWithRange(
    req: express.Request,
    res: express.Response,
    artifact: { filePath: string; fileName: string; sizeBytes: number },
    contentType: string
  ): void {
    const totalSize = artifact.sizeBytes;
    res.setHeader('Content-Type', contentType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${artifact.fileName}"`
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const rangeHeader = req.headers.range;
    let start = 0;
    let end = totalSize - 1;
    let isPartial = false;

    if (typeof rangeHeader === 'string' && rangeHeader.trim().length > 0) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
      if (!match || (match[1] === '' && match[2] === '')) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }

      if (match[1] === '') {
        const suffixLength = Number.parseInt(match[2], 10);
        if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
          res.setHeader('Content-Range', `bytes */${totalSize}`);
          res.status(416).end();
          return;
        }
        start = Math.max(0, totalSize - suffixLength);
        end = totalSize - 1;
      } else {
        start = Number.parseInt(match[1], 10);
        end = match[2] === '' ? totalSize - 1 : Number.parseInt(match[2], 10);
      }

      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        start >= totalSize
      ) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }

      end = Math.min(end, totalSize - 1);
      isPartial = true;
    }

    const chunkLength = end - start + 1;
    if (isPartial) {
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    }
    res.setHeader('Content-Length', String(chunkLength));

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(artifact.filePath, { start, end });
    req.on('close', () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.on('error', () => {
      if (!res.headersSent) {
        res.status(500).json({ error: 'Unable to stream requested artifact.' });
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  }

  app.get('/api/desktop-build/download', (req, res) => {
    const artifact = resolveReadyDesktopZipPath();
    if (!artifact) {
      res.status(404).json({
        error: 'Windows desktop package has not been built yet.',
      });
      return;
    }
    streamArtifactWithRange(req, res, artifact, 'application/zip');
  });

  app.get('/api/desktop-update/manifest', (_req, res) => {
    const manifest = getDesktopUpdateManifest();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!manifest) {
      res.status(404).json({
        error: 'Desktop update manifest is not available yet.',
      });
      return;
    }
    res.json(manifest);
  });

  app.get('/api/desktop-update/patch', (req, res) => {
    const artifact = resolveReadyPatchAsarPath();
    if (!artifact) {
      res.status(404).json({
        error: 'Desktop app.asar patch is not available yet.',
      });
      return;
    }
    streamArtifactWithRange(req, res, artifact, 'application/octet-stream');
  });

  app.get('/api/desktop-update/checksums', (_req, res) => {
    const checksums = resolveReadyChecksumsPath();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!checksums) {
      res.status(404).json({
        error: 'Release checksums are not available yet.',
      });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${checksums.fileName}"`
    );
    res.sendFile(checksums.filePath);
  });

  app.get('/api/vst3/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.json(getVst3ArtifactStatus());
  });

  app.get('/api/vst3/download', (req, res) => {
    const artifact = resolveReadyVst3WinZip();
    if (!artifact) {
      res.status(404).json({
        error:
          'Compiled Windows VST3 bundle is built via GitHub Releases on windows-latest. Download the VST3 Source Kit or grab the compiled release from GitHub.',
      });
      return;
    }
    streamArtifactWithRange(req, res, artifact, 'application/zip');
  });

  app.get('/api/vst3/source-zip', async (req, res) => {
    try {
      const artifact = await ensureVst3SourceZip();
      streamArtifactWithRange(req, res, artifact, 'application/zip');
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Unable to package VST3 source kit.';
      res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    const indexPath = path.join(distPath, 'index.html');
    app.use(express.static(distPath));
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) {
        next();
        return;
      }
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Not Found');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VocaStudio server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start VocaStudio server:', err);
  process.exit(1);
});
