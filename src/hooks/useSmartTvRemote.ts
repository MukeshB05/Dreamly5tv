import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { VideoPlayerHandle } from '../components/VideoPlayer';
import type { NumberedChannel } from '../types';

const CONTROLS_AUTO_HIDE_MS = 2000;

interface UseSmartTvRemoteOptions {
  playerRef: RefObject<VideoPlayerHandle | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onClearSearch: () => void;
  allNumberedChannels: NumberedChannel[];
  onTuneChannel: (entry: NumberedChannel) => void;
  onPrevChannel: () => void;
  onNextChannel: () => void;
  enabled?: boolean;
}

export function clearAllTvFocusClasses(): void {
  document.querySelectorAll('.tv-focused').forEach((el) => {
    el.classList.remove('tv-focused');
  });
}

function isVisibleFocusable(el: Element | null): el is HTMLElement {
  if (!el || !(el instanceof HTMLElement)) return false;
  if ('disabled' in el && (el as HTMLButtonElement | HTMLInputElement | HTMLSelectElement).disabled) {
    return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getGridColumns(cards: HTMLElement[]): number {
  if (cards.length <= 1) return 1;
  const firstTop = Math.round(cards[0].getBoundingClientRect().top);
  let cols = 0;
  for (let i = 0; i < cards.length; i++) {
    if (Math.abs(Math.round(cards[i].getBoundingClientRect().top) - firstTop) <= 8) cols++;
    else break;
  }
  return Math.max(1, cols);
}

export function isTvBackKey(rawKey: string, code: number): boolean {
  return (
    rawKey === 'Escape' ||
    rawKey === 'Back' ||
    rawKey === 'GoBack' ||
    rawKey === 'BrowserBack' ||
    rawKey === 'XF86Back' ||
    code === 10009 ||
    code === 461
  );
}

export function useSmartTvRemote({
  playerRef,
  searchInputRef,
  searchQuery,
  onClearSearch,
  allNumberedChannels,
  onTuneChannel,
  onPrevChannel,
  onNextChannel,
  enabled = true,
}: UseSmartTvRemoteOptions): void {
  const lastTvFocusedRef = useRef<HTMLElement | null>(null);
  const channelDialBufferRef = useRef('');
  const channelDialTimerRef = useRef<number | null>(null);

  const searchQueryRef = useRef(searchQuery);
  const onClearSearchRef = useRef(onClearSearch);
  const allNumberedChannelsRef = useRef(allNumberedChannels);
  const onTuneChannelRef = useRef(onTuneChannel);
  const onPrevChannelRef = useRef(onPrevChannel);
  const onNextChannelRef = useRef(onNextChannel);

  searchQueryRef.current = searchQuery;
  onClearSearchRef.current = onClearSearch;
  allNumberedChannelsRef.current = allNumberedChannels;
  onTuneChannelRef.current = onTuneChannel;
  onPrevChannelRef.current = onPrevChannel;
  onNextChannelRef.current = onNextChannel;

  useEffect(() => {
    if (!enabled) return;
    const clearTvFocusClass = () => {
      if (lastTvFocusedRef.current) {
        lastTvFocusedRef.current.classList.remove('tv-focused');
        lastTvFocusedRef.current = null;
      }
      clearAllTvFocusClasses();
    };

    const focusTvElement = (el: HTMLElement | null): boolean => {
      if (!el || typeof el.focus !== 'function') return false;
      clearTvFocusClass();
      el.classList.add('tv-focused');
      lastTvFocusedRef.current = el;
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
      if (typeof el.scrollIntoView === 'function') {
        try {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        } catch {
          el.scrollIntoView(false);
        }
      }
      return true;
    };

    const getVisibleChannelCards = (): HTMLElement[] =>
      Array.from(document.querySelectorAll('.channel-item')).filter(isVisibleFocusable);

    const getVisibleCategoryButtons = (): HTMLElement[] =>
      Array.from(document.querySelectorAll('.category-bar button')).filter(isVisibleFocusable);

    const getVisibleNowPlayingButtons = (): HTMLElement[] =>
      Array.from(document.querySelectorAll('.now-playing-bar .np-btn')).filter(isVisibleFocusable);

    const getVisiblePlayerControls = (): HTMLElement[] => {
      const bar = document.getElementById('controlsBar');
      if (!bar) return [];
      return Array.from(bar.querySelectorAll('button, select, input')).filter(isVisibleFocusable);
    };

    const focusActiveOrFirstChannel = (): boolean => {
      const cards = getVisibleChannelCards();
      if (!cards.length) {
        const cats = getVisibleCategoryButtons();
        if (cats.length) return focusTvElement(cats[0]);
        return focusTvElement(searchInputRef.current);
      }
      const active = cards.find((c) => c.classList.contains('active')) || cards[0];
      return focusTvElement(active);
    };

    const tuneToDialedChannel = () => {
      if (channelDialTimerRef.current !== null) {
        window.clearTimeout(channelDialTimerRef.current);
        channelDialTimerRef.current = null;
      }
      const targetNum = parseInt(channelDialBufferRef.current, 10);
      channelDialBufferRef.current = '';
      if (!targetNum || targetNum < 1) return;
      const list = allNumberedChannelsRef.current;
      const entry = list.find((item) => parseInt(item.channelNumber, 10) === targetNum);
      if (!entry) {
        playerRef.current?.showToast('fa-tv', `Ch ${targetNum} not found`);
        return;
      }
      onTuneChannelRef.current(entry);
      playerRef.current?.showToast('fa-tv', `Ch ${targetNum} · ${entry.channel.name || ''}`);
    };

    const dialChannelDigit = (digit: string) => {
      channelDialBufferRef.current = (channelDialBufferRef.current + digit).slice(-4);
      playerRef.current?.showToast('fa-tv', `Ch ${channelDialBufferRef.current}`);
      if (channelDialTimerRef.current !== null) {
        window.clearTimeout(channelDialTimerRef.current);
      }
      channelDialTimerRef.current = window.setTimeout(tuneToDialedChannel, 950);
    };

    const handleTvBack = () => {
      if (channelDialBufferRef.current) {
        channelDialBufferRef.current = '';
        if (channelDialTimerRef.current !== null) {
          window.clearTimeout(channelDialTimerRef.current);
          channelDialTimerRef.current = null;
        }
        return;
      }
      if (playerRef.current?.isInFullscreen()) {
        playerRef.current.exitFullscreen();
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const searchInput = searchInputRef.current;
      if (active === searchInput && searchQueryRef.current) {
        onClearSearchRef.current();
        return;
      }
      if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT')) {
        active.blur();
        clearTvFocusClass();
        return;
      }
      if (active && active.closest('.channels-sidebar')) {
        focusActiveOrFirstChannel();
        return;
      }
      clearTvFocusClass();
    };

    const handleFullscreenArrow = (key: string): boolean => {
      const player = playerRef.current;
      if (!player) return false;
      const controls = getVisiblePlayerControls();
      const controlsBar = document.getElementById('controlsBar');
      const active = document.activeElement as HTMLElement | null;
      const insideControls = Boolean(active && controlsBar && controlsBar.contains(active));

      if (key === 'ArrowUp') {
        onNextChannelRef.current();
        player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        return true;
      }
      if (key === 'ArrowDown') {
        onPrevChannelRef.current();
        player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        return true;
      }
      if (!player.isControlsVisible() || !insideControls) {
        player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        const playBtn = document.getElementById('playPauseBtn');
        if (isVisibleFocusable(playBtn)) focusTvElement(playBtn);
        else if (controls.length) focusTvElement(controls[0]);
        return true;
      }
      const idx = active ? controls.indexOf(active) : -1;
      if (idx >= 0) {
        const nextIdx =
          key === 'ArrowRight'
            ? (idx + 1) % controls.length
            : (idx - 1 + controls.length) % controls.length;
        player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        focusTvElement(controls[nextIdx]);
        return true;
      }
      return false;
    };

    const handleSpatialArrow = (key: string): boolean => {
      const active = document.activeElement as HTMLElement | null;
      const cards = getVisibleChannelCards();
      const cats = getVisibleCategoryButtons();
      const npBtns = getVisibleNowPlayingButtons();
      const controls = getVisiblePlayerControls();
      const searchInput = searchInputRef.current;
      const isSideBySide = window.innerWidth > 900;

      // 1. Focus inside channel grid
      const cardIdx = active ? cards.indexOf(active) : -1;
      if (cardIdx >= 0) {
        const cols = getGridColumns(cards);
        if (key === 'ArrowRight') {
          if (cardIdx + 1 < cards.length) return focusTvElement(cards[cardIdx + 1]);
          return true;
        }
        if (key === 'ArrowLeft') {
          if (cardIdx % cols === 0 && isSideBySide && npBtns.length) {
            return focusTvElement(npBtns[npBtns.length - 1]);
          }
          if (cardIdx - 1 >= 0) return focusTvElement(cards[cardIdx - 1]);
          return true;
        }
        if (key === 'ArrowDown') {
          if (cardIdx + cols < cards.length) return focusTvElement(cards[cardIdx + cols]);
          return true;
        }
        if (key === 'ArrowUp') {
          if (cardIdx - cols >= 0) return focusTvElement(cards[cardIdx - cols]);
          if (cats.length) {
            const activeCat = cats.find((b) => b.classList.contains('active')) || cats[0];
            return focusTvElement(activeCat);
          }
          return focusTvElement(searchInput);
        }
      }

      // 2. Focus inside category bar
      const catIdx = active ? cats.indexOf(active) : -1;
      if (catIdx >= 0) {
        if (key === 'ArrowRight') return focusTvElement(cats[Math.min(cats.length - 1, catIdx + 1)]);
        if (key === 'ArrowLeft') {
          if (catIdx === 0 && isSideBySide && npBtns.length) {
            return focusTvElement(npBtns[npBtns.length - 1]);
          }
          return focusTvElement(cats[Math.max(0, catIdx - 1)]);
        }
        if (key === 'ArrowDown') return focusActiveOrFirstChannel();
        if (key === 'ArrowUp') return focusTvElement(searchInput);
      }

      // 3. Focus inside search area (search button / clear button / input)
      if (active && active.closest('.search-box')) {
        if (key === 'ArrowDown') {
          const activeCat = cats.find((b) => b.classList.contains('active')) || cats[0];
          return activeCat ? focusTvElement(activeCat) : focusActiveOrFirstChannel();
        }
        if (key === 'ArrowUp' && !isSideBySide && npBtns.length) {
          return focusTvElement(npBtns[0]);
        }
        if (active === searchInput) return false;
        if (key === 'ArrowRight') return focusTvElement(searchInput);
        if (key === 'ArrowLeft') {
          if (active.id === 'clearSearchBtn') return focusTvElement(searchInput);
          if (isSideBySide && npBtns.length) return focusTvElement(npBtns[npBtns.length - 1]);
        }
      }

      // 4. Focus inside now-playing bar
      const npIdx = active ? npBtns.indexOf(active) : -1;
      if (npIdx >= 0) {
        if (key === 'ArrowRight') {
          if (npIdx + 1 < npBtns.length) return focusTvElement(npBtns[npIdx + 1]);
          if (isSideBySide) return focusActiveOrFirstChannel();
          return true;
        }
        if (key === 'ArrowLeft') return focusTvElement(npBtns[Math.max(0, npIdx - 1)]);
        if (key === 'ArrowDown') {
          return isSideBySide ? focusTvElement(npBtns[npIdx]) : focusTvElement(searchInput);
        }
        if (key === 'ArrowUp' && controls.length) {
          playerRef.current?.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
          const playBtn = document.getElementById('playPauseBtn');
          return focusTvElement(isVisibleFocusable(playBtn) ? playBtn : controls[0]);
        }
      }

      // 5. Focus inside player controls bar
      const ctrlIdx = active ? controls.indexOf(active) : -1;
      if (ctrlIdx >= 0) {
        if (key === 'ArrowRight') {
          playerRef.current?.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
          return focusTvElement(controls[(ctrlIdx + 1) % controls.length]);
        }
        if (key === 'ArrowLeft') {
          playerRef.current?.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
          return focusTvElement(controls[(ctrlIdx - 1 + controls.length) % controls.length]);
        }
        if (key === 'ArrowDown' && npBtns.length) return focusTvElement(npBtns[0]);
      }

      // 6. Nothing focused yet -> jump straight to the active channel card
      return focusActiveOrFirstChannel();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      const code = e.keyCode || e.which || 0;
      const rawKey = e.key || '';
      const key = rawKey.toLowerCase();
      const player = playerRef.current;

      // Smart TV Back keys (Android TV / Samsung Tizen 10009 / LG webOS 461 / Escape)
      if (isTvBackKey(rawKey, code)) {
        if (tag === 'INPUT' && target === searchInputRef.current) return;
        e.preventDefault();
        handleTvBack();
        return;
      }

      // Never hijack typing inside text fields or modifier shortcuts
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.ctrlKey || e.metaKey || e.altKey) {
        if (tag === 'INPUT' && target === searchInputRef.current && rawKey === 'ArrowDown') {
          e.preventDefault();
          handleSpatialArrow('ArrowDown');
        }
        return;
      }

      // Let native dropdown arrows browse options inside an open <select>
      if (tag === 'SELECT' && (rawKey === 'ArrowUp' || rawKey === 'ArrowDown' || rawKey === 'Enter')) {
        return;
      }

      // Numeric TV remote channel dialing (0-9)
      if (/^[0-9]$/.test(rawKey)) {
        e.preventDefault();
        dialChannelDigit(rawKey);
        return;
      }

      // Confirm dialed channel immediately on Enter/OK
      if ((rawKey === 'Enter' || code === 13) && channelDialBufferRef.current) {
        e.preventDefault();
        tuneToDialedChannel();
        return;
      }

      // Fullscreen Enter/OK reveals controls if hidden
      if ((rawKey === 'Enter' || code === 13) && player?.isInFullscreen()) {
        const active = document.activeElement as HTMLElement | null;
        const controlsBar = document.getElementById('controlsBar');
        const insideControls = Boolean(active && controlsBar && controlsBar.contains(active));
        if (!player.isControlsVisible() || !insideControls) {
          e.preventDefault();
          player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
          const playBtn = document.getElementById('playPauseBtn');
          if (isVisibleFocusable(playBtn)) focusTvElement(playBtn);
          return;
        }
      }

      // Hardware Smart TV channel & media keys
      if (
        rawKey === 'ChannelUp' ||
        rawKey === 'PageUp' ||
        rawKey === 'MediaTrackNext' ||
        rawKey === 'MediaFastForward' ||
        code === 427 ||
        code === 33 ||
        code === 176 ||
        code === 417
      ) {
        e.preventDefault();
        onNextChannelRef.current();
        if (player?.isInFullscreen()) player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        return;
      }
      if (
        rawKey === 'ChannelDown' ||
        rawKey === 'PageDown' ||
        rawKey === 'MediaTrackPrevious' ||
        rawKey === 'MediaRewind' ||
        code === 428 ||
        code === 34 ||
        code === 177 ||
        code === 412
      ) {
        e.preventDefault();
        onPrevChannelRef.current();
        if (player?.isInFullscreen()) player.showControlsTemporarily(CONTROLS_AUTO_HIDE_MS);
        return;
      }
      if (
        rawKey === 'MediaPlayPause' ||
        rawKey === 'MediaPlay' ||
        rawKey === 'MediaPause' ||
        code === 179 ||
        code === 415 ||
        code === 19
      ) {
        e.preventDefault();
        player?.togglePlayPause();
        return;
      }
      if (rawKey === 'MediaStop' || code === 413) {
        e.preventDefault();
        player?.pauseVideo();
        return;
      }
      if (rawKey === 'AudioVolumeMute' || rawKey === 'VolumeMute' || code === 173) {
        e.preventDefault();
        player?.toggleMute();
        return;
      }

      // Smart TV color shortcut buttons (Red/Green/Yellow/Blue)
      if (rawKey === 'ColorF0Red' || code === 403) {
        e.preventDefault();
        player?.reloadStream();
        return;
      }
      if (rawKey === 'ColorF1Green' || code === 404) {
        e.preventDefault();
        player?.cycleZoom();
        return;
      }
      if (rawKey === 'ColorF2Yellow' || code === 405) {
        e.preventDefault();
        player?.toggleMute();
        return;
      }
      if (rawKey === 'ColorF3Blue' || code === 406) {
        e.preventDefault();
        player?.toggleFullscreen();
        return;
      }

      // D-pad spatial navigation
      if (
        rawKey === 'ArrowUp' ||
        rawKey === 'ArrowDown' ||
        rawKey === 'ArrowLeft' ||
        rawKey === 'ArrowRight'
      ) {
        if (player?.isInFullscreen()) {
          if (handleFullscreenArrow(rawKey)) e.preventDefault();
          return;
        }
        if (handleSpatialArrow(rawKey)) e.preventDefault();
        return;
      }

      // Desktop keyboard shortcuts
      if (key === ' ' || key === 'k') {
        if (tag === 'BUTTON' && key === ' ') return;
        e.preventDefault();
        player?.togglePlayPause();
      } else if (key === 'f') {
        e.preventDefault();
        player?.toggleFullscreen();
      } else if (key === 'm') {
        e.preventDefault();
        player?.toggleMute();
      } else if (key === 'z') {
        e.preventDefault();
        player?.cycleZoom();
      } else if (key === 'r') {
        e.preventDefault();
        player?.reloadStream();
      } else if (key === 'p') {
        e.preventDefault();
        player?.togglePiP();
      }
    };

    window.addEventListener('pointerdown', clearTvFocusClass, { passive: true });
    window.addEventListener('touchstart', clearTvFocusClass, { passive: true });
    document.addEventListener('keydown', onKeyDown);

    return () => {
      if (channelDialTimerRef.current !== null) {
        window.clearTimeout(channelDialTimerRef.current);
      }
      window.removeEventListener('pointerdown', clearTvFocusClass);
      window.removeEventListener('touchstart', clearTvFocusClass);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled, playerRef, searchInputRef]);
}
