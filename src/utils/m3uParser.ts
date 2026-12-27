import type { DrmConfig, SourceHeaders } from '../types';
import { detectStreamType, isSafeHttpUrl, isSafeImageSrc, type StreamType } from './channelValidation';

export interface ParsedM3uEntry {
  name: string;
  number: string;
  tvgId: string;
  img: string;
  imgFallback: string;
  categories: string[];
  url: string;
  type: StreamType;
  drm?: DrmConfig;
  headers?: SourceHeaders;
}

function stripControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out.trim();
}

function findUnquotedComma(line: string): number {
  let inQuotes = false;
  let quoteChar = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === quoteChar && line[i - 1] !== '\\') {
        inQuotes = false;
        quoteChar = '';
      }
    } else if (ch === '"' || ch === "'") {
      inQuotes = true;
      quoteChar = ch;
    } else if (ch === ',') {
      return i;
    }
  }
  return -1;
}

function parseExtinfAttributes(metaPart: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(metaPart)) !== null) {
    const key = match[1].toLowerCase();
    const val = (match[2] ?? match[3] ?? match[4] ?? '').trim();
    if (val) attrs[key] = stripControlChars(val);
  }
  return attrs;
}

function applyHeaderPair(target: SourceHeaders, rawKey: string, rawValue: string): void {
  const key = rawKey.trim().toLowerCase().replace(/^http-/, '');
  const val = stripControlChars(rawValue);
  if (!val) return;
  if (key === 'origin' && isSafeHttpUrl(val)) {
    target.origin = val.slice(0, 300);
  } else if ((key === 'referrer' || key === 'referer') && isSafeHttpUrl(val)) {
    target.referer = val.slice(0, 300);
  } else if (key === 'user-agent' || key === 'useragent') {
    target.userAgent = val.slice(0, 512);
  } else if (key === 'cookie') {
    target.cookie = val.slice(0, 1024);
  }
}

function splitUrlAndPipeHeaders(rawUrlLine: string, headers: SourceHeaders): string {
  const pipeIdx = rawUrlLine.indexOf('|');
  if (pipeIdx === -1) return rawUrlLine.trim();
  const baseUrl = rawUrlLine.slice(0, pipeIdx).trim();
  const queryPart = rawUrlLine.slice(pipeIdx + 1).trim();
  if (queryPart) {
    for (const seg of queryPart.split('&')) {
      const eq = seg.indexOf('=');
      if (eq <= 0) continue;
      const k = seg.slice(0, eq);
      const rawV = seg.slice(eq + 1);
      let decodedV = rawV;
      try {
        decodedV = decodeURIComponent(rawV);
      } catch {
        // Keep raw value if not percent-encoded
      }
      applyHeaderPair(headers, k, decodedV);
    }
  }
  return baseUrl;
}

