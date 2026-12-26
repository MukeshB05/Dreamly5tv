import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { formatChannelMeta } from '../data/categories';
import type { Channel, ChannelSource, FitMode, SelectOption } from '../types';
import {
  buildProxiedStreamUrl,
  ensureUnmutedEmbedUrl,
  hasSourceHeaders,
  isYouTubeEmbedUrl,
  normalizeClearKeyHex,
} from '../utils/channelValidation';
import { decryptStreamUrl } from '../utils/urlCrypto';
import { ChannelThumb } from './ChannelThumb';
import { StaticOverlay } from './StaticOverlay';

const FIT_MODES: FitMode[] = ['fill', 'cover', 'contain'];
const FIT_LABELS: Record<FitMode, string> = {
  fill: 'Fill',
  cover: 'Cover',
  contain: 'Contain',
};
const STARTUP_TIMEOUT_MS = 9000;
const AUTO_FAILOVER_DELAY_MS = 350;
const CONTROLS_AUTO_HIDE_MS = 2000;

export interface VideoPlayerHandle {
  togglePlayPause: () => void;
  pauseVideo: () => void;
  toggleMute: () => void;
  cycleZoom: () => void;
  togglePiP: () => void;
  toggleFullscreen: () => void;
  exitFullscreen: () => void;
  reloadStream: () => void;
  isInFullscreen: () => boolean;
  isControlsVisible: () => boolean;
  showControlsTemporarily: (ms?: number) => void;
  showToast: (iconClass: string, message: string) => void;
}

interface VideoPlayerProps {
  channel: Channel | null;
  channelIndex: number;
  filteredChannels: Channel[];
  onPrevChannel: () => void;
  onNextChannel: () => void;
  onAutoNextChannel: (nextIndex: number) => void;
  isAutoFailoverLoad: boolean;
  channelLoadSeq: number;
}

function getFullscreenElement(): Element | null {
  return document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || null;
}

function getViewportMetrics() {
  const innerW = window.innerWidth || document.documentElement.clientWidth || 1;
  const innerH = window.innerHeight || document.documentElement.clientHeight || 1;
  const vv = window.visualViewport;
  if (vv && (!vv.scale || Math.abs(vv.scale - 1) < 0.05)) {
    return {
      w: Math.max(1, Math.round(Math.min(innerW, vv.width || innerW))),
      h: Math.max(1, Math.round(Math.min(innerH, vv.height || innerH))),
    };
  }
  return {
    w: Math.max(1, Math.round(innerW)),
    h: Math.max(1, Math.round(innerH)),
  };
}

