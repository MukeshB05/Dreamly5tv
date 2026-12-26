import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {
  hasSameOriginIfPresent,
  isAuthorizedChannelWrite,
  readStoredChannels,
  sanitizeChannelsPayload,
  writeChannelsJsonAtomic,
  writeChannelsTsAtomic,
} from './server/channelsApi.js';
import { handleStreamProxyRequest } from './server/streamProxy.js';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY_BYTES = 5 * 1024 * 1024;

function readJsonBody(req: any): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: any, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function localChannelsApiPlugin(): Plugin {
  return {
    name: 'local-channels-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url || '').split('?')[0];
        if (pathname === '/api/stream-proxy' && (req.method === 'GET' || req.method === 'HEAD')) {
          await handleStreamProxyRequest(req, res);
          return;
        }
        if (pathname === '/api/channels' && req.method === 'GET') {
          try {
            return sendJson(res, 200, { channels: readStoredChannels(rootDir) });
          } catch {
            return sendJson(res, 500, { error: 'Unable to load channels.' });
          }
        }
        if (
          (pathname === '/api/channels' && req.method === 'PUT') ||
          (pathname === '/api/channels/export-ts' && req.method === 'POST')
        ) {
          if (!hasSameOriginIfPresent(req)) {
            return sendJson(res, 403, { error: 'Cross-origin channel updates are blocked.' });
          }
          if (!isAuthorizedChannelWrite(req)) {
            return sendJson(res, 403, {
              error: 'Saving channels directly to disk is restricted to localhost requests.',
            });
          }
          let body: any;
          try {
            body = await readJsonBody(req);
          } catch (err: any) {
            return sendJson(res, 400, { error: err?.message || 'Invalid request body.' });
          }
          const { channels: sanitized, error } = sanitizeChannelsPayload(body?.channels, {
            encryptUrls:
              pathname === '/api/channels/export-ts'
                ? body?.encryptUrls !== false
                : Boolean(body?.encryptUrls),
          });
          if (error || !sanitized) {
            return sendJson(res, 400, { error: error || 'Invalid channel list.' });
          }
          try {
            if (pathname === '/api/channels/export-ts') {
              writeChannelsTsAtomic(rootDir, sanitized);
              return sendJson(res, 200, {
                ok: true,
                count: sanitized.length,
                path: 'src/data/channels.ts',
              });
            }
            writeChannelsJsonAtomic(rootDir, sanitized);
            return sendJson(res, 200, { ok: true, count: sanitized.length });
          } catch {
            return sendJson(res, 500, { error: 'Failed to save channels on localhost server.' });
          }
        }
        return next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), localChannelsApiPlugin()],
  server: {
    port: 3000,
    host: '0.0.0.0',
  },
  preview: {
    port: 3000,
    host: '0.0.0.0',
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    modulePreload: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'react-vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
            },
          ],
        },
      },
    },
  },
});
