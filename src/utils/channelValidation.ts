import type { Channel, ChannelSource } from '../types';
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
    const kid = typeof raw.drm.kid === 'string' ? raw.drm.kid.trim() : '';
    const key = typeof raw.drm.key === 'string' ? raw.drm.key.trim() : '';
    if (kid && key) {
      source.drm = { kid: kid.slice(0, 128), key: key.slice(0, 128) };
    }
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
      const kid = (s.drm.kid || '').trim();
      const key = (s.drm.key || '').trim();
      if ((kid && !key) || (!kid && key)) {
        return { error: `Source ${i + 1}: provide both ClearKey KID and Key, or leave both blank.` };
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

  return { channel };
}
