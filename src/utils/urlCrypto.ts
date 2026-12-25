import type { Channel, ChannelSource } from '../types';

export const ENCRYPTED_URL_PREFIX = 'enc:v1:';

// Default runtime seed used when VITE_STREAM_KEY is not configured.
// Note: client-side encryption hides URLs from view-source and static bundles,
// while a server-side proxy is required to hide live URLs from browser DevTools.
const SEED_PARTS = ['Dr3am', 'ly5', '-Str3', 'am-v1', '-Key!'];

const cachedKeyPromises = new Map<string, Promise<CryptoKey>>();

function getDefaultSeed(): string {
  return SEED_PARTS.join('');
}

function getConfiguredSeed(): string {
  return typeof import.meta !== 'undefined' && import.meta.env?.VITE_STREAM_KEY
    ? String(import.meta.env.VITE_STREAM_KEY).trim()
    : '';
}

function getPrimarySeed(): string {
  return getConfiguredSeed() || getDefaultSeed();
}

function getCandidateSeeds(): string[] {
  const configured = getConfiguredSeed();
  const fallback = getDefaultSeed();
  if (configured && configured !== fallback) {
    return [configured, fallback];
  }
  return [fallback];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getSubtleCrypto(): SubtleCrypto {
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (!subtle) {
    throw new Error('Web Crypto API is unavailable. Use HTTPS or localhost.');
  }
  return subtle;
}

function getCryptoKeyForSeed(seed: string): Promise<CryptoKey> {
  let promise = cachedKeyPromises.get(seed);
  if (!promise) {
    promise = (async () => {
      const subtle = getSubtleCrypto();
      const seedBytes = new TextEncoder().encode(seed);
      const hash = await subtle.digest('SHA-256', seedBytes);
      return subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    })();
    cachedKeyPromises.set(seed, promise);
  }
  return promise;
}

export function isEncryptedUrl(value?: string | null): boolean {
  return typeof value === 'string' && value.trim().startsWith(ENCRYPTED_URL_PREFIX);
}

export function hasEncryptedSource(channel: Channel): boolean {
  return (channel.sources || []).some((s) => isEncryptedUrl(s.url));
}

export async function encryptStreamUrl(plainUrl: string): Promise<string> {
  const trimmed = plainUrl.trim();
  if (!trimmed) return '';
  if (isEncryptedUrl(trimmed)) return trimmed;

  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// stream URLs can be encrypted.');
  }

  const subtle = getSubtleCrypto();
  const key = await getCryptoKeyForSeed(getPrimarySeed());
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(trimmed);
  const cipherBuffer = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  const ivStr = bytesToBase64Url(iv);
  const ctStr = bytesToBase64Url(new Uint8Array(cipherBuffer));
  return `${ENCRYPTED_URL_PREFIX}${ivStr}:${ctStr}`;
}

export async function decryptStreamUrl(value: string): Promise<string> {
  const trimmed = (value || '').trim();
  if (!trimmed) return '';
  if (!isEncryptedUrl(trimmed)) return trimmed;

  const body = trimmed.slice(ENCRYPTED_URL_PREFIX.length);
  const sep = body.indexOf(':');
  if (sep <= 0 || sep >= body.length - 1) {
    throw new Error('Invalid encrypted stream URL format.');
  }
  const iv = base64UrlToBytes(body.slice(0, sep));
  const ciphertext = base64UrlToBytes(body.slice(sep + 1));

  const subtle = getSubtleCrypto();
  const seeds = getCandidateSeeds();
  let lastError: unknown = null;

  for (const seed of seeds) {
    try {
      const key = await getCryptoKeyForSeed(seed);
      const plainBuffer = await subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        ciphertext as BufferSource,
      );
      const decoded = new TextDecoder().decode(plainBuffer).trim();
      const parsed = new URL(decoded);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Decrypted stream URL must be http:// or https://.');
      }
      return decoded;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Failed to decrypt stream URL.');
}

export async function decryptChannelSources(sources: ChannelSource[]): Promise<ChannelSource[]> {
  return Promise.all(
    sources.map(async (src) => {
      if (!isEncryptedUrl(src.url)) return src;
      try {
        const plain = await decryptStreamUrl(src.url);
        return { ...src, url: plain };
      } catch {
        return src;
      }
    }),
  );
}
