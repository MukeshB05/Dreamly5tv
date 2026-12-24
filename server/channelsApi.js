import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export function isSafeHttpUrl(value) {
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

export function isSafeImageSrc(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..');
  }
  return isSafeHttpUrl(trimmed);
}

export function sanitizeChannelsPayload(input) {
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

export function formatChannelsAsTypeScript(list) {
  return `import type { Channel } from '../types';\n\nexport const channels: Channel[] = ${JSON.stringify(list, null, 2)};\n`;
}

export function getChannelFilePaths(rootDir) {
  const dataDir = path.resolve(rootDir, 'data');
  const srcDataDir = path.resolve(rootDir, 'src', 'data');
  return {
    dataDir,
    srcDataDir,
    channelsJsonPath: path.resolve(dataDir, 'channels.json'),
    channelsTsPath: path.resolve(srcDataDir, 'channels.ts'),
  };
}

export function readStoredChannels(rootDir) {
  const { channelsJsonPath, channelsTsPath } = getChannelFilePaths(rootDir);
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

function writeFileAtomically(baseDir, targetPath, content) {
  fs.mkdirSync(baseDir, { recursive: true });
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetPath);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid target path.');
  }
  const tmpPath = path.resolve(
    resolvedBase,
    `.${path.basename(resolvedTarget)}.${process.pid}.${Date.now()}.tmp`,
  );
  if (!tmpPath.startsWith(resolvedBase + path.sep)) {
    throw new Error('Invalid temporary path.');
  }
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, resolvedTarget);
}

export function writeChannelsJsonAtomic(rootDir, sanitized) {
  const { dataDir, channelsJsonPath } = getChannelFilePaths(rootDir);
  writeFileAtomically(dataDir, channelsJsonPath, JSON.stringify(sanitized, null, 2));
}

export function writeChannelsTsAtomic(rootDir, sanitized) {
  const { srcDataDir, channelsTsPath } = getChannelFilePaths(rootDir);
  writeFileAtomically(srcDataDir, channelsTsPath, formatChannelsAsTypeScript(sanitized));
  writeChannelsJsonAtomic(rootDir, sanitized);
}

export function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function isAuthorizedChannelWrite(req) {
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

export function hasSameOriginIfPresent(req) {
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
