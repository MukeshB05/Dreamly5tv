import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import zlib from 'zlib';
import crypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const distDir = path.join(__dirname, 'dist');
const publicDir = path.join(__dirname, 'public');
const dataDir = path.resolve(__dirname, 'data');
const channelsJsonPath = path.resolve(dataDir, 'channels.json');
const channelsTsPath = path.resolve(__dirname, 'src', 'data', 'channels.ts');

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

function isSafeHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isSafeImageSrc(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..');
  }
  return isSafeHttpUrl(trimmed);
}

function sanitizeChannelsPayload(input) {
  if (!Array.isArray(input) || input.length === 0 || input.length > 2000) {
    return { error: 'Channels must be a non-empty array (max 2000 entries).' };
  }
  const sanitized = [];
  for (let i = 0; i < input.length; i++) {
    const raw = input[i];
    if (!raw || typeof raw !== 'object') {
      return { error: `Channel ${i + 1}: invalid object.` };
    }
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 120) : '';
    if (!name) {
      return { error: `Channel ${i + 1}: name is required.` };
    }
    if (!Array.isArray(raw.sources) || raw.sources.length === 0 || raw.sources.length > 12) {
      return { error: `Channel "${name}": must contain 1-12 stream sources.` };
    }
    const sources = [];
    for (let j = 0; j < raw.sources.length; j++) {
      const s = raw.sources[j];
      if (!s || typeof s !== 'object' || !isSafeHttpUrl(s.url)) {
        return { error: `Channel "${name}", Source ${j + 1}: valid http/https URL required.` };
      }
      const rawType = typeof s.type === 'string' ? s.type.trim().toLowerCase() : '';
      if (rawType && rawType !== 'hls' && rawType !== 'dash' && rawType !== 'embed') {
        return { error: `Channel "${name}", Source ${j + 1}: unsupported stream type.` };
      }
      const sourceObj = {
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 60) : `Server ${j + 1}`,
        url: s.url.trim(),
      };
      if (rawType === 'dash' || rawType === 'embed' || rawType === 'hls') {
        sourceObj.type = rawType;
      }
      if (rawType === 'dash' && s.drm && typeof s.drm === 'object') {
        const kid = typeof s.drm.kid === 'string' ? s.drm.kid.trim().slice(0, 128) : '';
        const key = typeof s.drm.key === 'string' ? s.drm.key.trim().slice(0, 128) : '';
        if (kid && key) {
          sourceObj.drm = { kid, key };
        }
      }
      sources.push(sourceObj);
    }

    const entry = { name, sources };
    if (typeof raw.img === 'string' && raw.img.trim()) {
      if (!isSafeImageSrc(raw.img)) {
        return { error: `Channel "${name}": invalid logo path or URL.` };
      }
      entry.img = raw.img.trim();
    }
    if (typeof raw.imgFallback === 'string' && raw.imgFallback.trim()) {
      if (!isSafeImageSrc(raw.imgFallback)) {
        return { error: `Channel "${name}": invalid fallback logo URL.` };
      }
      entry.imgFallback = raw.imgFallback.trim();
    }
    if (Array.isArray(raw.category)) {
      const cats = raw.category.map((c) => String(c).trim().slice(0, 60)).filter(Boolean);
      if (cats.length === 1) entry.category = cats[0];
      else if (cats.length > 1) entry.category = cats.slice(0, 10);
    } else if (typeof raw.category === 'string' && raw.category.trim()) {
      entry.category = raw.category.trim().slice(0, 60);
    }
    if (typeof raw.description === 'string' && raw.description.trim()) {
      entry.description = raw.description.trim().slice(0, 120);
    }
    if (typeof raw.number === 'number' || (typeof raw.number === 'string' && raw.number.trim())) {
      entry.number = String(raw.number).trim().slice(0, 16);
    }
    sanitized.push(entry);
  }
  return { channels: sanitized };
}

function readStoredChannels() {
  if (fs.existsSync(channelsJsonPath)) {
    const raw = fs.readFileSync(channelsJsonPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
  }
  if (fs.existsSync(channelsTsPath)) {
    const txt = fs.readFileSync(channelsTsPath, 'utf8');
    const match = txt.match(/export const channels[^=]*=\s*(\[[\s\S]*\]);/);
    if (match) {
      return JSON.parse(match[1]);
    }
  }
  return [];
}

function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isAuthorizedChannelWrite(req) {
  const configuredToken = (process.env.ADDCHANNEL_TOKEN || '').trim();
  if (configuredToken) {
    const auth = String(req.headers.authorization || '');
    const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const a = Buffer.from(configuredToken, 'utf8');
    const b = Buffer.from(supplied, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return isLoopbackAddress(req.socket?.remoteAddress || '');
}

function hasSameOriginIfPresent(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return Boolean(host) && parsed.host === host;
  } catch {
    return false;
  }
}

app.use('/api', express.json({ limit: '5mb' }));

app.get('/api/channels', (_req, res) => {
  try {
    const list = readStoredChannels();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ channels: list });
  } catch {
    return res.status(500).json({ error: 'Unable to load channels.' });
  }
});

app.put('/api/channels', (req, res) => {
  if (!hasSameOriginIfPresent(req)) {
    return res.status(403).json({ error: 'Cross-origin channel updates are blocked.' });
  }
  if (!isAuthorizedChannelWrite(req)) {
    return res.status(403).json({
      error: 'Saving channels directly to disk is restricted to localhost requests.',
    });
  }
  const input = req.body?.channels;
  const { channels: sanitized, error } = sanitizeChannelsPayload(input);
  if (error || !sanitized) {
    return res.status(400).json({ error: error || 'Invalid channel list.' });
  }
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const targetPath = path.resolve(channelsJsonPath);
    if (!targetPath.startsWith(dataDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid target path.' });
    }
    const tmpPath = path.resolve(dataDir, `channels.${process.pid}.${Date.now()}.tmp`);
    if (!tmpPath.startsWith(dataDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid temporary path.' });
    }
    fs.writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2), 'utf8');
    fs.renameSync(tmpPath, targetPath);
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, count: sanitized.length });
  } catch {
    return res.status(500).json({ error: 'Failed to save channels on localhost server.' });
  }
});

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

app.get(['/', '/index.html', '/addchannel', '/addchannel/'], (req, res) => {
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
  console.log(`Add Channel dashboard available at http://localhost:${PORT}/addchannel`);
});
