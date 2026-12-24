import type { RefObject } from 'react';
import { CATEGORIES } from '../data/categories';
import type { Channel, NumberedChannel } from '../types';
import { ChannelThumb } from './ChannelThumb';

interface ChannelSidebarProps {
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  onRunSearch: () => void;
  onClearSearch: () => void;
  onSearchKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void;
  currentCategory: string;
  onSelectCategory: (category: string) => void;
  onSearchAllCategories: () => void;
  visibleChannels: NumberedChannel[];
  currentChannel: Channel | null;
  onSelectChannel: (channel: Channel) => void;
}

export function ChannelSidebar({
  searchInputRef,
  searchQuery,
  onSearchChange,
  onRunSearch,
  onClearSearch,
  onSearchKeyDown,
  currentCategory,
  onSelectCategory,
  onSearchAllCategories,
  visibleChannels,
  currentChannel,
  onSelectChannel,
}: ChannelSidebarProps) {
  const trimmedSearch = searchQuery.trim();
  const count = visibleChannels.length;
  const countText = `${count} ${count === 1 ? 'channel' : 'channels'}`;

  return (
    <aside className="channels-sidebar">
      <div className="sidebar-header">
        <div className="sidebar-header-left">
          <div className="search-box" role="search">
            <button
              type="button"
              className="search-icon-btn"
              id="searchBtn"
              title="Search channels"
              aria-label="Search channels"
              onClick={onRunSearch}
            >
              <i className="fas fa-search" />
            </button>
            <input
              ref={searchInputRef}
              type="text"
              placeholder="Search channel..."
              id="channelSearch"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-label="Search channels"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={onSearchKeyDown}
            />
            <button
              type="button"
              className={`search-clear-btn${searchQuery.length > 0 ? ' visible' : ''}`}
              id="clearSearchBtn"
              title="Clear search"
              aria-label="Clear search"
              onClick={onClearSearch}
            >
              <i className="fas fa-times" />
            </button>
          </div>
          <div className="channel-count" id="channelCount">
            {countText}
          </div>
        </div>
        <div className="tplay-logo">
          <img
            src="/image/dreamly5-logo.webp"
            alt="Dreamly5 LIVE TV logo"
            decoding="async"
            fetchPriority="high"
          />
        </div>
      </div>

      <div className="category-bar">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.value}
            type="button"
            className={currentCategory === cat.value ? 'active' : ''}
            onClick={() => onSelectCategory(cat.value)}
          >
            {cat.label}
          </button>
        ))}
      </div>

      <div className="channel-list" id="channelList">
        {visibleChannels.map(({ channel, channelNumber, fullIndex }, orderIndex) => {
          const isActive = channel === currentChannel;
          return (
            <button
              key={`${fullIndex}-${channel.name}`}
              type="button"
              className={`channel-item${isActive ? ' active' : ''}`}
              data-channel-number={channelNumber}
              title={channel.name || 'Unknown channel'}
              aria-label={`${channelNumber}. ${channel.name || 'Unknown channel'}`}
              onClick={() => onSelectChannel(channel)}
            >
              <span className="channel-item-img">
                <span className="channel-item-number">{channelNumber}</span>
                <ChannelThumb
                  channel={channel}
                  fallbackClassName="channel-item-fallback"
                  width={160}
                  height={160}
                  loading={orderIndex < 12 ? 'eager' : 'lazy'}
                  fetchPriority={orderIndex < 12 ? 'high' : 'auto'}
                />
              </span>
              <span className="channel-item-name">{channel.name || 'Unknown channel'}</span>
            </button>
          );
        })}
      </div>

      <div className={`no-channels-found${count === 0 ? ' visible' : ''}`} id="noChannelsFound">
        <i className="fas fa-search" aria-hidden="true" />
        <div id="noChannelsText">
          {trimmedSearch
            ? `No channels found for "${trimmedSearch}"`
            : 'No channels in this category'}
        </div>
        <div className="no-channels-actions">
          {trimmedSearch && (
            <button
              type="button"
              className="no-channels-btn no-channels-btn-primary"
              id="emptyClearSearchBtn"
              onClick={onClearSearch}
            >
              Clear search
            </button>
          )}
          {currentCategory !== 'all' && (
            <button
              type="button"
              className="no-channels-btn"
              id="emptySearchAllBtn"
              onClick={onSearchAllCategories}
            >
              Search all categories
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
