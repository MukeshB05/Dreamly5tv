import type { Channel, ChannelSource, DrmConfig, DrmScheme, SourceHeaders } from '../types';
import { isEncryptedUrl } from './urlCrypto';

export type StreamType = 'hls' | 'dash' | 'embed';

export const ALLOWED_STREAM_TYPES: StreamType[] = ['hls', 'dash', 'embed'];

export function isSafeHttpUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafeImageSrc(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//') && !trimmed.includes('..');
  }
  return isSafeHttpUrl(trimmed);
}

export function detectStreamType(url: string): StreamType {
  const lower = url.trim().toLowerCase();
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

export function getPrimarySourceTypes(channel: Channel): StreamType[] {
  const set = new Set<StreamType>();
  for (const src of channel.sources || []) {
    const t = (src.type || detectStreamType(src.url || '')).toLowerCase();
    if (t === 'dash' || t === 'embed' || t === 'hls') set.add(t);
  }
  return Array.from(set);
}

export function isYouTubeEmbedUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host.includes('youtube.com') || host.includes('youtube-nocookie.com');
  } catch {
    return false;
  }
}

export function ensureUnmutedEmbedUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed || !isSafeHttpUrl(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    const params = parsed.searchParams;

    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      params.set('mute', '0');
      if (!params.has('enablejsapi')) params.set('enablejsapi', '1');
      if (typeof window !== 'undefined' && window.location?.origin) {
        params.set('origin', window.location.origin);
      }
      return parsed.toString();
    }
    if (host.includes('dailymotion.com')) {
      params.set('mute', 'false');
      return parsed.toString();
    }
    if (host.includes('twitch.tv')) {
      params.set('muted', 'false');
      return parsed.toString();
    }
    if (host.includes('yt-live-worker') || (host.includes('workers.dev') && params.has('channel'))) {
      params.set('mute', '0');
      return parsed.toString();
    }
    if (params.get('mute') === '1' || params.get('mute') === 'true') {
      params.set('mute', '0');
    }
    if (params.get('muted') === '1' || params.get('muted') === 'true') {
      params.set('muted', 'false');
    }
    return parsed.toString();
  } catch {
    return trimmed;
  }
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out.trim();
}

export function sanitizeSourceHeaders(raw: unknown): { headers?: SourceHeaders; error?: string } {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Partial<SourceHeaders>;
  const headers: SourceHeaders = {};

  const origin = typeof input.origin === 'string' ? stripControlChars(input.origin) : '';
  if (origin) {
    if (!isSafeHttpUrl(origin)) {
      return { error: 'HTTP Origin must be a valid http:// or https:// URL.' };
    }
    headers.origin = origin.slice(0, 300);
  }

  const referer = typeof input.referer === 'string' ? stripControlChars(input.referer) : '';
  if (referer) {
    if (!isSafeHttpUrl(referer)) {
      return { error: 'HTTP Referer must be a valid http:// or https:// URL.' };
    }
    headers.referer = referer.slice(0, 300);
  }

  const userAgent = typeof input.userAgent === 'string' ? stripControlChars(input.userAgent) : '';
  if (userAgent) {
    headers.userAgent = userAgent.slice(0, 512);
  }

  const cookie = typeof input.cookie === 'string' ? stripControlChars(input.cookie) : '';
  if (cookie) {
    headers.cookie = cookie.slice(0, 1024);
  }

  return Object.keys(headers).length > 0 ? { headers } : {};
}

export function hasSourceHeaders(headers?: SourceHeaders | null): boolean {
  return Boolean(
    headers &&
      (headers.origin?.trim() ||
        headers.referer?.trim() ||
        headers.userAgent?.trim() ||
        headers.cookie?.trim()),
  );
}

export function hasCustomHeaders(channel: Channel): boolean {
  return (channel.sources || []).some((s) => hasSourceHeaders(s.headers));
}

export function hasSourceDrm(source?: ChannelSource | null): boolean {
  const drm = source?.drm;
  return Boolean(drm && (drm.licenseUrl?.trim() || (drm.kid?.trim() && drm.key?.trim())));
}

export function buildProxiedStreamUrl(rawUrl: string, headers?: SourceHeaders | null): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || !isSafeHttpUrl(trimmed) || !hasSourceHeaders(headers)) {
    return trimmed;
  }
  const params = new URLSearchParams();
  params.set('url', trimmed);
  if (headers?.origin?.trim() && isSafeHttpUrl(headers.origin)) {
    params.set('origin', headers.origin.trim());
  }
  if (headers?.referer?.trim() && isSafeHttpUrl(headers.referer)) {
    params.set('referer', headers.referer.trim());
  }
  if (headers?.userAgent?.trim()) {
    params.set('ua', stripControlChars(headers.userAgent).slice(0, 512));
  }
  if (headers?.cookie?.trim()) {
    params.set('cookie', stripControlChars(headers.cookie).slice(0, 1024));
  }
  return `/api/stream-proxy?${params.toString()}`;
}

