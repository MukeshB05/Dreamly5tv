import { useEffect, useRef, useState } from 'react';
import type { ChannelSource } from '../types';
import {
  buildProxiedStreamUrl,
  buildShakaDrmConfig,
  detectStreamType,
  ensureUnmutedEmbedUrl,
  formatShakaError,
  hasSourceDrm,
  hasSourceHeaders,
  isSafeHttpUrl,
} from '../utils/channelValidation';
import { decryptStreamUrl, isEncryptedUrl } from '../utils/urlCrypto';

interface StreamPreviewPlayerProps {
  source: ChannelSource | null;
  channelName?: string;
  onClose?: () => void;
}

export function StreamPreviewPlayer({ source, channelName, onClose }: StreamPreviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<any>(null);
  const shakaRef = useRef<any>(null);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState('Click "Test" on any source to preview it live.');
  const [resolvedUrl, setResolvedUrl] = useState('');

  const rawUrl = source?.url?.trim() || '';
  const type = source ? source.type || (isEncryptedUrl(rawUrl) ? 'hls' : detectStreamType(rawUrl)) : 'hls';
  const drmScheme = source?.drm?.scheme || 'clearkey';
  const drmLicenseUrl = source?.drm?.licenseUrl?.trim() || '';
  const drmKid = source?.drm?.kid?.trim() || '';
  const drmKey = source?.drm?.key?.trim() || '';
  const headerOrigin = source?.headers?.origin?.trim() || '';
  const headerReferer = source?.headers?.referer?.trim() || '';
  const headerUa = source?.headers?.userAgent?.trim() || '';
  const headerCookie = source?.headers?.cookie?.trim() || '';
  const useHeaderProxy = hasSourceHeaders({
    ...(headerOrigin ? { origin: headerOrigin } : {}),
    ...(headerReferer ? { referer: headerReferer } : {}),
    ...(headerUa ? { userAgent: headerUa } : {}),
    ...(headerCookie ? { cookie: headerCookie } : {}),
  });

  useEffect(() => {
    const cleanup = () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // ignore
        }
        hlsRef.current = null;
      }
      if (shakaRef.current) {
        const old = shakaRef.current;
        shakaRef.current = null;
        old.destroy().catch(() => {});
      }
      const v = videoRef.current;
      if (v) {
        v.onerror = null;
        v.onloadedmetadata = null;
        v.removeAttribute('src');
        v.load();
      }
    };

    cleanup();
    setResolvedUrl('');

    if (!source || !rawUrl) {
      setStatus('idle');
      setStatusMessage('Click "Test" on any source or "Preview" on a channel to test playback.');
      return cleanup;
    }

    let cancelled = false;
    setStatus('loading');
    setStatusMessage(`Connecting to ${type.toUpperCase()} stream...`);

    const startPreview = async () => {
      let url = rawUrl;
      try {
        url = await decryptStreamUrl(rawUrl);
      } catch {
        if (!cancelled) {
          setStatus('error');
          setStatusMessage('Could not decrypt stream URL.');
        }
        return;
      }
      if (cancelled) return;

      if (!isSafeHttpUrl(url)) {
        setStatus('error');
        setStatusMessage('Enter a valid http:// or https:// stream URL.');
        return;
      }

      if (type === 'embed') {
        setResolvedUrl(ensureUnmutedEmbedUrl(url));
        setStatusMessage('Loading embed player...');
        return;
      }

      const video = videoRef.current;
      if (!video) return;

      const sourceHeaders = useHeaderProxy
        ? {
            ...(headerOrigin ? { origin: headerOrigin } : {}),
            ...(headerReferer ? { referer: headerReferer } : {}),
            ...(headerUa ? { userAgent: headerUa } : {}),
            ...(headerCookie ? { cookie: headerCookie } : {}),
          }
        : undefined;
      const playbackUrl = useHeaderProxy ? buildProxiedStreamUrl(url, sourceHeaders) : url;

      if (type === 'dash') {
        if (typeof shaka === 'undefined' || !shaka.Player) {
          setStatus('error');
          setStatusMessage('Shaka Player library is not loaded yet.');
          return;
        }
        if (shaka.polyfill?.installAll) shaka.polyfill.installAll();
        if (!shaka.Player.isBrowserSupported()) {
          setStatus('error');
          setStatusMessage('DASH playback is not supported in this browser.');
          return;
        }
        const player = new shaka.Player();
        shakaRef.current = player;
        try {
          await player.attach(video);
        } catch {
          if (!cancelled && player === shakaRef.current) {
            setStatus('error');
            setStatusMessage('Could not attach DASH player to preview video.');
          }
          return;
        }
        if (cancelled || player !== shakaRef.current) {
          player.destroy().catch(() => {});
          return;
        }
        player.configure({
          drm: buildShakaDrmConfig({
            scheme: drmScheme,
            ...(drmLicenseUrl ? { licenseUrl: drmLicenseUrl } : {}),
            ...(drmKid ? { kid: drmKid } : {}),
            ...(drmKey ? { key: drmKey } : {}),
          }),
          streaming: { bufferingGoal: 10, rebufferingGoal: 2, bufferBehind: 10 },
        });
        let proxyActiveForDash = useHeaderProxy;
        const netEngine = player.getNetworkingEngine();
        if (useHeaderProxy && netEngine) {
          netEngine.registerRequestFilter((_type: any, request: any) => {
            if (!proxyActiveForDash) return;
            request.uris = (request.uris || []).map((uri: string) =>
              uri.startsWith('/api/stream-proxy?') ? uri : buildProxiedStreamUrl(uri, sourceHeaders),
            );
          });
          netEngine.registerResponseFilter((_type: any, response: any) => {
            if (typeof response?.uri === 'string' && response.uri.includes('/api/stream-proxy?')) {
              try {
                const orig = new URL(response.uri, window.location.origin).searchParams.get('url');
                if (orig) response.uri = orig;
              } catch {
                // ignore malformed uri
              }
            }
          });
        }
        player.addEventListener('error', (event: any) => {
          if (cancelled || player !== shakaRef.current) return;
          if (event.detail?.severity === shaka.util.Error.Severity.CRITICAL) {
            setStatus('error');
            setStatusMessage(formatShakaError(event.detail));
          }
        });
        player
          .load(url)
          .then(() => {
            if (cancelled) return;
            video.play().catch(() => {
              setStatus('playing');
              setStatusMessage('Stream ready — press Play in the preview.');
            });
          })
          .catch((err: any) => {
            if (cancelled || err?.code === 7000) return;
            if (proxyActiveForDash && err?.code === 1001 && Number(err?.data?.[1]) === 404) {
              proxyActiveForDash = false;
              player.load(url).catch((retryErr: any) => {
                if (cancelled || retryErr?.code === 7000) return;
                setStatus('error');
                setStatusMessage(formatShakaError(retryErr));
              });
              return;
            }
            setStatus('error');
            setStatusMessage(formatShakaError(err));
          });
        return;
      }

      // HLS playback
      const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream;
      if (typeof Hls !== 'undefined' && Hls.isSupported() && !isIOS) {
        const hls = new Hls({
          maxBufferLength: 10,
          enableWorker: true,
          lowLatencyMode: true,
        });
        hlsRef.current = hls;
        let triedDirectFallback = !useHeaderProxy;
        hls.loadSource(playbackUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (cancelled || hls !== hlsRef.current) return;
          video.play().catch(() => {
            setStatus('playing');
            setStatusMessage('Stream ready — press Play in the preview.');
          });
        });
        hls.on(Hls.Events.ERROR, (_ev: any, data: any) => {
          if (cancelled || hls !== hlsRef.current || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !triedDirectFallback && data.response?.code === 404) {
            triedDirectFallback = true;
            hls.loadSource(url);
            return;
          }
          let proxyError = '';
          const respData = data.networkDetails?.response;
          if (typeof respData === 'string' && respData.trim().startsWith('{')) {
            try {
              const parsed = JSON.parse(respData);
              if (typeof parsed?.error === 'string' && parsed.error.trim()) {
                proxyError = parsed.error.trim();
              }
            } catch {
              // ignore non-JSON body
            }
          }
          setStatus('error');
          setStatusMessage(
            proxyError || `HLS ${data.type || 'stream'} error: ${data.details || 'unavailable'}.`,
          );
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.onloadedmetadata = () => {
          if (cancelled) return;
          video.play().catch(() => {});
        };
        video.onerror = () => {
          if (cancelled) return;
          setStatus('error');
          setStatusMessage('Native HLS playback failed.');
        };
        video.src = playbackUrl;
        video.load();
      } else {
        setStatus('error');
        setStatusMessage('HLS playback is not supported in this browser.');
      }
    };

    startPreview();

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [
    source,
    rawUrl,
    type,
    drmScheme,
    drmLicenseUrl,
    drmKid,
    drmKey,
    headerOrigin,
    headerReferer,
    headerUa,
    headerCookie,
    useHeaderProxy,
  ]);

  const safeEmbedUrl = type === 'embed' && resolvedUrl && isSafeHttpUrl(resolvedUrl) ? resolvedUrl : '';

  return (
    <div className="ac-preview-card">
      <div className="ac-preview-header">
        <div className="ac-preview-title">
          <i className="fas fa-play-circle" aria-hidden="true" />
          <span>{channelName ? `Preview: ${channelName}` : 'Live Stream Preview'}</span>
          {source && (
            <span className={`ac-type-badge ac-type-${type}`}>
              {type.toUpperCase()}
              {type === 'dash' && hasSourceDrm(source) ? ` · ${drmScheme.toUpperCase()}` : ''}
            </span>
          )}
          {source && isEncryptedUrl(rawUrl) && (
            <span className="ac-type-badge ac-type-enc">ENC</span>
          )}
        </div>
        {source && onClose && (
          <button type="button" className="ac-btn ac-btn-ghost ac-btn-xs" onClick={onClose}>
            <i className="fas fa-times" /> Stop
          </button>
        )}
      </div>

      <div className="ac-preview-stage">
        {!source ? (
          <div className="ac-preview-empty">
            <i className="fas fa-satellite-dish" aria-hidden="true" />
            <p>{statusMessage}</p>
          </div>
        ) : type === 'embed' && safeEmbedUrl ? (
          <iframe
            src={safeEmbedUrl}
            title={channelName || 'Stream preview'}
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            onLoad={() => {
              setStatus('playing');
              setStatusMessage('Embed loaded.');
            }}
            onError={() => {
              setStatus('error');
              setStatusMessage('Embed URL failed to load.');
            }}
          />
        ) : (
          <video
            ref={videoRef}
            controls
            playsInline
            muted
            onPlaying={() => {
              setStatus('playing');
              setStatusMessage(
                `Playing ${type.toUpperCase()} stream${useHeaderProxy ? ' (custom headers applied)' : ''}.`,
              );
            }}
            onError={() => {
              if (status !== 'error') {
                setStatus('error');
                setStatusMessage('Video element failed to play this URL.');
              }
            }}
          />
        )}
      </div>

      <div className={`ac-preview-status ac-status-${status}`}>
        <span>{statusMessage}</span>
        {source?.name && <span className="ac-preview-server">{source.name}</span>}
      </div>
    </div>
  );
}
