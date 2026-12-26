export interface DrmConfig {
  kid: string;
  key: string;
}

export interface SourceHeaders {
  origin?: string;
  referer?: string;
  userAgent?: string;
}

export interface ChannelSource {
  name?: string;
  url: string;
  type?: 'hls' | 'dash' | 'embed' | string;
  drm?: DrmConfig;
  headers?: SourceHeaders;
}

export interface Channel {
  name: string;
  sources: ChannelSource[];
  img?: string;
  imgFallback?: string;
  category?: string | string[];
  description?: string;
  number?: number | string;
  tvgId?: string;
}

export interface NumberedChannel {
  channel: Channel;
  channelNumber: string;
  fullIndex: number;
}

export type FitMode = 'fill' | 'cover' | 'contain';

export interface SelectOption {
  value: string;
  label: string;
}

export interface CategoryOption {
  value: string;
  label: string;
}
