import { channels as defaultChannels } from '../data/channels';
import type { Channel } from '../types';
import { validateChannelInput } from './channelValidation';

const STORAGE_KEY = 'dreamly5_custom_channels_v1';

export type StorageBackend = 'server' | 'local';

export interface LoadedChannelsResult {
  channels: Channel[];
  backend: StorageBackend;
}

export function sanitizeChannelList(input: unknown): Channel[] | null {
  if (!Array.isArray(input)) return null;
  const cleaned: Channel[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const { channel } = validateChannelInput(item as Partial<Channel>);
    if (channel) cleaned.push(channel);
  }
  return cleaned;
}

export function readLocalChannels(): Channel[] | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return sanitizeChannelList(parsed);
  } catch {
    return null;
  }
}

export function writeLocalChannels(list: Channel[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLocalChannels(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function loadChannelsFromBestStore(): Promise<LoadedChannelsResult> {
  // Try localhost Express server API first
  try {
    const res = await fetch('/api/channels', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json();
      const list = sanitizeChannelList(Array.isArray(data) ? data : data?.channels);
      if (list && list.length > 0) {
        return { channels: list, backend: 'server' };
      }
      return { channels: defaultChannels, backend: 'server' };
    }
  } catch {
    // Server API unavailable (e.g., static Cloudflare Pages or Vite dev server)
  }

  const local = readLocalChannels();
  if (local && local.length > 0) {
    return { channels: local, backend: 'local' };
  }
  return { channels: defaultChannels, backend: 'local' };
}

export async function saveChannelsToBestStore(
  list: Channel[],
  preferServer: boolean,
): Promise<{ ok: boolean; backend: StorageBackend; message: string }> {
  if (preferServer) {
    try {
      const res = await fetch('/api/channels', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ channels: list }),
      });
      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        writeLocalChannels(list);
        return {
          ok: true,
          backend: 'server',
          message: `Saved ${list.length} channels to localhost server.`,
        };
      }
      if (res.status === 403 || res.status === 401 || res.status === 400) {
        const errBody = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
        return {
          ok: false,
          backend: 'server',
          message: errBody?.error || 'Localhost server rejected the update.',
        };
      }
    } catch {
      // Fall through to localStorage
    }
  }

  writeLocalChannels(list);
  return {
    ok: true,
    backend: 'local',
    message: `Saved ${list.length} channels in this browser.`,
  };
}

export function resetChannelsToDefault(): Channel[] {
  clearLocalChannels();
  return [...defaultChannels];
}

export function formatChannelsAsTypeScript(list: Channel[]): string {
  return `import type { Channel } from '../types';\n\nexport const channels: Channel[] = ${JSON.stringify(list, null, 2)};\n`;
}

export async function saveChannelsTsToServer(
  list: Channel[],
  encryptUrls = true,
): Promise<{ ok: boolean; backend: StorageBackend; message: string }> {
  try {
    const res = await fetch('/api/channels/export-ts', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ channels: list, encryptUrls }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = await res.json().catch(() => null);
      writeLocalChannels(list);
      return {
        ok: true,
        backend: 'server',
        message: `Saved ${data?.count ?? list.length} channels to ${data?.path || 'src/data/channels.ts'}${encryptUrls ? ' (URLs encrypted)' : ''}.`,
      };
    }
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 500) {
      const errBody = contentType.includes('application/json') ? await res.json().catch(() => null) : null;
      return {
        ok: false,
        backend: 'server',
        message: errBody?.error || 'Could not save src/data/channels.ts on server.',
      };
    }
  } catch {
    // No backend available (e.g. static Cloudflare Pages)
  }

  writeLocalChannels(list);
  return {
    ok: true,
    backend: 'local',
    message: `Saved ${list.length} channels in browser storage (direct file save requires localhost server).`,
  };
}

export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
