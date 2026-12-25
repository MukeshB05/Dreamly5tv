import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AddChannelPage } from './components/AddChannelPage';
import { ChannelSidebar } from './components/ChannelSidebar';
import { VideoPlayer, type VideoPlayerHandle } from './components/VideoPlayer';
import { getChannelNumber, matchesCategory } from './data/categories';
import { channels as defaultChannels } from './data/channels';
import {
  clearAllTvFocusClasses,
  isTvBackKey,
  useSmartTvRemote,
} from './hooks/useSmartTvRemote';
import type { Channel, NumberedChannel } from './types';
import {
  loadChannelsFromBestStore,
  resetChannelsToDefault,
  saveChannelsToBestStore,
  type StorageBackend,
} from './utils/channelStore';

function isAddChannelPathname(pathname: string): boolean {
  const clean = pathname.replace(/\/+$/, '').toLowerCase();
  return clean === '/addchannel';
}

function matchesSearchQuery(entry: NumberedChannel, query: string): boolean {
  if (!query) return true;
  const ch = entry.channel;
  const name = (ch.name || '').toLowerCase();
  const cats = Array.isArray(ch.category)
    ? ch.category.join(' ').toLowerCase()
    : (ch.category || '').toLowerCase();
  const desc = (ch.description || '').toLowerCase();
  const numStr = String(entry.channelNumber);
  return (
    name.includes(query) ||
    cats.includes(query) ||
    desc.includes(query) ||
    numStr === query ||
    numStr.includes(query)
  );
}

