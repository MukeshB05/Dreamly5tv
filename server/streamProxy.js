import dns from 'dns/promises';
import net from 'net';
import { Readable } from 'stream';
import { hasSameOriginIfPresent, isSafeHttpUrl } from './channelsApi.js';

const MAX_REDIRECTS = 5;
const UPSTREAM_TIMEOUT_MS = 15000;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024; // 2 MiB
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function stripControlChars(value) {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += value[i];
  }
  return out.trim();
}

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  const zoneIdx = ip.indexOf('%');
  const clean = zoneIdx >= 0 ? ip.slice(0, zoneIdx) : ip;
  const family = net.isIP(clean);
  if (family === 4) return isPrivateOrReservedIpv4(clean);
  if (family === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true; // ULA fc00::/7
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (clean.startsWith('ff')) return true; // multicast
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIpv4(mapped);
      const hexParts = mapped.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0], 16);
        const lo = parseInt(hexParts[1], 16);
        if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
          const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
          return isPrivateOrReservedIpv4(ipv4);
        }
      }
      return true;
    }
    return false;
  }
  return true;
}

function isBlockedHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }
  if (host === 'metadata.google.internal' || host === 'metadata') return true;
  return false;
}

async function validateUpstreamUrl(rawUrl) {
  if (!isSafeHttpUrl(rawUrl)) {
    return { error: 'Stream URL must use http:// or https://.' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { error: 'Invalid stream URL.' };
  }
  if (parsed.username || parsed.password) {
    return { error: 'Credentials in proxy URL are not allowed.' };
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(hostname)) {
    return { error: 'Target host is blocked.' };
  }
  if (net.isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      return { error: 'Private or loopback addresses are blocked.' };
    }
    return { url: parsed.toString() };
  }
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!records.length || records.some((rec) => isPrivateOrReservedIp(rec.address))) {
      return { error: 'Target host resolves to a restricted address.' };
    }
  } catch {
    return { error: 'Could not resolve stream host.' };
  }
  return { url: parsed.toString() };
}

function buildUpstreamHeaders(params, clientRange) {
  const headers = {
    Accept: '*/*',
    'Accept-Encoding': 'identity',
    'User-Agent': DEFAULT_UA,
  };
  if (params.origin && isSafeHttpUrl(params.origin)) {
    try {
      headers.Origin = new URL(params.origin).origin;
    } catch {
      // ignore invalid origin
    }
  }
  if (params.referer && isSafeHttpUrl(params.referer)) {
    try {
      const refParsed = new URL(params.referer);
      headers.Referer = (refParsed.pathname === '/' && !refParsed.search && !params.referer.endsWith('/')
        ? `${refParsed.origin}/`
        : refParsed.toString()
      ).slice(0, 300);
    } catch {
      headers.Referer = params.referer.slice(0, 300);
    }
  }
  if (params.userAgent) {
    const cleanUa = stripControlChars(params.userAgent).slice(0, 512);
    if (cleanUa) headers['User-Agent'] = cleanUa;
  }
  if (params.cookie) {
    const cleanCookie = stripControlChars(params.cookie).slice(0, 1024);
    if (cleanCookie) headers.Cookie = cleanCookie;
  }
  if (clientRange && /^bytes=\d*-\d*(?:,\s*\d*-\d*)*$/.test(clientRange)) {
    headers.Range = clientRange;
  }
  return headers;
}

function makeProxyHref(targetUrl, params) {
  const qs = new URLSearchParams();
  qs.set('url', targetUrl);
  if (params.origin) qs.set('origin', params.origin);
  if (params.referer) qs.set('referer', params.referer);
  if (params.userAgent) qs.set('ua', params.userAgent);
  if (params.cookie) qs.set('cookie', params.cookie);
  return `/api/stream-proxy?${qs.toString()}`;
}