export function normalizeClearKeyHex(value?: string | null): string {
  const raw = (value || '').trim();
  if (!raw) return '';
  const noHyphens = raw.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(noHyphens)) {
    return noHyphens.toLowerCase();
  }
  // Support 16-byte base64 / base64url ClearKey values
  if (/^[A-Za-z0-9+/_-]{22,24}={0,2}$/.test(raw) && typeof atob === 'function') {
    try {
      const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '==='.slice((normalized.length + 3) % 4);
      const bin = atob(padded);
      if (bin.length === 16) {
        let hex = '';
        for (let i = 0; i < bin.length; i++) {
          hex += bin.charCodeAt(i).toString(16).padStart(2, '0');
        }
        return hex;
      }
    } catch {
      // fall through
    }
  }
  return raw.toLowerCase();
}

export function formatShakaError(err: unknown): string {
  const errorObj = err as { code?: unknown; data?: unknown } | null;
  const code = Number(errorObj?.code || 0);
  const data = Array.isArray(errorObj?.data) ? errorObj.data : [];
  if (code === 1001) {
    const httpStatus = Number(data[1] || 0);
    if (httpStatus === 403) {
      return 'DASH manifest blocked (HTTP 403 — Access Denied, expired token, or region block).';
    }
    if (httpStatus === 404) {
      return 'DASH manifest not found (HTTP 404 — check stream URL or expired link).';
    }
    if (httpStatus === 400) {
      return 'DASH manifest rejected (HTTP 400 — invalid request or expired token).';
    }
    if (httpStatus >= 400) {
      return `DASH manifest returned HTTP ${httpStatus}.`;
    }
  }
  if (code === 1002) {
    return 'Network or CORS error loading DASH manifest. Check the URL, internet connection, or required HTTP headers.';
  }
  if (code === 1003) {
    return 'DASH manifest request timed out.';
  }
  if (code >= 4000 && code < 5000) {
    return `Invalid DASH manifest format (Shaka code ${code}).`;
  }
  if (code >= 6000 && code < 7000) {
    return `DRM error (Shaka code ${code}). Check the DRM scheme, license URL, or ClearKey KID and Key.`;
  }
  return code
    ? `Failed to load DASH stream (Shaka code ${code}).`
    : 'Failed to load DASH manifest. Check URL, CORS, or DRM settings.';
}

export function normalizeDrmScheme(value?: unknown): DrmScheme | '' | null {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return '';
  if (raw === 'clearkey' || raw === 'org.w3.clearkey') return 'clearkey';
  if (raw === 'widevine' || raw === 'com.widevine.alpha') return 'widevine';
  if (raw === 'playready' || raw === 'com.microsoft.playready') return 'playready';
  return null;
}

export function sanitizeDrmConfig(raw: unknown): { drm?: DrmConfig; error?: string } {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Partial<DrmConfig>;
  const scheme = normalizeDrmScheme(input.scheme);
  if (scheme === null) {
    return { error: 'Unsupported DRM scheme. Choose clearkey, widevine, or playready.' };
  }
  const licenseUrl = typeof input.licenseUrl === 'string' ? stripControlChars(input.licenseUrl) : '';
  if (licenseUrl && !isSafeHttpUrl(licenseUrl)) {
    return { error: 'DRM License URL must be a valid http:// or https:// URL.' };
  }
  const kid = typeof input.kid === 'string' ? input.kid.trim() : '';
  const key = typeof input.key === 'string' ? input.key.trim() : '';
  if ((kid && !key) || (!kid && key)) {
    return { error: 'Provide both ClearKey KID and Key, or leave both blank.' };
  }
  const drm: DrmConfig = {};
  if (scheme) drm.scheme = scheme;
  if (licenseUrl) drm.licenseUrl = licenseUrl.slice(0, 512);
  if (kid && key) {
    drm.kid = kid.slice(0, 128);
    drm.key = key.slice(0, 128);
  }
  if (!drm.licenseUrl && !(drm.kid && drm.key)) {
    return {};
  }
  if (!drm.scheme) drm.scheme = 'clearkey';
  return { drm };
}