export default function App() {
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const protectionTimerRef = useRef<number | null>(null);

  const [isAddChannelRoute, setIsAddChannelRoute] = useState(() =>
    typeof window !== 'undefined' ? isAddChannelPathname(window.location.pathname) : false,
  );
  const [channelList, setChannelList] = useState<Channel[]>(() => defaultChannels);
  const [storageBackend, setStorageBackend] = useState<StorageBackend>('local');

  const [currentCategory, setCurrentCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [currentChannel, setCurrentChannel] = useState<Channel | null>(() => defaultChannels[0] ?? null);
  const [isAutoFailoverLoad, setIsAutoFailoverLoad] = useState(false);
  const [channelLoadSeq, setChannelLoadSeq] = useState(0);
  const [showProtection, setShowProtection] = useState(false);

  // Sync browser back/forward navigation
  useEffect(() => {
    const onPopState = () => {
      setIsAddChannelRoute(isAddChannelPathname(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Load saved channels from localhost server (/api/channels) or browser localStorage
  useEffect(() => {
    let cancelled = false;
    loadChannelsFromBestStore().then(({ channels: loaded, backend }) => {
      if (cancelled) return;
      setStorageBackend(backend);
      if (JSON.stringify(defaultChannels) === JSON.stringify(loaded)) {
        return;
      }
      setChannelList(loaded);
      setCurrentChannel((prev) => {
        if (!prev) return loaded[0] ?? null;
        if (loaded.includes(prev)) return prev;
        const sameByName = loaded.find((c) => c.name === prev.name);
        return sameByName ?? loaded[0] ?? null;
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const navigateTo = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setIsAddChannelRoute(isAddChannelPathname(path));
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const handleSaveChannels = useCallback(
    async (next: Channel[]) => {
      const result = await saveChannelsToBestStore(next, storageBackend === 'server');
      if (result.ok) {
        setStorageBackend(result.backend);
        setChannelList(next);
        setCurrentChannel((prev) => {
          if (!prev) return next[0] ?? null;
          return next.includes(prev) ? prev : next[0] ?? null;
        });
      }
      return result;
    },
    [storageBackend],
  );

  const handleResetChannels = useCallback(() => {
    const restored = resetChannelsToDefault();
    setChannelList(restored);
    setCurrentChannel(restored[0] ?? null);
    if (storageBackend === 'server') {
      saveChannelsToBestStore(restored, true).catch(() => {});
    }
  }, [storageBackend]);

  const allNumberedChannels = useMemo<NumberedChannel[]>(
    () =>
      channelList.map((channel, index) => ({
        channel,
        channelNumber: getChannelNumber(channel, index),
        fullIndex: index,
      })),
    [channelList],
  );

  const normalizedSearch = searchQuery.trim().toLowerCase();

  const visibleChannels = useMemo<NumberedChannel[]>(() => {
    return allNumberedChannels.filter((entry) => {
      if (!matchesCategory(entry.channel, currentCategory)) return false;
      return matchesSearchQuery(entry, normalizedSearch);
    });
  }, [allNumberedChannels, currentCategory, normalizedSearch]);

  const filteredChannelObjects = useMemo<Channel[]>(
    () => visibleChannels.map((entry) => entry.channel),
    [visibleChannels],
  );

  const currentChannelIndex = useMemo(() => {
    if (!currentChannel) return -1;
    return filteredChannelObjects.indexOf(currentChannel);
  }, [filteredChannelObjects, currentChannel]);

  const selectChannel = useCallback((channel: Channel, autoFailover = false) => {
    setIsAutoFailoverLoad(autoFailover);
    setCurrentChannel(channel);
    setChannelLoadSeq((seq) => seq + 1);
  }, []);

  const handleSelectChannel = useCallback(
    (channel: Channel) => {
      selectChannel(channel, false);
    },
    [selectChannel],
  );

  const handlePlayFromDashboard = useCallback(
    (channel: Channel) => {
      setCurrentCategory('all');
      setSearchQuery('');
      selectChannel(channel, false);
      navigateTo('/');
    },
    [navigateTo, selectChannel],
  );

  const handlePrevChannel = useCallback(() => {
    if (filteredChannelObjects.length === 0) return;
    const idx = currentChannelIndex >= 0 ? currentChannelIndex : 0;
    const prevIdx = (idx - 1 + filteredChannelObjects.length) % filteredChannelObjects.length;
    selectChannel(filteredChannelObjects[prevIdx], false);
  }, [filteredChannelObjects, currentChannelIndex, selectChannel]);

  const handleNextChannel = useCallback(() => {
    if (filteredChannelObjects.length === 0) return;
    const idx = currentChannelIndex >= 0 ? currentChannelIndex : -1;
    const nextIdx = (idx + 1) % filteredChannelObjects.length;
    selectChannel(filteredChannelObjects[nextIdx], false);
  }, [filteredChannelObjects, currentChannelIndex, selectChannel]);

  const handleAutoNextChannel = useCallback(
    (nextIndex: number) => {
      if (filteredChannelObjects.length === 0) return;
      const safeIdx =
        ((nextIndex % filteredChannelObjects.length) + filteredChannelObjects.length) %
        filteredChannelObjects.length;
      selectChannel(filteredChannelObjects[safeIdx], true);
    },
    [filteredChannelObjects, selectChannel],
  );

  const handleTuneChannel = useCallback(
    (entry: NumberedChannel) => {
      const inCurrent = filteredChannelObjects.includes(entry.channel);
      if (!inCurrent) {
        setCurrentCategory('all');
        setSearchQuery('');
      }
      selectChannel(entry.channel, false);
    },
    [filteredChannelObjects, selectChannel],
  );

  const handleSelectCategory = useCallback((category: string) => {
    setCurrentCategory(category);
  }, []);

  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
    searchInputRef.current?.focus();
  }, []);

  const handleSearchAllCategories = useCallback(() => {
    setCurrentCategory('all');
  }, []);

  const handleRunSearch = useCallback(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) {
      searchInputRef.current?.focus();
      return;
    }
    const matchesInCurrent = allNumberedChannels.some(
      (entry) =>
        matchesCategory(entry.channel, currentCategory) && matchesSearchQuery(entry, query),
    );
    if (currentCategory !== 'all' && !matchesInCurrent) {
      const matchesAny = allNumberedChannels.some((entry) => matchesSearchQuery(entry, query));
      if (matchesAny) {
        setCurrentCategory('all');
      }
    }
  }, [allNumberedChannels, currentCategory, searchQuery]);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const nativeEvent = e.nativeEvent as KeyboardEvent;
      const code = nativeEvent.keyCode || nativeEvent.which || 0;
      if (e.key === 'Enter' || code === 13) {
        e.preventDefault();
        handleRunSearch();
      } else if (isTvBackKey(e.key, code)) {
        e.preventDefault();
        if (searchQuery) setSearchQuery('');
        e.currentTarget.blur();
        clearAllTvFocusClasses();
      }
    },
    [handleRunSearch, searchQuery],
  );

  useSmartTvRemote({
    playerRef,
    searchInputRef,
    searchQuery,
    onClearSearch: () => setSearchQuery(''),
    allNumberedChannels,
    onTuneChannel: handleTuneChannel,
    onPrevChannel: handlePrevChannel,
    onNextChannel: handleNextChannel,
    enabled: !isAddChannelRoute,
  });

  // Protection overlay & anti-inspect listeners (disabled on /addchannel so paste/edit work freely)
  useEffect(() => {
    if (isAddChannelRoute) {
      setShowProtection(false);
      return;
    }
    const showProtectionWarning = () => {
      setShowProtection(true);
      if (protectionTimerRef.current !== null) {
        window.clearTimeout(protectionTimerRef.current);
      }
      protectionTimerRef.current = window.setTimeout(() => {
        setShowProtection(false);
        protectionTimerRef.current = null;
      }, 1500);
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      showProtectionWarning();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'F12' ||
        (e.ctrlKey && e.shiftKey && e.key === 'I') ||
        (e.ctrlKey && e.shiftKey && e.key === 'C') ||
        (e.ctrlKey && e.key === 'U') ||
        (e.ctrlKey && e.shiftKey && e.key === 'J') ||
        (e.ctrlKey && e.shiftKey && e.key === 'K')
      ) {
        e.preventDefault();
        showProtectionWarning();
      }
    };
    const onSelectStart = (e: Event) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      e.preventDefault();
    };
    const onDragStart = (e: DragEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.tagName === 'IMG') {
        e.preventDefault();
      }
    };
    const devToolsInterval = window.setInterval(() => {
      if (window.self !== window.top) return;
      const widthThreshold = window.outerWidth - window.innerWidth > 160;
      const heightThreshold = window.outerHeight - window.innerHeight > 160;
      if (widthThreshold || heightThreshold) showProtectionWarning();
    }, 1000);

    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('selectstart', onSelectStart);
    document.addEventListener('dragstart', onDragStart);

    return () => {
      if (protectionTimerRef.current !== null) {
        window.clearTimeout(protectionTimerRef.current);
      }
      window.clearInterval(devToolsInterval);
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('selectstart', onSelectStart);
      document.removeEventListener('dragstart', onDragStart);
    };
  }, [isAddChannelRoute]);

  if (isAddChannelRoute) {
    return (
      <AddChannelPage
        channels={channelList}
        backend={storageBackend}
        onSaveChannels={handleSaveChannels}
        onResetChannels={handleResetChannels}
        onBackToPlayer={() => navigateTo('/')}
        onPlayChannelInPlayer={handlePlayFromDashboard}
      />
    );
  }

  return (
    <>
      <div
        className="protection-overlay"
        id="protectionOverlay"
        style={{ display: showProtection ? 'block' : 'none' }}
      />
      <div className="main-content">
        <VideoPlayer
          ref={playerRef}
          channel={currentChannel}
          channelIndex={currentChannelIndex}
          filteredChannels={filteredChannelObjects}
          onPrevChannel={handlePrevChannel}
          onNextChannel={handleNextChannel}
          onAutoNextChannel={handleAutoNextChannel}
          isAutoFailoverLoad={isAutoFailoverLoad}
          channelLoadSeq={channelLoadSeq}
        />
        <ChannelSidebar
          searchInputRef={searchInputRef}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onRunSearch={handleRunSearch}
          onClearSearch={handleClearSearch}
          onSearchKeyDown={handleSearchKeyDown}
          currentCategory={currentCategory}
          onSelectCategory={handleSelectCategory}
          onSearchAllCategories={handleSearchAllCategories}
          visibleChannels={visibleChannels}
          currentChannel={currentChannel}
          onSelectChannel={handleSelectChannel}
        />
      </div>
    </>
  );
}