function resolveAbsoluteMediaUrl(uri, baseUrl) {
  const trimmed = uri.trim();
  if (!trimmed || trimmed.startsWith('/api/stream-proxy?')) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

function extractSameOriginAuthParams(baseUrl) {
  const auth = {};
  try {
    const parsed = new URL(baseUrl);
    for (const key of ['hdnea', 'hdnts']) {
      const val = parsed.searchParams.get(key);
      if (val) auth[key] = val;
    }
  } catch {
    // ignore malformed url
  }
  return auth;
}

function appendSameOriginAuthParams(targetUrl, baseUrl, authParams) {
  const keys = Object.keys(authParams);
  if (keys.length === 0) return targetUrl;
  try {
    const baseParsed = new URL(baseUrl);
    const targetParsed = new URL(targetUrl);
    if (targetParsed.origin !== baseParsed.origin) return targetUrl;
    for (const key of keys) {
      if (!targetParsed.searchParams.has(key)) {
        targetParsed.searchParams.set(key, authParams[key]);
      }
    }
    return targetParsed.toString();
  } catch {
    return targetUrl;
  }
}

export function rewriteM3u8Playlist(playlistText, baseUrl, params) {
  const authParams = extractSameOriginAuthParams(baseUrl);
  const lines = playlistText.split(/\r?\n/);
  const rewritten = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      return line.replace(/URI="([^"]+)"/g, (_match, rawUri) => {
        const abs = resolveAbsoluteMediaUrl(rawUri, baseUrl);
        if (!abs) return `URI="${rawUri}"`;
        const withAuth = appendSameOriginAuthParams(abs, baseUrl, authParams);
        return `URI="${makeProxyHref(withAuth, params)}"`;
      });
    }
    const abs = resolveAbsoluteMediaUrl(trimmed, baseUrl);
    if (!abs) return line;
    const withAuth = appendSameOriginAuthParams(abs, baseUrl, authParams);
    return makeProxyHref(withAuth, params);
  });
  return rewritten.join('\n');
}

function isLikelyM3u8(url, contentType, firstChunkText) {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u8')) return true;
  if (/\.m3u8(\?|$|#)/i.test(url)) return true;
  if (firstChunkText && firstChunkText.trimStart().startsWith('#EXTM3U')) return true;
  return false;
}

function isAllowedSafeMediaContentType(ct) {
  const lower = String(ct || '').toLowerCase().split(';')[0].trim();
  if (!lower) return false;
  return (
    lower.includes('mpegurl') ||
    lower.includes('dash+xml') ||
    lower === 'application/xml' ||
    lower === 'text/xml' ||
    lower.startsWith('video/') ||
    lower.startsWith('audio/') ||
    lower === 'application/octet-stream' ||
    lower === 'application/mp4' ||
    lower === 'text/vtt' ||
    lower === 'text/plain'
  );
}

function sendJsonError(res, status, message) {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify({ error: message }));
}

function isCrossSiteBrowserRequest(req) {
  const fetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  return fetchSite === 'cross-site';
}

async function fetchWithValidatedRedirects(initialUrl, upstreamHeaders, signal) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const check = await validateUpstreamUrl(currentUrl);
    if (check.error) {
      return { error: check.error, status: 403 };
    }
    const response = await fetch(check.url, {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'manual',
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) {
        return { error: 'Upstream redirect missing Location header.', status: 502 };
      }
      try {
        currentUrl = new URL(location, check.url).toString();
      } catch {
        return { error: 'Invalid upstream redirect URL.', status: 502 };
      }
      await response.body?.cancel().catch(() => {});
      continue;
    }
    return { response, finalUrl: check.url };
  }
  return { error: 'Too many redirects from stream server.', status: 502 };
}