export function buildShakaDrmConfig(drm?: DrmConfig | null): {
  clearKeys?: Record<string, string>;
  servers?: Record<string, string>;
} {
  if (!drm) return { clearKeys: {} };
  const scheme: DrmScheme =
    drm.scheme === 'widevine' || drm.scheme === 'playready' ? drm.scheme : 'clearkey';
  const licenseUrl = (drm.licenseUrl || '').trim();
  const normKid = normalizeClearKeyHex(drm.kid);
  const normKey = normalizeClearKeyHex(drm.key);

  if (scheme === 'widevine') {
    return licenseUrl ? { servers: { 'com.widevine.alpha': licenseUrl } } : {};
  }
  if (scheme === 'playready') {
    return licenseUrl ? { servers: { 'com.microsoft.playready': licenseUrl } } : {};
  }
  const cfg: { clearKeys?: Record<string, string>; servers?: Record<string, string> } = {};
  if (normKid && normKey) {
    cfg.clearKeys = { [normKid]: normKey };
  }
  if (licenseUrl) {
    cfg.servers = { 'org.w3.clearkey': licenseUrl };
  }
  return Object.keys(cfg).length > 0 ? cfg : { clearKeys: {} };
}

export function normalizeSource(raw: Partial<ChannelSource>, index: number): ChannelSource | null {
  const url = typeof raw.url === 'string' ? raw.url.trim() : '';
  if (!url || (!isSafeHttpUrl(url) && !isEncryptedUrl(url))) return null;

  const rawType = typeof raw.type === 'string' ? raw.type.trim().toLowerCase() : '';
  const type: StreamType =
    rawType === 'dash' || rawType === 'embed' || rawType === 'hls'
      ? rawType
      : isEncryptedUrl(url)
        ? 'hls'
        : detectStreamType(url);

  const source: ChannelSource = {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 60) : `Server ${index + 1}`,
    url,
  };

  if (type !== 'hls') {
    source.type = type;
  } else if (rawType === 'hls') {
    source.type = 'hls';
  }

  if (type === 'dash' && raw.drm && typeof raw.drm === 'object') {
    const { drm } = sanitizeDrmConfig(raw.drm);
    if (drm) source.drm = drm;
  }

  const { headers } = sanitizeSourceHeaders(raw.headers);
  if (headers) {
    source.headers = headers;
  }

  return source;
}

export function validateChannelInput(raw: Partial<Channel>): { channel?: Channel; error?: string } {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return { error: 'Channel name is required.' };
  if (name.length > 120) return { error: 'Channel name must be 120 characters or fewer.' };

  const img = typeof raw.img === 'string' ? raw.img.trim() : '';
  if (img && !isSafeImageSrc(img)) {
    return { error: 'Logo path must start with /, https://, or http:// (without "..").' };
  }

  const imgFallback = typeof raw.imgFallback === 'string' ? raw.imgFallback.trim() : '';
  if (imgFallback && !isSafeImageSrc(imgFallback)) {
    return { error: 'Fallback logo URL must start with /, https://, or http://.' };
  }

  const rawSources = Array.isArray(raw.sources) ? raw.sources : [];
  if (rawSources.length === 0) return { error: 'Add at least one stream source URL.' };

  const sources: ChannelSource[] = [];
  for (let i = 0; i < rawSources.length; i++) {
    const s = rawSources[i];
    if (!s || typeof s.url !== 'string' || !s.url.trim()) {
      return { error: `Source ${i + 1}: stream URL is required.` };
    }
    if (!isSafeHttpUrl(s.url) && !isEncryptedUrl(s.url)) {
      return { error: `Source ${i + 1}: stream URL must be a valid http:// or https:// URL.` };
    }
    if (s.type === 'dash' && s.drm) {
      const drmCheck = sanitizeDrmConfig(s.drm);
      if (drmCheck.error) {
        return { error: `Source ${i + 1}: ${drmCheck.error}` };
      }
    }
    if (s.headers) {
      const headerCheck = sanitizeSourceHeaders(s.headers);
      if (headerCheck.error) {
        return { error: `Source ${i + 1}: ${headerCheck.error}` };
      }
    }
    const normalized = normalizeSource(s, i);
    if (!normalized) {
      return { error: `Source ${i + 1}: invalid stream source.` };
    }
    sources.push(normalized);
  }

  const categories = Array.isArray(raw.category)
    ? raw.category.map((c) => String(c).trim()).filter(Boolean)
    : typeof raw.category === 'string'
      ? raw.category
          .split(',')
          .map((c) => c.trim())
          .filter(Boolean)
      : [];

  const description = typeof raw.description === 'string' ? raw.description.trim().slice(0, 120) : '';
  const numRaw = raw.number !== undefined && raw.number !== null ? String(raw.number).trim() : '';
  const tvgId = typeof raw.tvgId === 'string' ? stripControlChars(raw.tvgId).slice(0, 120) : '';

  const channel: Channel = {
    name,
    sources,
  };
  if (img) channel.img = img;
  if (imgFallback) channel.imgFallback = imgFallback;
  if (categories.length === 1) channel.category = categories[0];
  else if (categories.length > 1) channel.category = categories;
  if (description) channel.description = description;
  if (numRaw) channel.number = numRaw;
  if (tvgId) channel.tvgId = tvgId;

  return { channel };
}
