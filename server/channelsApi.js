import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const ENCRYPTED_URL_PREFIX = 'enc:v1:';
const SEED_PARTS = ['Dr3am', 'ly5', '-Str3', 'am-v1', '-Key!'];

function getDefaultSeed() {
  return SEED_PARTS.join('');
}

function getStreamCryptoKey(seed) {
  const effectiveSeed = seed || (process.env.VITE_STREAM_KEY || '').trim() || getDefaultSeed();
  return crypto.createHash('sha256').update(effectiveSeed, 'utf8').digest();
}

function getCandidateSeeds() {
  const configured = (process.env.VITE_STREAM_KEY || '').trim();
  const fallback = getDefaultSeed();
  if (configured && configured !== fallback) {
    return [configured, fallback];
  }
  return [fallback];
}

export function isEncryptedUrl(value) {
  return typeof value === 'string' && value.trim().startsWith(ENCRYPTED_URL_PREFIX);
}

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

export function detectStreamType(url) {
  const lower = String(url || '').trim().toLowerCase();
  if (!lower) return 'hls';
  if (/\.mpd(\?|$|#)/.test(lower) || lower.includes('/dash/')) return 'dash';
  if (/\.m3u8(\?|$|#)/.test(lower) || lower.includes('/hls/')) return 'hls';
  if (
    lower.includes('youtube.com/embed') ||
    lower.includes('youtu.be/') ||
    lower.includes('dailymotion.com/embed') ||
    lower.includes('twitch.tv') ||
    lower.includes('embed') ||
    lower.includes('player.') ||
    lower.includes('.html')
  ) {
    return 'embed';
  }
  return 'hls';
}

export function encryptStreamUrl(plainUrl) {
  const trimmed = String(plainUrl || '').trim();
  if (!trimmed) return '';
  if (isEncryptedUrl(trimmed)) return trimmed;
  if (!isSafeHttpUrl(trimmed)) {
    throw new Error('Only http:// and https:// stream URLs can be encrypted.');
  }
  const key = getStreamCryptoKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  const combined = Buffer.concat([encrypted, authTag]);
  return `${ENCRYPTED_URL_PREFIX}${iv.toString('base64url')}:${combined.toString('base64url')}`;
}

export function decryptStreamUrl(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  if (!isEncryptedUrl(trimmed)) return trimmed;
  const body = trimmed.slice(ENCRYPTED_URL_PREFIX.length);
  const sep = body.indexOf(':');
  if (sep <= 0 || sep >= body.length - 1) {
    throw new Error('Invalid encrypted stream URL format.');
  }
  const iv = Buffer.from(body.slice(0, sep), 'base64url');
  const combined = Buffer.from(body.slice(sep + 1), 'base64url');
  if (iv.length !== 12 || combined.length <= 16) {
    throw new Error('Invalid encrypted stream URL payload.');
  }
  const ciphertext = combined.subarray(0, combined.length - 16);
  const authTag = combined.subarray(combined.length - 16);

  let lastError = null;
  for (const seed of getCandidateSeeds()) {
    try {
      const key = getStreamCryptoKey(seed);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8').trim();
      if (!isSafeHttpUrl(decrypted)) {
        throw new Error('Decrypted stream URL must be http:// or https://.');
      }
      return decrypted;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('Failed to decrypt stream URL.');
}

function stripControlChars(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out.trim();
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

export function sanitizeChannelsPayload(input, options = {}) {
  const encryptUrls = Boolean(options.encryptUrls);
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
      if (!s || typeof s !== 'object' || typeof s.url !== 'string' || !s.url.trim()) {
        return { error: `Channel "${name}", Source ${j + 1}: stream URL required.` };
      }
      const rawUrl = s.url.trim();
      let plainUrl = rawUrl;
      let alreadyEncrypted = false;
      if (isEncryptedUrl(rawUrl)) {
        alreadyEncrypted = true;
        try {
          plainUrl = decryptStreamUrl(rawUrl);
        } catch {
          return { error: `Channel "${name}", Source ${j + 1}: invalid encrypted stream URL.` };
        }
      } else if (!isSafeHttpUrl(rawUrl)) {
        return { error: `Channel "${name}", Source ${j + 1}: valid http/https URL required.` };
      }

      const rawType = typeof s.type === 'string' ? s.type.trim().toLowerCase() : '';
      if (rawType && rawType !== 'hls' && rawType !== 'dash' && rawType !== 'embed') {
        return { error: `Channel "${name}", Source ${j + 1}: unsupported stream type.` };
      }
      const resolvedType =
        rawType === 'dash' || rawType === 'embed' || rawType === 'hls'
          ? rawType
          : detectStreamType(plainUrl);

      const finalUrl = encryptUrls
        ? alreadyEncrypted
          ? rawUrl
          : encryptStreamUrl(plainUrl)
        : rawUrl;

      const sourceObj = {
        name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 60) : `Server ${j + 1}`,
        url: finalUrl,
      };
      if (resolvedType !== 'hls' || encryptUrls || rawType === 'hls') {
        sourceObj.type = resolvedType;
      }
      if (resolvedType === 'dash' && s.drm && typeof s.drm === 'object') {
        const rawScheme = typeof s.drm.scheme === 'string' ? s.drm.scheme.trim().toLowerCase() : '';
        let normalizedScheme = '';
        if (rawScheme === 'clearkey' || rawScheme === 'org.w3.clearkey') normalizedScheme = 'clearkey';
        else if (rawScheme === 'widevine' || rawScheme === 'com.widevine.alpha') normalizedScheme = 'widevine';
        else if (rawScheme === 'playready' || rawScheme === 'com.microsoft.playready') normalizedScheme = 'playready';
        else if (rawScheme) {
          return { error: `Channel "${name}", Source ${j + 1}: unsupported DRM scheme.` };
        }
        const licenseUrl = typeof s.drm.licenseUrl === 'string' ? stripControlChars(s.drm.licenseUrl) : '';
        if (licenseUrl && !isSafeHttpUrl(licenseUrl)) {
          return { error: `Channel "${name}", Source ${j + 1}: invalid DRM license URL.` };
        }
        const kid = typeof s.drm.kid === 'string' ? s.drm.kid.trim().slice(0, 128) : '';
        const key = typeof s.drm.key === 'string' ? s.drm.key.trim().slice(0, 128) : '';
        const drmObj = {};
        if (normalizedScheme) drmObj.scheme = normalizedScheme;
        if (licenseUrl) drmObj.licenseUrl = licenseUrl.slice(0, 512);
        if (kid && key) {
          drmObj.kid = kid;
          drmObj.key = key;
        }
        if (drmObj.licenseUrl || (drmObj.kid && drmObj.key)) {
          if (!drmObj.scheme) drmObj.scheme = 'clearkey';
          sourceObj.drm = drmObj;
        }
      }
      if (s.headers && typeof s.headers === 'object') {
        const cleanHeaders = {};
        if (typeof s.headers.origin === 'string' && stripControlChars(s.headers.origin)) {
          const origin = stripControlChars(s.headers.origin);
          if (!isSafeHttpUrl(origin)) {
            return { error: `Channel "${name}", Source ${j + 1}: invalid HTTP Origin URL.` };
          }
          cleanHeaders.origin = origin.slice(0, 300);
        }
        if (typeof s.headers.referer === 'string' && stripControlChars(s.headers.referer)) {
          const referer = stripControlChars(s.headers.referer);
          if (!isSafeHttpUrl(referer)) {
            return { error: `Channel "${name}", Source ${j + 1}: invalid HTTP Referer URL.` };
          }
          cleanHeaders.referer = referer.slice(0, 300);
        }
        if (typeof s.headers.userAgent === 'string' && stripControlChars(s.headers.userAgent)) {
          cleanHeaders.userAgent = stripControlChars(s.headers.userAgent).slice(0, 512);
        }
        if (typeof s.headers.cookie === 'string' && stripControlChars(s.headers.cookie)) {
          cleanHeaders.cookie = stripControlChars(s.headers.cookie).slice(0, 1024);
        }
        if (Object.keys(cleanHeaders).length > 0) {
          sourceObj.headers = cleanHeaders;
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
    if (typeof raw.tvgId === 'string' && stripControlChars(raw.tvgId)) {
      entry.tvgId = stripControlChars(raw.tvgId).slice(0, 120);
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
