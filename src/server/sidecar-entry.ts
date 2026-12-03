import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error sidecar_sdk is injected at runtime by Antigravity host
import { Response, SidecarApp } from 'sidecar_sdk';
import { handleAppAction } from './core-api.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

async function readAppHtml(): Promise<string> {
  const candidates = [
    process.env.FILE_PREVIEW_APP_HTML,
    path.resolve(__dirname, 'app.html'),
    path.resolve(__dirname, '..', 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      const html = await fs.readFile(candidate, 'utf-8');
      if (html.trim().length > 0) return html;
    } catch {
      // 尝试下一个路径
    }
  }
  return '<!doctype html><html><body><h3>File Preview UI bundle not found.</h3></body></html>';
}

app.page('/', async () => {
  return new Response(await readAppHtml(), {
    contentType: 'text/html; charset=utf-8',
    headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
  });
});

app.api(
  '/api/rpc',
  async (data: unknown) => {
    const body = (data && typeof data === 'object' ? data : {}) as {
      action?: string;
      args?: Record<string, unknown>;
    };
    if (!body.action) {
      return { isError: true, structuredContent: { error: 'Missing action' } };
    }
    return handleAppAction(body.action, body.args ?? {});
  },
  'POST',
);

app.run();