export const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  {
    channel,
    channelIndex,
    filteredChannels,
    onPrevChannel,
    onNextChannel,
    onAutoNextChannel,
    isAutoFailoverLoad,
    channelLoadSeq,
  },
  ref,
) {
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const playerStageRef = useRef<HTMLDivElement | null>(null);
  const controlsBarRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const clickToPlayRef = useRef<HTMLDivElement | null>(null);
  const sourceMenuRef = useRef<HTMLSelectElement | null>(null);
  const qualityMenuRef = useRef<HTMLSelectElement | null>(null);
  const audioMenuRef = useRef<HTMLSelectElement | null>(null);

  const hlsRef = useRef<any>(null);
  const shakaRef = useRef<any>(null);
  const loadTokenRef = useRef(0);
  const startupTimerRef = useRef<number | null>(null);
  const autoSwitchTimerRef = useRef<number | null>(null);
  const controlsHideTimerRef = useRef<number | null>(null);
  const landscapeCheckTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastTouchShowTimeRef = useRef(0);
  const isAdjustingControlRef = useRef(false);
  const orientationLockInFlightRef = useRef(false);
  const triedSourcesRef = useRef<Set<number>>(new Set());
  const consecutiveFailedChannelsRef = useRef(0);
  const currentBackupIndexRef = useRef(0);
  const currentSourcesRef = useRef<ChannelSource[]>([]);
  const filteredChannelsRef = useRef<Channel[]>(filteredChannels);
  const channelIndexRef = useRef<number>(channelIndex);
  const onAutoNextChannelRef = useRef(onAutoNextChannel);
  const isIOSRef = useRef(
    typeof navigator !== 'undefined' && /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as any).MSStream,
  );

  filteredChannelsRef.current = filteredChannels;
  channelIndexRef.current = channelIndex;
  onAutoNextChannelRef.current = onAutoNextChannel;

  const [fitIndex, setFitIndex] = useState(0);
  const [sourceIndex, setSourceIndex] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isLive, setIsLive] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [showStatic, setShowStatic] = useState(true);
  const [showPoster, setShowPoster] = useState(true);
  const [showClickToPlay, setShowClickToPlay] = useState(false);
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [embedToken, setEmbedToken] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [toast, setToast] = useState<{ icon: string; message: string; visible: boolean }>({
    icon: 'fa-play',
    message: '',
    visible: false,
  });

  const [qualityOptions, setQualityOptions] = useState<SelectOption[]>([]);
  const [qualityValue, setQualityValue] = useState('auto');
  const [audioOptions, setAudioOptions] = useState<SelectOption[]>([]);
  const [audioValue, setAudioValue] = useState('default');
  const [audioDefaultLabel, setAudioDefaultLabel] = useState('Lang');

  const isEmbedActive = embedUrl !== null;
  const isEmbedActiveRef = useRef(isEmbedActive);
  isEmbedActiveRef.current = isEmbedActive;

  const clearStartupTimer = useCallback(() => {
    if (startupTimerRef.current !== null) {
      window.clearTimeout(startupTimerRef.current);
      startupTimerRef.current = null;
    }
  }, []);

  const clearAutoSwitchTimer = useCallback(() => {
    if (autoSwitchTimerRef.current !== null) {
      window.clearTimeout(autoSwitchTimerRef.current);
      autoSwitchTimerRef.current = null;
    }
  }, []);

  const clearControlsHideTimer = useCallback(() => {
    if (controlsHideTimerRef.current !== null) {
      window.clearTimeout(controlsHideTimerRef.current);
      controlsHideTimerRef.current = null;
    }
  }, []);

  const showToast = useCallback((icon: string, message: string) => {
    setToast({ icon, message, visible: true });
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast((prev) => ({ ...prev, visible: false }));
      toastTimerRef.current = null;
    }, 950);
  }, []);

  const isPseudoFullscreen = useCallback(() => {
    return !!videoContainerRef.current?.classList.contains('landscape-fs');
  }, []);

  const isInFullscreen = useCallback(() => {
    return !!getFullscreenElement() || isPseudoFullscreen();
  }, [isPseudoFullscreen]);

  const showControlsTemporarily = useCallback(
    (ms = CONTROLS_AUTO_HIDE_MS) => {
      setControlsVisible(true);
      clearControlsHideTimer();
      if (isEmbedActiveRef.current) return;
      controlsHideTimerRef.current = window.setTimeout(() => {
        if (isAdjustingControlRef.current) {
          showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
          return;
        }
        setControlsVisible(false);
        controlsHideTimerRef.current = null;
      }, ms);
    },
    [clearControlsHideTimer],
  );

  const toggleControlsVisibility = useCallback(() => {
    if (videoContainerRef.current?.classList.contains('controls-visible')) {
      isAdjustingControlRef.current = false;
      clearControlsHideTimer();
      setControlsVisible(false);
    } else {
      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
    }
  }, [clearControlsHideTimer, showControlsTemporarily]);

  const updateFullscreenMetrics = useCallback(() => {
    const metrics = getViewportMetrics();
    if (videoContainerRef.current) {
      videoContainerRef.current.style.setProperty('--fs-w', `${metrics.w}px`);
      videoContainerRef.current.style.setProperty('--fs-h', `${metrics.h}px`);
    }
    return metrics;
  }, []);

  const clearFullscreenMetrics = useCallback(() => {
    if (!videoContainerRef.current) return;
    videoContainerRef.current.style.removeProperty('--fs-w');
    videoContainerRef.current.style.removeProperty('--fs-h');
  }, []);

  const syncLandscapeRotation = useCallback(() => {
    const target = playerStageRef.current || videoContainerRef.current;
    if (!target) return;
    if (!isInFullscreen()) {
      target.classList.remove('landscape-rotated');
      clearFullscreenMetrics();
      return;
    }
    const { w, h } = updateFullscreenMetrics();
    if (h > w) target.classList.add('landscape-rotated');
    else target.classList.remove('landscape-rotated');
  }, [clearFullscreenMetrics, isInFullscreen, updateFullscreenMetrics]);

  const scheduleLandscapeCheck = useCallback(
    (delayMs = 200) => {
      if (landscapeCheckTimerRef.current !== null) window.clearTimeout(landscapeCheckTimerRef.current);
      landscapeCheckTimerRef.current = window.setTimeout(() => {
        landscapeCheckTimerRef.current = null;
        syncLandscapeRotation();
      }, delayMs);
    },
    [syncLandscapeRotation],
  );

  const lockLandscape = useCallback(() => {
    if (orientationLockInFlightRef.current) return;
    const orientation = screen.orientation as ScreenOrientation | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      orientationLockInFlightRef.current = true;
      orientation
        .lock('landscape')
        .then(() => {
          orientationLockInFlightRef.current = false;
          scheduleLandscapeCheck(180);
        })
        .catch(() => {
          orientation
            .lock?.('landscape-primary')
            .then(() => {
              orientationLockInFlightRef.current = false;
              scheduleLandscapeCheck(180);
            })
            .catch(() => {
              orientationLockInFlightRef.current = false;
              syncLandscapeRotation();
            });
        });
    } else {
      syncLandscapeRotation();
    }
  }, [scheduleLandscapeCheck, syncLandscapeRotation]);

  const unlockOrientation = useCallback(() => {
    orientationLockInFlightRef.current = false;
    if (landscapeCheckTimerRef.current !== null) {
      window.clearTimeout(landscapeCheckTimerRef.current);
      landscapeCheckTimerRef.current = null;
    }
    const orientation = screen.orientation as ScreenOrientation | undefined;
    if (orientation && typeof orientation.unlock === 'function') {
      try {
        orientation.unlock();
      } catch {
        // ignore
      }
    }
    playerStageRef.current?.classList.remove('landscape-rotated');
    videoContainerRef.current?.classList.remove('landscape-rotated');
  }, []);

  const setFullscreenScrollLock = useCallback((locked: boolean) => {
    document.documentElement.classList.toggle('fs-scroll-lock', locked);
    document.body.classList.toggle('fs-scroll-lock', locked);
  }, []);

  const handleFullscreenChange = useCallback(
    (skipLock = false) => {
      const fsActive = isInFullscreen();
      setIsFullscreen(fsActive);
      const video = videoRef.current;
      if (fsActive) {
        if (video) video.controls = false;
        syncLandscapeRotation();
        if (!skipLock) {
          lockLandscape();
          scheduleLandscapeCheck(240);
        }
        showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
      } else {
        isAdjustingControlRef.current = false;
        videoContainerRef.current?.classList.remove('landscape-fs', 'landscape-rotated');
        playerStageRef.current?.classList.remove('landscape-rotated');
        setFullscreenScrollLock(false);
        clearFullscreenMetrics();
        unlockOrientation();
        clearControlsHideTimer();
        setControlsVisible(false);
      }
    },
    [
      clearControlsHideTimer,
      clearFullscreenMetrics,
      isInFullscreen,
      lockLandscape,
      scheduleLandscapeCheck,
      setFullscreenScrollLock,
      showControlsTemporarily,
      syncLandscapeRotation,
      unlockOrientation,
    ],
  );

  const enterPseudoFullscreen = useCallback(() => {
    if (!videoContainerRef.current) return;
    videoContainerRef.current.classList.add('landscape-fs');
    setFullscreenScrollLock(true);
    handleFullscreenChange(false);
  }, [handleFullscreenChange, setFullscreenScrollLock]);

  const exitPseudoFullscreen = useCallback(() => {
    if (!videoContainerRef.current) return;
    videoContainerRef.current.classList.remove('landscape-fs', 'landscape-rotated');
    playerStageRef.current?.classList.remove('landscape-rotated');
    setFullscreenScrollLock(false);
    clearFullscreenMetrics();
    handleFullscreenChange(true);
  }, [clearFullscreenMetrics, handleFullscreenChange, setFullscreenScrollLock]);

  const exitFullscreen = useCallback(() => {
    if (getFullscreenElement()) {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      } else if (document.mozCancelFullScreen) {
        document.mozCancelFullScreen();
      }
    }
    if (isPseudoFullscreen()) exitPseudoFullscreen();
    unlockOrientation();
  }, [exitPseudoFullscreen, isPseudoFullscreen, unlockOrientation]);

  const enterContainerFullscreen = useCallback(() => {
    const container = videoContainerRef.current;
    if (!container) return false;
    if (container.requestFullscreen) {
      container
        .requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions)
        .then(() => scheduleLandscapeCheck(160))
        .catch(() => enterPseudoFullscreen());
      return true;
    }
    if (container.webkitRequestFullscreen) {
      try {
        container.webkitRequestFullscreen();
        scheduleLandscapeCheck(160);
        return true;
      } catch {
        enterPseudoFullscreen();
        return true;
      }
    }
    if (container.mozRequestFullScreen) {
      try {
        container.mozRequestFullScreen();
        scheduleLandscapeCheck(160);
        return true;
      } catch {
        enterPseudoFullscreen();
        return true;
      }
    }
    return false;
  }, [enterPseudoFullscreen, scheduleLandscapeCheck]);

  const toggleFullscreen = useCallback(() => {
    if (!isInFullscreen()) {
      if (videoRef.current) videoRef.current.controls = false;
      if (!enterContainerFullscreen()) enterPseudoFullscreen();
    } else {
      exitFullscreen();
    }
  }, [enterContainerFullscreen, enterPseudoFullscreen, exitFullscreen, isInFullscreen]);

  const cleanupPlayers = useCallback(() => {
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (shakaRef.current) {
      const old = shakaRef.current;
      shakaRef.current = null;
      old.destroy().catch(() => {});
    }
    const video = videoRef.current;
    if (video) {
      video.onerror = null;
      video.onloadedmetadata = null;
      video.onplaying = null;
      video.removeAttribute('src');
      video.load();
    }
    setEmbedUrl(null);
  }, []);

  const showError = useCallback((message: string) => {
    setErrorMsg(message);
    setIsLoading(false);
    setIsLive(false);
    setShowStatic(true);
  }, []);

  const markPlaying = useCallback(
    (token: number) => {
      if (token !== loadTokenRef.current) return;
      clearStartupTimer();
      clearAutoSwitchTimer();
      consecutiveFailedChannelsRef.current = 0;
      setIsLoading(false);
      setErrorMsg(null);
      setIsLive(true);
      setShowStatic(false);
      setShowClickToPlay(false);
    },
    [clearAutoSwitchTimer, clearStartupTimer],
  );

  const updateShakaTracks = useCallback((player: any) => {
    if (!player) return;
    const tracks = player.getVariantTracks();
    const resMap = new Map<string, any>();
    tracks.forEach((t: any) => {
      if (t.height && t.width) {
        const res = `${t.height}p`;
        if (!resMap.has(res)) resMap.set(res, t);
      }
    });
    const sortedRes = Array.from(resMap.keys()).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
    setQualityOptions(sortedRes.map((r) => ({ value: r, label: r })));
    const activeTrack = tracks.find((t: any) => t.active);
    setQualityValue(activeTrack?.height ? `${activeTrack.height}p` : 'auto');

    const langMap = new Map<string, any>();
    tracks.forEach((t: any) => {
      if (t.language && t.language !== 'und' && t.language !== '') {
        if (!langMap.has(t.language)) langMap.set(t.language, t);
      }
    });
    const langs = Array.from(langMap.keys());
    setAudioOptions(langs.map((l) => ({ value: l, label: l.toUpperCase() })));
    const currentLang = player.getAudioLanguages();
    if (currentLang?.[0] && langMap.has(currentLang[0])) {
      setAudioValue(currentLang[0]);
      setAudioDefaultLabel(currentLang[0].toUpperCase());
    } else {
      setAudioValue('default');
      setAudioDefaultLabel('Lang');
    }
  }, []);

  const updateHlsTracks = useCallback(() => {
    const hls = hlsRef.current;
    if (!hls) return;
    if (hls.levels && hls.levels.length > 1) {
      setQualityOptions(
        hls.levels.map((level: any, idx: number) => ({
          value: String(idx),
          label: level.height && level.height > 0 ? `${level.height}p` : `Level ${idx + 1}`,
        })),
      );
      if (hls.currentLevel !== undefined && hls.currentLevel !== -1 && hls.levels[hls.currentLevel]?.height) {
        setQualityValue(String(hls.currentLevel));
      } else {
        setQualityValue('auto');
      }
    } else {
      setQualityOptions([]);
      setQualityValue('auto');
    }

    if (hls.audioTracks && hls.audioTracks.length > 0) {
      setAudioOptions(
        hls.audioTracks.map((track: any, idx: number) => ({
          value: String(idx),
          label: track.lang ? track.lang.toUpperCase() : track.name || `Audio ${idx + 1}`,
        })),
      );
      if (hls.audioTrack !== undefined && hls.audioTrack !== -1 && hls.audioTracks[hls.audioTrack]) {
        const cur = hls.audioTracks[hls.audioTrack];
        setAudioValue(String(hls.audioTrack));
        setAudioDefaultLabel(cur.lang ? cur.lang.toUpperCase() : cur.name || `Audio ${hls.audioTrack + 1}`);
      } else {
        setAudioValue('default');
        setAudioDefaultLabel('Lang');
      }
    } else {
      setAudioOptions([]);
      setAudioValue('default');
      setAudioDefaultLabel('Lang');
    }
  }, []);

  const loadSourceRef = useRef<(idx: number, opts?: { isAutoFailover?: boolean }) => void>(() => {});

  const advanceToNextChannelOnFailure = useCallback(() => {
    clearStartupTimer();
    clearAutoSwitchTimer();
    const token = ++loadTokenRef.current;
    const list = filteredChannelsRef.current;
    if (!list.length) {
      consecutiveFailedChannelsRef.current = 0;
      showError('No Signal');
      return;
    }
    consecutiveFailedChannelsRef.current += 1;
    if (consecutiveFailedChannelsRef.current >= list.length) {
      consecutiveFailedChannelsRef.current = 0;
      showError('No Signal — all channels unavailable');
      return;
    }
    const curIdx = channelIndexRef.current;
    const nextIndex = curIdx < 0 ? 0 : (curIdx + 1) % list.length;
    const nextName = list[nextIndex]?.name || 'Next Channel';
    showToast('fa-step-forward', `No Signal — playing ${nextName}`);
    autoSwitchTimerRef.current = window.setTimeout(() => {
      autoSwitchTimerRef.current = null;
      if (token !== loadTokenRef.current) return;
      onAutoNextChannelRef.current(nextIndex);
    }, AUTO_FAILOVER_DELAY_MS);
  }, [clearAutoSwitchTimer, clearStartupTimer, showError, showToast]);

  const tryNextBackup = useCallback(() => {
    const sources = currentSourcesRef.current;
    const total = sources.length;
    if (total > 0) {
      for (let step = 1; step <= total; step++) {
        const candidate = (currentBackupIndexRef.current + step) % total;
        if (!triedSourcesRef.current.has(candidate)) {
          const srvName = sources[candidate]?.name || `Server ${candidate + 1}`;
          showToast('fa-random', `Switching to ${srvName}...`);
          loadSourceRef.current(candidate, { isAutoFailover: true });
          return;
        }
      }
    }
    advanceToNextChannelOnFailure();
  }, [advanceToNextChannelOnFailure, showToast]);

  const failSource = useCallback(
    (token: number, reason: string) => {
      if (token !== loadTokenRef.current) return;
      clearStartupTimer();
      console.warn(`Source ${currentBackupIndexRef.current + 1} failed (${reason})`);
      tryNextBackup();
    },
    [clearStartupTimer, tryNextBackup],
  );

  const safePlay = useCallback(
    (token: number) => {
      const video = videoRef.current;
      if (!video) return;
      const p = video.play();
      if (!p || !p.catch) return;
      p.catch((e: any) => {
        if (token !== loadTokenRef.current) return;
        if (e && e.name === 'NotAllowedError') {
          clearStartupTimer();
          setIsLoading(false);
          setShowStatic(false);
          setShowClickToPlay(true);
        } else if (e && e.name !== 'AbortError') {
          console.error(e);
          failSource(token, `playback error: ${e.message || e.name}`);
        }
      });
    },
    [clearStartupTimer, failSource],
  );

  const loadSource = useCallback(
    (idx: number, opts?: { isAutoFailover?: boolean }) => {
      cleanupPlayers();
      clearStartupTimer();
      clearAutoSwitchTimer();
      const token = ++loadTokenRef.current;
      setShowClickToPlay(false);
      if (!opts?.isAutoFailover) {
        triedSourcesRef.current.clear();
        consecutiveFailedChannelsRef.current = 0;
      }
      currentBackupIndexRef.current = idx;
      triedSourcesRef.current.add(idx);
      setSourceIndex(idx);
      setQualityOptions([]);
      setQualityValue('auto');
      setAudioOptions([]);
      setAudioValue('default');
      setAudioDefaultLabel('Lang');

      const source = currentSourcesRef.current[idx];
      if (!source || typeof source.url !== 'string' || !source.url.trim()) {
        failSource(token, 'missing source URL');
        return;
      }

      setIsLive(false);
      setIsLoading(true);
      setErrorMsg(null);
      setShowStatic(true);

      startupTimerRef.current = window.setTimeout(() => failSource(token, 'startup timeout'), STARTUP_TIMEOUT_MS);

      const video = videoRef.current;
      if (video) {
        video.onplaying = () => markPlaying(token);
      }

      const startPlaybackWithUrl = (streamUrl: string) => {
        if (token !== loadTokenRef.current) return;
        if (!streamUrl) {
          failSource(token, 'empty stream URL');
          return;
        }

        if (source.type === 'embed') {
          setEmbedToken(token);
          setEmbedUrl(ensureUnmutedEmbedUrl(streamUrl));
          return;
        }

        if (!video) return;

        const useHeaderProxy = hasSourceHeaders(source.headers);
        const playbackUrl = useHeaderProxy ? buildProxiedStreamUrl(streamUrl, source.headers) : streamUrl;

        if (source.type === 'dash') {
          if (typeof shaka === 'undefined' || !shaka.Player) {
            failSource(token, 'Shaka not loaded');
            return;
          }
          if (shaka.polyfill?.installAll) shaka.polyfill.installAll();
          if (!shaka.Player.isBrowserSupported()) {
            failSource(token, 'Shaka unsupported');
            return;
          }
          const normKid = normalizeClearKeyHex(source.drm?.kid);
          const normKey = normalizeClearKeyHex(source.drm?.key);
          const player = new shaka.Player(video);
          shakaRef.current = player;
          player.configure({
            drm: { clearKeys: normKid && normKey ? { [normKid]: normKey } : {} },
            streaming: { bufferingGoal: 15, rebufferingGoal: 2, bufferBehind: 15 },
          });
          let proxyActiveForDash = useHeaderProxy;
          if (useHeaderProxy) {
            const netEngine = player.getNetworkingEngine();
            netEngine?.registerRequestFilter((_type: any, request: any) => {
              if (!proxyActiveForDash) return;
              request.uris = (request.uris || []).map((uri: string) =>
                uri.startsWith('/api/stream-proxy?') ? uri : buildProxiedStreamUrl(uri, source.headers),
              );
            });
            netEngine?.registerResponseFilter((_type: any, response: any) => {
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
            if (player !== shakaRef.current) return;
            if (event.detail?.severity === shaka.util.Error.Severity.CRITICAL) {
              failSource(loadTokenRef.current, 'Shaka critical error');
            }
          });
          player.addEventListener('variantchanged', () => {
            if (player === shakaRef.current) updateShakaTracks(player);
          });
          player.addEventListener('adaptation', () => {
            if (player === shakaRef.current) updateShakaTracks(player);
          });
          player
            .load(streamUrl)
            .then(() => {
              if (token !== loadTokenRef.current) return;
              safePlay(token);
              window.setTimeout(() => {
                if (token === loadTokenRef.current && shakaRef.current) updateShakaTracks(shakaRef.current);
              }, 1000);
            })
            .catch((error: any) => {
              if (token !== loadTokenRef.current || error?.code === 7000) return;
              if (proxyActiveForDash && error?.code === 1001 && Number(error?.data?.[1]) === 404) {
                proxyActiveForDash = false;
                player
                  .load(streamUrl)
                  .then(() => {
                    if (token !== loadTokenRef.current) return;
                    safePlay(token);
                    window.setTimeout(() => {
                      if (token === loadTokenRef.current && shakaRef.current) updateShakaTracks(shakaRef.current);
                    }, 1000);
                  })
                  .catch((retryErr: any) => {
                    if (token !== loadTokenRef.current || retryErr?.code === 7000) return;
                    failSource(token, 'DASH load failed');
                  });
                return;
              }
              failSource(token, 'DASH load failed');
            });
          return;
        }

        if (typeof Hls !== 'undefined' && Hls.isSupported() && !isIOSRef.current) {
          const h = new Hls({
            maxBufferLength: 15,
            maxMaxBufferLength: 30,
            backBufferLength: 15,
            enableWorker: true,
            lowLatencyMode: true,
            startFragPrefetch: true,
          });
          hlsRef.current = h;
          let netRetries = 0;
          let mediaRetries = 0;
          let triedDirectFallback = !useHeaderProxy;
          h.loadSource(playbackUrl);
          h.attachMedia(video);
          h.on(Hls.Events.MANIFEST_PARSED, () => {
            if (h !== hlsRef.current || token !== loadTokenRef.current) return;
            updateHlsTracks();
            safePlay(token);
          });
          h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            if (h !== hlsRef.current || token !== loadTokenRef.current) return;
            updateHlsTracks();
          });
          h.on(Hls.Events.LEVEL_SWITCHED, (_ev: any, data: any) => {
            if (h !== hlsRef.current || token !== loadTokenRef.current) return;
            if (h.levels && data.level !== undefined && h.levels[data.level]?.height) {
              setQualityValue(String(data.level));
            }
          });
          h.on(Hls.Events.ERROR, (_ev: any, data: any) => {
            if (h !== hlsRef.current || token !== loadTokenRef.current || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              const status = data.response?.code;
              if (!triedDirectFallback && status === 404) {
                triedDirectFallback = true;
                h.loadSource(streamUrl);
                return;
              }
              if (netRetries++ < 1) h.startLoad();
              else failSource(token, `network error: ${data.details}`);
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              if (mediaRetries++ < 2) h.recoverMediaError();
              else failSource(token, `media error: ${data.details}`);
            } else {
              failSource(token, `fatal error: ${data.details}`);
            }
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.onloadedmetadata = () => {
            if (token !== loadTokenRef.current) return;
            safePlay(token);
          };
          video.onerror = () => failSource(token, 'native playback error');
          video.src = playbackUrl;
          video.load();
        } else {
          failSource(token, 'HLS not supported');
        }
      };

      decryptStreamUrl(source.url)
        .then(startPlaybackWithUrl)
        .catch(() => {
          if (token === loadTokenRef.current) {
            failSource(token, 'stream URL decrypt failed');
          }
        });
    },
    [
      cleanupPlayers,
      clearAutoSwitchTimer,
      clearStartupTimer,
      failSource,
      markPlaying,
      safePlay,
      updateHlsTracks,
      updateShakaTracks,
    ],
  );

  loadSourceRef.current = loadSource;

  // Load whenever the active channel changes
  useEffect(() => {
    clearAutoSwitchTimer();
    clearStartupTimer();
    if (!isAutoFailoverLoad) {
      consecutiveFailedChannelsRef.current = 0;
    }
    triedSourcesRef.current.clear();

    if (!channel || !Array.isArray(channel.sources) || channel.sources.length === 0) {
      currentSourcesRef.current = [];
      currentBackupIndexRef.current = 0;
      if (channel) advanceToNextChannelOnFailure();
      return;
    }
    currentSourcesRef.current = channel.sources;
    currentBackupIndexRef.current = 0;
    loadSource(0, { isAutoFailover: isAutoFailoverLoad });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel, channelLoadSeq]);

  // Global fullscreen / orientation listeners
  useEffect(() => {
    const onFsChange = () => handleFullscreenChange(false);
    const onResize = () => {
      if (isInFullscreen()) syncLandscapeRotation();
    };
    const onOrient = () => {
      if (isInFullscreen()) scheduleLandscapeCheck(150);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isPseudoFullscreen()) exitPseudoFullscreen();
    };
    const onClearAdjust = () => {
      if (!isAdjustingControlRef.current) return;
      const active = document.activeElement;
      if (active && active.tagName === 'SELECT' && controlsBarRef.current?.contains(active)) return;
      isAdjustingControlRef.current = false;
      if (isInFullscreen()) showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
    };

    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('mozfullscreenchange', onFsChange);
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onOrient);
    window.visualViewport?.addEventListener('resize', onResize);
    screen.orientation?.addEventListener?.('change', onOrient);
    document.addEventListener('keydown', onEsc);
    window.addEventListener('pointerup', onClearAdjust, { passive: true });
    window.addEventListener('touchend', onClearAdjust, { passive: true });

    const videoEl = videoRef.current;
    videoEl?.addEventListener('webkitendfullscreen', onFsChange);

    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('mozfullscreenchange', onFsChange);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onOrient);
      window.visualViewport?.removeEventListener('resize', onResize);
      screen.orientation?.removeEventListener?.('change', onOrient);
      document.removeEventListener('keydown', onEsc);
      window.removeEventListener('pointerup', onClearAdjust);
      window.removeEventListener('touchend', onClearAdjust);
      videoEl?.removeEventListener('webkitendfullscreen', onFsChange);
      clearStartupTimer();
      clearAutoSwitchTimer();
      clearControlsHideTimer();
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      cleanupPlayers();
    };
  }, [
    cleanupPlayers,
    clearAutoSwitchTimer,
    clearControlsHideTimer,
    clearStartupTimer,
    exitPseudoFullscreen,
    handleFullscreenChange,
    isInFullscreen,
    isPseudoFullscreen,
    scheduleLandscapeCheck,
    showControlsTemporarily,
    syncLandscapeRotation,
  ]);

  // Video container touch / mouse listeners (2s auto-hide with synthetic event guards)
  useEffect(() => {
    const container = videoContainerRef.current;
    if (!container) return;

    const handleTouchOnPlayer = (e: Event) => {
      const target = e.target as Node | null;
      if (clickToPlayRef.current && target && clickToPlayRef.current.contains(target)) return;
      lastTouchShowTimeRef.current = Date.now();
      if (controlsBarRef.current && target && controlsBarRef.current.contains(target)) {
        showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        return;
      }
      isAdjustingControlRef.current = false;
      const active = document.activeElement as HTMLElement | null;
      if (active && controlsBarRef.current?.contains(active) && typeof active.blur === 'function') {
        active.blur();
      }
      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
    };

    const onTouchEnd = (e: TouchEvent) => {
      const target = e.target as Node | null;
      if (clickToPlayRef.current && target && clickToPlayRef.current.contains(target)) return;
      lastTouchShowTimeRef.current = Date.now();
      if (!isAdjustingControlRef.current) showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
      if (Date.now() - lastTouchShowTimeRef.current < 80) return;
      handleTouchOnPlayer(e);
    };

    const onMouseMove = (e: MouseEvent) => {
      if (Date.now() - lastTouchShowTimeRef.current < 1000) return;
      if ((e as UIEvent).sourceCapabilities?.firesTouchEvents) return;
      if (isInFullscreen()) showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (controlsBarRef.current && target && controlsBarRef.current.contains(target)) return;
      if (clickToPlayRef.current && target && clickToPlayRef.current.contains(target)) return;
      if (Date.now() - lastTouchShowTimeRef.current < 1000) return;
      toggleControlsVisibility();
    };

    const onDblClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (controlsBarRef.current && target && controlsBarRef.current.contains(target)) return;
      if (clickToPlayRef.current && target && clickToPlayRef.current.contains(target)) return;
      toggleFullscreen();
    };

    container.addEventListener('touchstart', handleTouchOnPlayer, { passive: true });
    container.addEventListener('touchend', onTouchEnd, { passive: true });
    container.addEventListener('pointerdown', onPointerDown, { passive: true });
    container.addEventListener('mousemove', onMouseMove);
    container.addEventListener('click', onClick);
    container.addEventListener('dblclick', onDblClick);

    return () => {
      container.removeEventListener('touchstart', handleTouchOnPlayer);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('pointerdown', onPointerDown);
      container.removeEventListener('mousemove', onMouseMove);
      container.removeEventListener('click', onClick);
      container.removeEventListener('dblclick', onDblClick);
    };
  }, [isInFullscreen, showControlsTemporarily, toggleControlsVisibility, toggleFullscreen]);

  const togglePlayPause = useCallback(() => {
    const video = videoRef.current;
    if (!video || isEmbedActiveRef.current) return;
    if (video.paused) {
      video.play().catch(() => {});
      showToast('fa-play', 'Playing');
    } else {
      video.pause();
      showToast('fa-pause', 'Paused');
    }
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  }, [showControlsTemporarily, showToast]);

  const pauseVideo = useCallback(() => {
    const video = videoRef.current;
    if (video && !video.paused) video.pause();
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
    if (video.muted) {
      showToast('fa-volume-mute', 'Muted');
    } else {
      if (video.volume === 0) video.volume = 1;
      setVolume(video.volume);
      showToast('fa-volume-up', `Volume ${Math.round(video.volume * 100)}%`);
    }
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  }, [showControlsTemporarily, showToast]);

  const cycleZoom = useCallback(() => {
    setFitIndex((prev) => {
      const next = (prev + 1) % FIT_MODES.length;
      showToast('fa-expand-alt', `Fit: ${FIT_LABELS[FIT_MODES[next]]}`);
      return next;
    });
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  }, [showControlsTemporarily, showToast]);

  const togglePiP = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture().catch(() => {});
    } else if (document.pictureInPictureEnabled && video.readyState >= 1) {
      video.requestPictureInPicture().catch(() => {});
    }
  }, []);

  const reloadStream = useCallback(() => {
    clearAutoSwitchTimer();
    consecutiveFailedChannelsRef.current = 0;
    triedSourcesRef.current.clear();
    if (currentSourcesRef.current.length > 0) {
      showToast('fa-redo-alt', 'Reloading stream...');
      const idx =
        currentBackupIndexRef.current >= 0 && currentBackupIndexRef.current < currentSourcesRef.current.length
          ? currentBackupIndexRef.current
          : 0;
      loadSource(idx);
    } else if (filteredChannelsRef.current.length > 0) {
      onAutoNextChannelRef.current(0);
    }
  }, [clearAutoSwitchTimer, loadSource, showToast]);

  useImperativeHandle(
    ref,
    () => ({
      togglePlayPause,
      pauseVideo,
      toggleMute,
      cycleZoom,
      togglePiP,
      toggleFullscreen,
      exitFullscreen,
      reloadStream,
      isInFullscreen,
      isControlsVisible: () => !!videoContainerRef.current?.classList.contains('controls-visible'),
      showControlsTemporarily,
      showToast,
    }),
    [
      cycleZoom,
      exitFullscreen,
      isInFullscreen,
      pauseVideo,
      reloadStream,
      showControlsTemporarily,
      showToast,
      toggleFullscreen,
      toggleMute,
      togglePiP,
      togglePlayPause,
    ],
  );

  const handleQualityChange = (val: string) => {
    setQualityValue(val);
    isAdjustingControlRef.current = false;
    qualityMenuRef.current?.blur();
    if (shakaRef.current) {
      if (val === 'auto') {
        shakaRef.current.configure({ abr: { enabled: true } });
      } else {
        shakaRef.current.configure({ abr: { enabled: false } });
        const targetHeight = parseInt(val, 10);
        const track = shakaRef.current.getVariantTracks().find((t: any) => t.height === targetHeight);
        if (track) shakaRef.current.selectVariantTrack(track, true);
      }
    } else if (hlsRef.current) {
      hlsRef.current.currentLevel = val === 'auto' ? -1 : parseInt(val, 10);
    }
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  };

  const handleAudioChange = (val: string) => {
    setAudioValue(val);
    isAdjustingControlRef.current = false;
    audioMenuRef.current?.blur();
    if (shakaRef.current && val !== 'default') {
      shakaRef.current.selectAudioLanguage(val);
      setAudioDefaultLabel(val.toUpperCase());
    } else if (hlsRef.current && val !== 'default') {
      const idx = parseInt(val, 10);
      hlsRef.current.audioTrack = idx;
      const track = hlsRef.current.audioTracks?.[idx];
      if (track) setAudioDefaultLabel(track.lang ? track.lang.toUpperCase() : track.name || `Audio ${idx + 1}`);
    }
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  };

  const handleVolumeChange = (val: number) => {
    setVolume(val);
    const video = videoRef.current;
    if (video) {
      video.volume = val;
      if (val > 0 && video.muted) video.muted = false;
    }
    setIsMuted(val === 0);
    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
  };

  const handleClickToPlay = () => {
    setShowClickToPlay(false);
    videoRef.current?.play().catch((e: any) => {
      if (e?.name === 'NotAllowedError') setShowClickToPlay(true);
    });
  };

  const fitMode = FIT_MODES[fitIndex];
  const fitLabel = FIT_LABELS[fitMode];
  const metaText = formatChannelMeta(channel, sourceIndex);
  const sources = channel?.sources || [];

  return (
    <section className="player-section">
      <div
        ref={videoContainerRef}
        className={`video-container zoom-${fitMode}${controlsVisible ? ' controls-visible' : ''}${isEmbedActive ? ' embed-mode' : ''}`}
      >
        <div className="player-stage" id="playerStage" ref={playerStageRef}>
          <img
            id="posterImage"
            src="/image/Dreamly5cover.webp"
            alt="Dreamly5 LIVE TV Poster"
            decoding="async"
            fetchPriority="high"
            className={showStatic ? 'static-hidden' : ''}
            style={showPoster ? undefined : { display: 'none' }}
          />

          <StaticOverlay visible={showStatic} />

          {isLoading && (
            <div id="loadingOverlay" style={{ display: 'flex' }}>
              <div className="loading-spinner" />
              <div>Loading...</div>
            </div>
          )}

          {showClickToPlay && (
            <div
              id="clickToPlay"
              ref={clickToPlayRef}
              role="button"
              tabIndex={0}
              aria-label="Click to play"
              style={{ display: 'flex' }}
              onClick={handleClickToPlay}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleClickToPlay();
                }
              }}
            >
              <div className="ctp-btn">
                <i className="fas fa-play" />
              </div>
              <div className="ctp-text">Click to play</div>
              <div className="ctp-sub">Your browser blocked autoplay</div>
            </div>
          )}

          <video
            id="liveVideo"
            ref={videoRef}
            playsInline
            style={isEmbedActive ? { display: 'none' } : undefined}
            onPlay={() => {
              setIsPaused(false);
              setShowPoster(false);
              if (isInFullscreen()) showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
            }}
            onPause={(e) => {
              setIsPaused(true);
              setIsLive(false);
              showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
              const v = e.currentTarget;
              if (v.readyState < 2 || v.ended) setShowStatic(true);
            }}
            onWaiting={(e) => {
              if (!isEmbedActiveRef.current && !showClickToPlay) setIsLoading(true);
              if (e.currentTarget.readyState < 2) setShowStatic(true);
            }}
            onPlaying={() => {
              setIsLoading(false);
              setErrorMsg(null);
              setIsLive(true);
              setShowStatic(false);
              setShowClickToPlay(false);
              if (isInFullscreen()) showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
            }}
            onError={() => setShowStatic(true)}
            onEmptied={() => setShowStatic(true)}
          />

          {embedUrl && (
            <iframe
              id="embedFrame"
              src={embedUrl}
              title="Live stream"
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={(e) => {
                markPlaying(embedToken);
                if (isYouTubeEmbedUrl(embedUrl)) {
                  const win = e.currentTarget.contentWindow;
                  if (win) {
                    const targetOrigin = new URL(embedUrl).origin;
                    const sendCmd = (func: string, args: unknown = '') => {
                      try {
                        win.postMessage(JSON.stringify({ event: 'command', func, args }), targetOrigin);
                      } catch {
                        // ignore cross-origin postMessage restrictions
                      }
                    };
                    sendCmd('unMute');
                    sendCmd('setVolume', [100]);
                    sendCmd('playVideo');
                  }
                }
              }}
              onError={() => failSource(embedToken, 'embed load error')}
            />
          )}

          <div className="player-topbar" id="playerTopbar">
            <div className="player-channel-meta">
              <div className="player-channel-thumb" id="playerChannelThumb">
                <ChannelThumb channel={channel} fallbackClassName="player-channel-thumb-fallback" />
              </div>
              <div className="player-channel-text">
                <div className="player-channel-title" id="playerTitle">
                  {channel?.name || 'Dreamly5 LIVE TV'}
                </div>
                <div className="player-channel-sub" id="playerMeta">
                  {metaText}
                </div>
              </div>
            </div>
            <div className={`live-indicator${isLive ? ' is-live' : ''}`} id="liveBadge" aria-label="Live broadcast">
              <span className="live-dot" aria-hidden="true" />
              <span>LIVE</span>
            </div>
          </div>

          <div className={`player-toast${toast.visible ? ' visible' : ''}`} id="playerToast" aria-live="polite">
            <i className={`fas ${toast.icon}`} aria-hidden="true" />
            <span>{toast.message}</span>
          </div>

          <div
            className="controls"
            id="controlsBar"
            ref={controlsBarRef}
            onClick={(e) => {
              e.stopPropagation();
              showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
            }}
            onFocus={() => showControlsTemporarily(CONTROLS_AUTO_HIDE_MS)}
          >
            <div className="controls-live-bar" aria-hidden="true">
              <div className="controls-live-bar-fill" />
            </div>
            <div className="controls-row">
              <div className="controls-left">
                <button
                  className="nav-btn"
                  type="button"
                  onClick={onPrevChannel}
                  title="Previous Channel"
                  aria-label="Previous Channel"
                >
                  <i className="fas fa-step-backward" />
                </button>
                <button
                  className="control-btn"
                  type="button"
                  onClick={togglePlayPause}
                  id="playPauseBtn"
                  title="Play/Pause (Space)"
                  aria-label="Play or Pause"
                >
                  <i className={`fas ${isPaused ? 'fa-play' : 'fa-pause'}`} />
                </button>
                <button
                  className="nav-btn"
                  type="button"
                  onClick={onNextChannel}
                  title="Next Channel"
                  aria-label="Next Channel"
                >
                  <i className="fas fa-step-forward" />
                </button>

                <div className="volume-container">
                  <button
                    className="mute-btn"
                    type="button"
                    onClick={toggleMute}
                    id="muteBtn"
                    title="Mute (M)"
                    aria-label="Mute or Unmute"
                  >
                    <i className={`fas ${isMuted || volume === 0 ? 'fa-volume-mute' : 'fa-volume-up'}`} />
                  </button>
                  <input
                    type="range"
                    className="volume-slider"
                    id="volumeSlider"
                    min={0}
                    max={1}
                    step={0.05}
                    value={isMuted ? 0 : volume}
                    aria-label="Volume"
                    onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
                    onPointerDown={() => {
                      isAdjustingControlRef.current = true;
                      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                    }}
                    onTouchStart={() => {
                      isAdjustingControlRef.current = true;
                      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                    }}
                    onPointerUp={() => {
                      isAdjustingControlRef.current = false;
                      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                    }}
                    onTouchEnd={() => {
                      isAdjustingControlRef.current = false;
                      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                    }}
                    onBlur={() => {
                      isAdjustingControlRef.current = false;
                      showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                    }}
                  />
                </div>
              </div>

              <div className="controls-right">
                <select
                  ref={sourceMenuRef}
                  className="source-select"
                  id="sourceMenu"
                  aria-label="Stream source"
                  value={String(sourceIndex)}
                  onPointerDown={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onTouchStart={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onFocus={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onBlur={() => {
                    isAdjustingControlRef.current = false;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onChange={(e) => {
                    isAdjustingControlRef.current = false;
                    e.currentTarget.blur();
                    const idx = parseInt(e.target.value, 10);
                    if (!Number.isNaN(idx)) loadSource(idx);
                  }}
                >
                  {sources.length === 0 ? (
                    <option value="0">Source</option>
                  ) : (
                    sources.map((src, i) => (
                      <option key={i} value={String(i)}>
                        {src.name || `Server ${i + 1}`}
                      </option>
                    ))
                  )}
                </select>

                <select
                  ref={qualityMenuRef}
                  className="quality-select"
                  id="qualityMenu"
                  aria-label="Video quality"
                  disabled={qualityOptions.length === 0}
                  value={qualityValue}
                  onPointerDown={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onTouchStart={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onFocus={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onBlur={() => {
                    isAdjustingControlRef.current = false;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onChange={(e) => handleQualityChange(e.target.value)}
                >
                  <option value="auto">Quality</option>
                  {qualityOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <select
                  ref={audioMenuRef}
                  className="audio-select"
                  id="audioMenu"
                  aria-label="Audio language"
                  disabled={audioOptions.length === 0}
                  value={audioValue}
                  onPointerDown={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onTouchStart={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onFocus={() => {
                    isAdjustingControlRef.current = true;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onBlur={() => {
                    isAdjustingControlRef.current = false;
                    showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
                  }}
                  onChange={(e) => handleAudioChange(e.target.value)}
                >
                  <option value="default">{audioDefaultLabel}</option>
                  {audioOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>

                <button
                  className="control-btn"
                  type="button"
                  onClick={reloadStream}
                  id="reloadBtn"
                  title="Reload Stream (R)"
                  aria-label="Reload Stream"
                >
                  <i className="fas fa-redo-alt" />
                </button>
                <button
                  className="control-btn zoom-btn"
                  type="button"
                  onClick={cycleZoom}
                  id="zoomBtn"
                  title={`Video Fit (${fitLabel}) — press Z`}
                  aria-label="Video Fit"
                >
                  <i className="fas fa-expand-alt" />
                  <span id="zoomLabel">{fitLabel}</span>
                </button>
                <button
                  className="control-btn"
                  type="button"
                  onClick={togglePiP}
                  id="pipBtn"
                  title="Picture-in-Picture (P)"
                  aria-label="Picture-in-Picture"
                >
                  <i className="fas fa-clone" />
                </button>
                <button
                  className="control-btn"
                  type="button"
                  onClick={toggleFullscreen}
                  id="fullscreenBtn"
                  title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen (F)'}
                  aria-label="Fullscreen"
                >
                  <i className={`fas ${isFullscreen ? 'fa-compress' : 'fa-expand'}`} />
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="now-playing-bar" id="nowPlayingBar">
        <div className="np-info">
          <div className="np-logo" id="nowPlayingLogo">
            <ChannelThumb channel={channel} fallbackClassName="np-logo-fallback" />
          </div>
          <div className="np-text">
            <div className="np-name" id="nowPlayingName">
              {channel?.name || 'Dreamly5 LIVE TV'}
            </div>
            <div className="np-meta" id="nowPlayingMeta">
              {metaText}
            </div>
          </div>
        </div>
        <div className="np-actions">
          <button className="np-btn" type="button" onClick={onPrevChannel} title="Previous Channel" aria-label="Previous Channel">
            <i className="fas fa-chevron-left" />
            <span>Prev</span>
          </button>
          <button className="np-btn" type="button" onClick={reloadStream} title="Reload Stream" aria-label="Reload Stream">
            <i className="fas fa-redo-alt" />
            <span>Reload</span>
          </button>
          <button className="np-btn" type="button" onClick={onNextChannel} title="Next Channel" aria-label="Next Channel">
            <i className="fas fa-chevron-right" />
            <span>Next</span>
          </button>
          <button
            className="np-btn np-btn-primary"
            type="button"
            onClick={toggleFullscreen}
            title="Fullscreen 16:9 Landscape"
            aria-label="Fullscreen"
          >
            <i className={`fas ${isFullscreen ? 'fa-compress' : 'fa-expand'}`} />
            <span>Fullscreen</span>
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="error-message" id="errorMessage" style={{ display: 'flex' }}>
          <span className="error-message-text">
            <i className="fas fa-exclamation-triangle" /> <span id="errorText">{errorMsg}</span>
          </span>
          <button className="error-retry-btn" type="button" onClick={reloadStream}>
            <i className="fas fa-redo-alt" /> Retry
          </button>
        </div>
      )}
    </section>
  );
});
