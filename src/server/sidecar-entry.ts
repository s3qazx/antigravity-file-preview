import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error sidecar_sdk is injected at runtime by Antigravity host
import { Response, SidecarApp } from 'sidecar_sdk';
import { handleAppAction } from './core-api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

const SIDECAR_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
].join('; ');

let cachedHtml: { path: string; mtimeMs: number; content: string } | null = null;

async function readAppHtml(): Promise<string> {
  const candidates = [
    process.env.FILE_PREVIEW_APP_HTML,
    path.resolve(__dirname, 'app.html'),
    path.resolve(__dirname, '..', 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      const st = await fs.stat(candidate);
      if (cachedHtml && cachedHtml.path === candidate && cachedHtml.mtimeMs === st.mtimeMs) {
        return cachedHtml.content;
      }
      const html = await fs.readFile(candidate, 'utf-8');
      if (html.trim().length > 0) {
        cachedHtml = { path: candidate, mtimeMs: st.mtimeMs, content: html };
        return html;
      }
    } catch {
      // 尝试下一个路径
    }
  }
  return '<!doctype html><html><body><h3>File Preview UI bundle not found.</h3></body></html>';
}

app.page('/', async () => {
  return new Response(await readAppHtml(), {
    contentType: 'text/html; charset=utf-8',
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Content-Security-Policy': SIDECAR_CSP,
    },
  });
});

app.api(
  '/api/rpc',
  async (data: unknown) => {
    const body = (data && typeof data === 'object' ? data : {}) as {
      action?: unknown;
      args?: unknown;
    };
    if (typeof body.action !== 'string' || !body.action) {
      return { isError: true, structuredContent: { error: 'Missing action' } };
    }
    const args =
      body.args && typeof body.args === 'object' && !Array.isArray(body.args)
        ? (body.args as Record<string, unknown>)
        : {};
    return handleAppAction(body.action, args);
  },
  'POST',
);

app.run();