export async function handleStreamProxyRequest(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJsonError(res, 405, 'Method not allowed.');
  }
  if (!hasSameOriginIfPresent(req) || isCrossSiteBrowserRequest(req)) {
    return sendJsonError(res, 403, 'Cross-origin proxy requests are blocked.');
  }

  let parsedReqUrl;
  try {
    parsedReqUrl = new URL(req.url || '/', 'http://localhost');
  } catch {
    return sendJsonError(res, 400, 'Invalid request URL.');
  }

  const targetUrl = (parsedReqUrl.searchParams.get('url') || '').trim();
  const params = {
    origin: stripControlChars(parsedReqUrl.searchParams.get('origin') || '').slice(0, 300),
    referer: stripControlChars(parsedReqUrl.searchParams.get('referer') || '').slice(0, 300),
    userAgent: stripControlChars(parsedReqUrl.searchParams.get('ua') || '').slice(0, 512),
    cookie: stripControlChars(parsedReqUrl.searchParams.get('cookie') || '').slice(0, 1024),
  };

  if (!targetUrl) {
    return sendJsonError(res, 400, 'Missing url parameter.');
  }
  if (params.origin && !isSafeHttpUrl(params.origin)) {
    return sendJsonError(res, 400, 'Invalid origin header URL.');
  }
  if (params.referer && !isSafeHttpUrl(params.referer)) {
    return sendJsonError(res, 400, 'Invalid referer header URL.');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
  res.on('close', () => {
    clearTimeout(timeout);
    if (!res.writableEnded) controller.abort();
  });

  try {
    const upstreamHeaders = buildUpstreamHeaders(params, req.headers.range);
    const result = await fetchWithValidatedRedirects(targetUrl, upstreamHeaders, controller.signal);
    if (result.error) {
      return sendJsonError(res, result.status || 403, result.error);
    }

    const { response, finalUrl } = result;
    if (!response.ok && response.status !== 206) {
      let detail = `Upstream stream returned HTTP ${response.status}.`;
      if (response.status === 403) {
        detail =
          'Upstream stream returned HTTP 403 (Access Denied — stream CDN may block this server IP/region or reject the headers).';
      } else if (response.status === 404) {
        detail = 'Upstream stream returned HTTP 404 (stream not found or link expired).';
      }
      await response.body?.cancel().catch(() => {});
      return sendJsonError(
        res,
        response.status >= 400 && response.status < 600 ? response.status : 502,
        detail,
      );
    }

    const upstreamContentType = response.headers.get('content-type') || '';
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');

    const isHead = req.method === 'HEAD';
    const ctLower = upstreamContentType.toLowerCase().split(';')[0].trim();
    const looksLikePlaylist =
      !isHead && (isLikelyM3u8(finalUrl, upstreamContentType, '') || ctLower === 'text/plain');
    if (looksLikePlaylist) {
      const contentLen = Number(response.headers.get('content-length') || 0);
      if (contentLen > MAX_PLAYLIST_BYTES) {
        await response.body?.cancel().catch(() => {});
        return sendJsonError(res, 502, 'Playlist exceeds maximum allowed size.');
      }
      const chunks = [];
      let total = 0;
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_PLAYLIST_BYTES) {
            await reader.cancel().catch(() => {});
            return sendJsonError(res, 502, 'Playlist exceeds maximum allowed size.');
          }
          chunks.push(Buffer.from(value));
        }
      }
      const rawText = Buffer.concat(chunks).toString('utf8');
      if (rawText.trimStart().startsWith('#EXTM3U')) {
        const rewritten = rewriteM3u8Playlist(rawText, finalUrl, params);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        return res.end(rewritten);
      }
      res.statusCode = response.status;
      res.setHeader(
        'Content-Type',
        isAllowedSafeMediaContentType(upstreamContentType) ? upstreamContentType : 'application/octet-stream',
      );
      return res.end(Buffer.concat(chunks));
    }

    // Stream binary media segments or DASH manifests straight through
    res.statusCode = response.status;
    res.setHeader(
      'Content-Type',
      isAllowedSafeMediaContentType(upstreamContentType) ? upstreamContentType : 'application/octet-stream',
    );
    const contentLength = response.headers.get('content-length');
    const contentRange = response.headers.get('content-range');
    const acceptRanges = response.headers.get('accept-ranges');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    if (contentRange) res.setHeader('Content-Range', contentRange);
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    if (req.method === 'HEAD' || !response.body) {
      await response.body?.cancel().catch(() => {});
      return res.end();
    }

    const nodeStream = Readable.fromWeb(response.body);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    return nodeStream.pipe(res);
  } catch (err) {
    if (err?.name === 'AbortError') {
      return sendJsonError(res, 504, 'Upstream stream request timed out.');
    }
    return sendJsonError(res, 502, 'Could not connect to upstream stream server.');
  } finally {
    clearTimeout(timeout);
  }
}
