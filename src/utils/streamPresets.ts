import type { DrmScheme } from '../types';

export type UserAgentPresetId =
  | 'default'
  | 'chrome-android'
  | 'chrome-pc'
  | 'ie-pc'
  | 'firefox-pc'
  | 'iphone'
  | 'nokia'
  | 'custom';

export interface UserAgentPreset {
  id: UserAgentPresetId;
  label: string;
  value: string;
}

export const USER_AGENT_PRESETS: UserAgentPreset[] = [
  { id: 'default', label: 'Default', value: '' },
  {
    id: 'chrome-android',
    label: 'Chrome(Android)',
    value:
      'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  },
  {
    id: 'chrome-pc',
    label: 'Chrome(PC)',
    value:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  },
  {
    id: 'ie-pc',
    label: 'IE(PC)',
    value: 'Mozilla/5.0 (Windows NT 10.0; WOW64; Trident/7.0; rv:11.0) like Gecko',
  },
  {
    id: 'firefox-pc',
    label: 'Firefox(PC)',
    value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
  },
  {
    id: 'iphone',
    label: 'iPhone',
    value:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1',
  },
  {
    id: 'nokia',
    label: 'Nokia',
    value: 'NokiaN97/21.1.107 (SymbianOS/9.4; Series60/5.0 Mozilla/5.0; Profile/MIDP-2.1 Configuration/CLDC-1.1)',
  },
  { id: 'custom', label: 'Custom', value: '' },
];

export const DRM_SCHEME_OPTIONS: { value: DrmScheme; label: string; keySystem: string }[] = [
  { value: 'clearkey', label: 'clearkey', keySystem: 'org.w3.clearkey' },
  { value: 'widevine', label: 'widevine', keySystem: 'com.widevine.alpha' },
  { value: 'playready', label: 'playready', keySystem: 'com.microsoft.playready' },
];

export function detectUserAgentPreset(ua?: string | null): UserAgentPresetId {
  const trimmed = (ua || '').trim();
  if (!trimmed) return 'default';
  const match = USER_AGENT_PRESETS.find((p) => p.id !== 'default' && p.id !== 'custom' && p.value === trimmed);
  return match ? match.id : 'custom';
}

export function resolveUserAgentValue(preset: UserAgentPresetId, customUa: string): string {
  if (preset === 'default') return '';
  if (preset === 'custom') return customUa.trim();
  const found = USER_AGENT_PRESETS.find((p) => p.id === preset);
  return found ? found.value : '';
}
