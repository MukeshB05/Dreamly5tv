import type { CategoryOption, Channel } from '../types';

export const CATEGORIES: CategoryOption[] = [
  { value: 'all', label: 'All' },
  { value: 'PLC - KK District', label: 'PLC - KK District' },
  { value: 'PLC - TVM District', label: 'PLC - TVM District' },
  { value: 'News', label: 'News' },
  { value: 'Kids', label: 'Kids' },
  { value: 'Music', label: 'Music' },
  { value: 'Movie', label: 'Movie' },
  { value: 'Entertainment', label: 'Entertainment' },
  { value: 'Mix-Entertainment', label: 'Mix Entertainment' },
  { value: 'Infotainment', label: 'Infotainment' },
  { value: 'Religious', label: 'Religious' },
  { value: 'Sports', label: 'Sports' },
  { value: 'Local', label: 'Local' },
  { value: '24/7', label: '24/7' },
  { value: 'Tamil', label: 'Tamil' },
  { value: 'Telugu', label: 'Telugu' },
  { value: 'Kannada', label: 'Kannada' },
  { value: 'Malayalam', label: 'Malayalam' },
  { value: 'Hindi', label: 'Hindi' },
  { value: 'Bengali', label: 'Bengali' },
  { value: 'Assamese', label: 'Assamese' },
  { value: 'Odia', label: 'Odia' },
  { value: 'Bhojpuri', label: 'Bhojpuri' },
  { value: 'Marathi', label: 'Marathi' },
  { value: 'Punjabi', label: 'Punjabi' },
  { value: 'Nepali', label: 'Nepali' },
  { value: 'Urdu', label: 'Urdu' },
  { value: 'Arabic', label: 'Arabic' },
  { value: 'English', label: 'English' },
];

const LANGUAGE_CATEGORIES = new Set([
  'tamil', 'telugu', 'kannada', 'malayalam', 'hindi', 'bengali',
  'assamese', 'odia', 'bhojpuri', 'marathi', 'punjabi', 'nepali',
  'urdu', 'arabic', 'english',
]);

const LOCAL_CATEGORIES = new Set([
  'local cable channel (kerala)',
  'local cable channel (tamilnadu)',
  'trivandrum district local channel',
  'plc - kk district',
  'plc - tvm district',
  'plc - tamilnadu',
  'plc',
]);

export function matchesCategory(channel: Channel, category: string): boolean {
  if (!category || category === 'all') return true;
  const target = String(category).trim().toLowerCase();
  const rawCats = Array.isArray(channel.category) ? channel.category : [channel.category];
  const cats = rawCats.filter(Boolean).map((c) => String(c).trim().toLowerCase());
  if (cats.includes(target)) return true;
  if (target === 'local') {
    return cats.some((c) => LOCAL_CATEGORIES.has(c) || c.includes('local'));
  }
  if (LANGUAGE_CATEGORIES.has(target) && typeof channel.description === 'string') {
    return channel.description.trim().toLowerCase() === target;
  }
  return false;
}

export function getChannelNumber(channel: Channel, fullIndex: number): string {
  if (typeof channel.number === 'number' || (typeof channel.number === 'string' && channel.number.trim())) {
    return String(channel.number).trim();
  }
  return String(fullIndex + 1);
}

export function formatChannelMeta(channel: Channel | null, sourceIndex: number): string {
  if (!channel) return 'Select a channel to start watching';
  const catText = Array.isArray(channel.category) ? channel.category[0] : channel.category || '';
  const srcObj = Array.isArray(channel.sources) ? channel.sources[sourceIndex] : null;
  const parts: string[] = [];
  if (catText) parts.push(catText);
  if (channel.description && String(channel.description).toLowerCase() !== String(catText).toLowerCase()) {
    parts.push(channel.description);
  }
  if (srcObj && srcObj.name) parts.push(srcObj.name);
  return parts.join(' · ') || 'Live Stream';
}