function cleanHeaders(headers: SourceHeaders): SourceHeaders | undefined {
  const out: SourceHeaders = {};
  if (headers.origin) out.origin = headers.origin;
  if (headers.referer) out.referer = headers.referer;
  if (headers.userAgent) out.userAgent = headers.userAgent;
  if (headers.cookie) out.cookie = headers.cookie;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseM3uText(rawInput: string): {
  entries: ParsedM3uEntry[];
  error?: string;
} {
  const text = (rawInput || '').trim();
  if (!text) {
    return { entries: [], error: 'Paste an #EXTINF entry and stream URL first.' };
  }

  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries: ParsedM3uEntry[] = [];

  let curName = '';
  let curNumber = '';
  let curTvgId = '';
  let curImg = '';
  let curImgFallback = '';
  let curCategories: string[] = [];
  let curHeaders: SourceHeaders = {};
  let curDrm: DrmConfig | undefined;

  const resetPending = () => {
    curName = '';
    curNumber = '';
    curTvgId = '';
    curImg = '';
    curImgFallback = '';
    curCategories = [];
    curHeaders = {};
    curDrm = undefined;
  };

  for (const line of lines) {
    if (/^#EXTM3U/i.test(line)) continue;

    if (/^#EXTINF:/i.test(line)) {
      resetPending();
      const body = line.replace(/^#EXTINF:/i, '');
      const commaIdx = findUnquotedComma(body);
      const metaPart = commaIdx >= 0 ? body.slice(0, commaIdx) : body;
      const titlePart = commaIdx >= 0 ? stripControlChars(body.slice(commaIdx + 1)) : '';
      const attrs = parseExtinfAttributes(metaPart);

      curName = titlePart || attrs['tvg-name'] || '';
      curTvgId = attrs['tvg-id'] || '';
      if (attrs['tvg-chno'] && /^\d{1,6}$/.test(attrs['tvg-chno'])) {
        curNumber = attrs['tvg-chno'];
      }
      if (attrs['tvg-logo'] && isSafeImageSrc(attrs['tvg-logo'])) {
        curImg = attrs['tvg-logo'];
      }
      if (attrs['group-logo'] && isSafeImageSrc(attrs['group-logo'])) {
        curImgFallback = attrs['group-logo'];
      }
      if (attrs['group-title']) {
        curCategories = attrs['group-title']
          .split(';')
          .map((c) => stripControlChars(c))
          .filter(Boolean);
      }
      continue;
    }

    if (/^#?EXTVLCOPT:/i.test(line)) {
      const rest = line.replace(/^#?EXTVLCOPT:/i, '').trim();
      const eqIdx = rest.indexOf('=');
      if (eqIdx > 0) {
        applyHeaderPair(curHeaders, rest.slice(0, eqIdx), rest.slice(eqIdx + 1));
      }
      continue;
    }

    if (/^#?EXTHTTP:/i.test(line)) {
      const rest = line.replace(/^#?EXTHTTP:/i, '').trim();
      try {
        const parsed = JSON.parse(rest);
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (typeof v === 'string') applyHeaderPair(curHeaders, k, v);
          }
        }
      } catch {
        // ignore invalid #EXTHTTP JSON
      }
      continue;
    }

    if (/^#?KODIPROP:/i.test(line)) {
      const rest = line.replace(/^#?KODIPROP:/i, '').trim();
      const eqIdx = rest.indexOf('=');
      if (eqIdx > 0) {
        const key = rest.slice(0, eqIdx).trim().toLowerCase();
        const val = stripControlChars(rest.slice(eqIdx + 1));
        if (key === 'inputstream.adaptive.license_type') {
          const lt = val.toLowerCase();
          if (lt.includes('widevine')) curDrm = { ...(curDrm || {}), scheme: 'widevine' };
          else if (lt.includes('playready')) curDrm = { ...(curDrm || {}), scheme: 'playready' };
          else if (lt.includes('clearkey')) curDrm = { ...(curDrm || {}), scheme: 'clearkey' };
        } else if (key === 'inputstream.adaptive.license_key') {
          if (isSafeHttpUrl(val)) {
            curDrm = { ...(curDrm || {}), licenseUrl: val.slice(0, 512) };
          } else if (val.startsWith('{')) {
            try {
              const jwk = JSON.parse(val) as { keys?: Array<{ kid?: unknown; k?: unknown }> };
              const firstKey = Array.isArray(jwk?.keys) ? jwk.keys[0] : null;
              const kid = typeof firstKey?.kid === 'string' ? firstKey.kid.trim() : '';
              const k = typeof firstKey?.k === 'string' ? firstKey.k.trim() : '';
              if (kid && k) {
                curDrm = {
                  ...(curDrm || {}),
                  scheme: curDrm?.scheme || 'clearkey',
                  kid: kid.slice(0, 128),
                  key: k.slice(0, 128),
                };
              }
            } catch {
              // ignore invalid JSON ClearKey payload
            }
          } else if (val.includes(':')) {
            const colonIdx = val.indexOf(':');
            const kid = val.slice(0, colonIdx).trim();
            const k = val.slice(colonIdx + 1).trim();
            if (kid && k && !val.startsWith('http')) {
              curDrm = {
                ...(curDrm || {}),
                scheme: curDrm?.scheme || 'clearkey',
                kid: kid.slice(0, 128),
                key: k.slice(0, 128),
              };
            }
          }
        } else if (key === 'inputstream.adaptive.stream_headers') {
          for (const seg of val.split('&')) {
            const segEq = seg.indexOf('=');
            if (segEq <= 0) continue;
            const hk = seg.slice(0, segEq);
            let hv = seg.slice(segEq + 1);
            try {
              hv = decodeURIComponent(hv);
            } catch {
              // keep raw value
            }
            applyHeaderPair(curHeaders, hk, hv);
          }
        } else if (key === 'inputstream.adaptive.manifest_type') {
          const mt = val.toLowerCase();
          if ((mt === 'mpd' || mt === 'dash') && !curDrm) {
            curDrm = { scheme: 'clearkey' };
          }
        }
      }
      continue;
    }

    if (line.startsWith('#')) continue;

    if (/^\d{1,6}$/.test(line)) {
      curNumber = line;
      continue;
    }

    const baseUrl = splitUrlAndPipeHeaders(line, curHeaders);
    if (isSafeHttpUrl(baseUrl)) {
      const detectedType = detectStreamType(baseUrl);
      const isExplicitHls = /\.m3u8(\?|$|#)/i.test(baseUrl);
      const type: StreamType = curDrm && !isExplicitHls ? 'dash' : detectedType;
      const hasUsableDrm = Boolean(
        curDrm && (curDrm.licenseUrl || (curDrm.kid && curDrm.key) || curDrm.scheme),
      );
      entries.push({
        name: curName,
        number: curNumber,
        tvgId: curTvgId,
        img: curImg,
        imgFallback: curImgFallback,
        categories: curCategories,
        url: baseUrl,
        type,
        ...(type === 'dash' && hasUsableDrm ? { drm: curDrm } : {}),
        ...(cleanHeaders(curHeaders) ? { headers: cleanHeaders(curHeaders) } : {}),
      });
      resetPending();
    }
  }

  if (entries.length === 0) {
    return {
      entries: [],
      error: 'No valid http:// or https:// stream URL found in the pasted M3U block.',
    };
  }

  return { entries };
}
