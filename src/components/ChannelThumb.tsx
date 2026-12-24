import { useEffect, useState } from 'react';
import type { Channel } from '../types';

interface ChannelThumbProps {
  channel: Channel | null;
  fallbackClassName: string;
  loading?: 'eager' | 'lazy';
  fetchPriority?: 'high' | 'low' | 'auto';
  width?: number;
  height?: number;
}

export function getChannelInitials(name?: string): string {
  const initials = (name || 'TV')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word.charAt(0))
    .join('')
    .toUpperCase();
  return initials || 'TV';
}

export function ChannelThumb({
  channel,
  fallbackClassName,
  loading,
  fetchPriority,
  width,
  height,
}: ChannelThumbProps) {
  const primarySrc = channel && typeof channel.img === 'string' ? channel.img.trim() : '';
  const fallbackSrc = channel && typeof channel.imgFallback === 'string' ? channel.imgFallback.trim() : '';

  const [srcState, setSrcState] = useState<{ src: string; triedFallback: boolean; failed: boolean }>(() => {
    if (primarySrc) return { src: primarySrc, triedFallback: false, failed: false };
    if (fallbackSrc) return { src: fallbackSrc, triedFallback: true, failed: false };
    return { src: '', triedFallback: true, failed: true };
  });

  useEffect(() => {
    if (primarySrc) setSrcState({ src: primarySrc, triedFallback: false, failed: false });
    else if (fallbackSrc) setSrcState({ src: fallbackSrc, triedFallback: true, failed: false });
    else setSrcState({ src: '', triedFallback: true, failed: true });
  }, [primarySrc, fallbackSrc]);

  if (srcState.failed || !srcState.src) {
    return <span className={fallbackClassName}>{getChannelInitials(channel?.name)}</span>;
  }

  return (
    <img
      src={srcState.src}
      alt={channel?.name || 'Channel logo'}
      width={width}
      height={height}
      loading={loading}
      fetchPriority={fetchPriority}
      decoding="async"
      onError={() => {
        if (!srcState.triedFallback && fallbackSrc && srcState.src !== fallbackSrc) {
          setSrcState({ src: fallbackSrc, triedFallback: true, failed: false });
        } else {
          setSrcState((prev) => ({ ...prev, failed: true }));
        }
      }}
    />
  );
}
