import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import zlib from 'zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const distDir = path.join(__dirname, 'dist');
const publicDir = path.join(__dirname, 'public');
const indexHtmlPath = fs.existsSync(path.join(distDir, 'index.html'))
  ? path.join(distDir, 'index.html')
  : path.join(__dirname, 'index.html');

const assetCache = new Map();

function sendCompressedFile(req, res, filePath, contentType, cacheControl) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return res.status(404).end();
  }
  const cached = assetCache.get(filePath);
  let entry = cached;
  if (!entry || entry.mtimeMs !== stat.mtimeMs) {
    const raw = fs.readFileSync(filePath);
    const gzip = zlib.gzipSync(raw, { level: 6 });
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    entry = { mtimeMs: stat.mtimeMs, raw, gzip, etag };
    assetCache.set(filePath, entry);
  }
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('ETag', entry.etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.headers['if-none-match'] === entry.etag) {
    return res.status(304).end();
  }
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (acceptEncoding.includes('gzip')) {
    res.setHeader('Content-Encoding', 'gzip');
    return res.send(entry.gzip);
  }
  return res.send(entry.raw);
}

app.use('/assets', express.static(path.join(distDir, 'assets'), {
  maxAge: '30d',
  immutable: true,
}));

app.use('/assets', express.static(path.join(publicDir, 'assets'), {
  maxAge: '7d',
}));

app.use('/image/logos', express.static(path.join(distDir, 'image', 'logos'), {
  maxAge: '30d',
  immutable: true,
}));

app.use('/image/logos', express.static(path.join(publicDir, 'image', 'logos'), {
  maxAge: '30d',
  immutable: true,
}));

app.use('/image', express.static(path.join(distDir, 'image'), {
  maxAge: '7d',
}));

app.use('/image', express.static(path.join(publicDir, 'image'), {
  maxAge: '7d',
}));

app.get('/favicon.ico', (_req, res) => {
  const distIcon = path.join(distDir, 'favicon.ico');
  const targetIcon = fs.existsSync(distIcon) ? distIcon : path.join(publicDir, 'favicon.ico');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(targetIcon);
});

app.get(['/', '/index.html'], (req, res) => {
  sendCompressedFile(req, res, indexHtmlPath, 'text/html; charset=utf-8', 'no-cache');
});

app.use((req, res) => {
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!path.extname(req.path)) {
      return sendCompressedFile(req, res, indexHtmlPath, 'text/html; charset=utf-8', 'no-cache');
    }
  }
  return res.status(404).end();
});

app.listen(PORT, HOST, () => {
  console.log(`Dreamly5 LIVE TV server running at http://${HOST}:${PORT}`);
});
