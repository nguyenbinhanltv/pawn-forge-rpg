import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Connect, Plugin } from 'vite';
import { defineConfig } from 'vite';

const ROOT = dirname(fileURLToPath(import.meta.url));
const REPORT = resolve(ROOT, 'docs/ledger-report.md');
const MAX_BYTES = 256 * 1024;

/**
 * Lets the settlement screen save its report into docs/. Dev and preview servers only.
 * The custom header forces a CORS preflight, so other sites cannot write the file.
 */
function ledgerReport(): Plugin {
  const handle = (req: IncomingMessage, res: ServerResponse, next: Connect.NextFunction): void => {
    if (req.method !== 'POST' || req.headers['x-pawn-forge'] !== 'ledger') return next();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BYTES) {
        res.statusCode = 413;
        res.end();
        return;
      }
      mkdir(dirname(REPORT), { recursive: true })
        .then(() => writeFile(REPORT, Buffer.concat(chunks)))
        .then(
          () => {
            res.setHeader('X-Pawn-Forge', 'saved');
            res.end('saved');
          },
          (error: unknown) => next(error),
        );
    });
  };
  return {
    name: 'pawn-forge-ledger-report',
    configureServer: (server) => void server.middlewares.use('/__ledger-report', handle),
    configurePreviewServer: (server) => void server.middlewares.use('/__ledger-report', handle),
  };
}

/** The headers the real server sends, so `vite preview` runs under the same policy. */
export function securityHeaders(): Record<string, string> {
  const conf = readFileSync(resolve(ROOT, 'deploy/security-headers.conf'), 'utf8');
  return Object.fromEntries([...conf.matchAll(/^add_header (\S+) "([^"]*)" always;$/gm)].map(([, name, value]) => [name, value]));
}

export default defineConfig({
  base: './',
  plugins: [react(), ledgerReport()],
  server: { cors: false },
  preview: { cors: false, headers: securityHeaders() },
  // Three.js is one ~700 kB chunk, loaded after the shell has painted.
  // Nothing is inlined as a data: URL, because the policy only allows fonts from the server itself.
  build: { chunkSizeWarningLimit: 900, sourcemap: false, assetsInlineLimit: 0 },
});
