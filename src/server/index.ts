import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { handleAppAction, stateStore } from './core-api.js';
import { detectKindByExt, listSupportedExtensions } from './parsers/registry.js';
import { resolveReadableDir, resolveReadableFile } from './security.js';

const APP_URI = 'ui://file-preview/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [{ type: 'global', title: 'File Preview' }],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

let cachedHtml: { path: string; mtimeMs: number; content: string } | null = null;

async function readAppHtml(): Promise<string> {
  const candidates = [
    process.env.FILE_PREVIEW_APP_HTML,
    path.resolve(__dirname, 'app.html'),
    path.resolve(process.cwd(), 'dist', 'app.html'),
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
      // 尝试下一个候选路径
    }
  }
  return '<!doctype html><html><body><h3>File Preview UI bundle not found. Run npm run build first.</h3></body></html>';
}

function createServer(): McpServer {
  const server = new McpServer(
    {
      name: 'file-preview',
      version: '1.4.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );

  // 1. 注册 MCP App 单文件 HTML 资源
  server.registerResource(
    'file-preview-app',
    APP_URI,
    {
      title: 'File Preview',
      description:
        'Multi-format previewer for xlsx, csv, doc/docx/rtf, ppt/pptx, pdf, html, markdown, json/jsonl, ipynb, archives, sqlite, epub, eml, subtitles, images, and media.',
      mimeType: APP_MIME,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME,
          text: await readAppHtml(),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  // 2. 主入口工具（模型可见 + global 入口）
  server.registerTool(
    'preview_file',
    {
      title: 'File Preview',
      description:
        'Open the interactive File Preview panel. Pass an optional file path to preview xlsx, csv, doc/docx/rtf, ppt/pptx, pdf, html, markdown, json, ipynb, archives, sqlite, epub, eml, images, or any text file; omit arguments to open the file browser.',
      inputSchema: {
        path: z.string().optional().describe('Absolute or workspace path of the file to preview.'),
        directory: z.string().optional().describe('Optional directory to browse when no file path is given.'),
        sheet: z.string().optional().describe('Optional worksheet/table name for spreadsheet or SQLite files.'),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: PANE_META,
    },
    async ({ path: filePath, directory, sheet }) => {
      const state = await stateStore.load();

      if (filePath && filePath.trim()) {
        try {
          const { resolvedPath, stat } = await resolveReadableFile(filePath);
          const ext = path.extname(resolvedPath).toLowerCase();
          const kind = detectKindByExt(ext);
          const updatedState = await stateStore.recordOpenedFile({
            path: resolvedPath,
            name: path.basename(resolvedPath),
            ext,
            dir: path.dirname(resolvedPath),
            size: stat.size,
            mtimeMs: stat.mtimeMs,
            kind,
          });

          const sizeKb = (stat.size / 1024).toFixed(1);
          return {
            content: [
              {
                type: 'text',
                text: `已打开文件预览：${path.basename(resolvedPath)} (${kind}, ${sizeKb} KB)\n路径：${resolvedPath}`,
              },
            ],
            structuredContent: {
              mode: 'file',
              filePath: resolvedPath,
              sheet: sheet ?? null,
              directory: path.dirname(resolvedPath),
              state: updatedState,
              supportedExtensions: listSupportedExtensions(),
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return {
            isError: true,
            content: [{ type: 'text', text: `无法预览文件：${msg}` }],
            structuredContent: {
              mode: 'error',
              error: msg,
              directory: state.lastDirectory,
              state,
              supportedExtensions: listSupportedExtensions(),
            },
          };
        }
      }

      const targetDir = directory?.trim()
        ? await resolveReadableDir(directory).catch(() => state.lastDirectory)
        : state.lastDirectory;

      return {
        content: [
          {
            type: 'text',
            text: `已打开文件预览面板（目录：${targetDir}）。`,
          },
        ],
        structuredContent: {
          mode: 'browser',
          directory: targetDir,
          state,
          supportedExtensions: listSupportedExtensions(),
        },
      };
    },
  );

  // 3-8. 所有 App-only 工具统一委托给 core-api.ts，彻底消除与 Sidecar 的行为漂移
  const wrapAppAction = (action: string) => async (args: Record<string, unknown> = {}) => {
    const res = await handleAppAction(action, args);
    return {
      isError: res.isError,
      content: [
        {
          type: 'text' as const,
          text: res.isError ? String(res.structuredContent.error ?? 'error') : 'ok',
        },
      ],
      structuredContent: res.structuredContent,
    };
  };

  server.registerTool(
    'app_get_state',
    {
      title: 'Get preview state',
      description: 'Internal app-only tool to load recent files, bookmarks, and category switches.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_get_state'),
  );

  server.registerTool(
    'app_list_dir',
    {
      title: 'List directory',
      description: 'Internal app-only tool to browse files in a local directory.',
      inputSchema: {
        directory: z.string().optional(),
        filter: z.string().optional(),
        includeHidden: z.boolean().optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_list_dir'),
  );

  server.registerTool(
    'app_load_file',
    {
      title: 'Load and parse file',
      description: 'Internal app-only tool to parse and return preview payload for a file.',
      inputSchema: {
        path: z.string(),
        sheet: z.string().optional(),
        page: z.number().int().min(1).optional(),
        pageSize: z.number().int().min(20).max(500).optional(),
        search: z.string().optional(),
        sortCol: z.number().int().min(0).nullable().optional(),
        sortDir: z.enum(['asc', 'desc']).nullable().optional(),
      },
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_load_file'),
  );

  server.registerTool(
    'app_toggle_bookmark',
    {
      title: 'Toggle directory bookmark',
      description: 'Internal app-only tool to bookmark or unbookmark a directory.',
      inputSchema: { directory: z.string() },
      annotations: { readOnlyHint: false },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_toggle_bookmark'),
  );

  server.registerTool(
    'app_load_archive_entry',
    {
      title: 'Load archive entry',
      description: 'Internal app-only tool to safely extract and preview a single file inside an archive.',
      inputSchema: { archivePath: z.string(), entryPath: z.string() },
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_load_archive_entry'),
  );

  server.registerTool(
    'app_set_category',
    {
      title: 'Toggle format category',
      description: 'Internal app-only tool to enable or disable a file format category.',
      inputSchema: { categoryId: z.string(), enabled: z.boolean() },
      annotations: { readOnlyHint: false },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_set_category'),
  );

  server.registerTool(
    'app_check_update',
    {
      title: 'Check plugin update',
      description: 'Internal app-only tool to check GitHub for a newer plugin version.',
      inputSchema: { force: z.boolean().optional() },
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_check_update'),
  );

  server.registerTool(
    'app_apply_update',
    {
      title: 'Apply plugin update',
      description: 'Internal app-only tool to safely update the installed plugin via Git FF or verified ZIP.',
      inputSchema: { expectedVersion: z.string().optional() },
      annotations: { readOnlyHint: false },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_apply_update'),
  );

  server.registerTool(
    'app_list_open_apps',
    {
      title: 'List local apps for file',
      description: 'Internal app-only tool to list installed applications that can open a given local file.',
      inputSchema: { path: z.string() },
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_list_open_apps'),
  );

  server.registerTool(
    'app_open_with',
    {
      title: 'Open file with external app',
      description: 'Internal app-only tool to open a local file with default app, system Open-With picker, Explorer, or a discovered app.',
      inputSchema: {
        path: z.string(),
        mode: z.enum(['default', 'picker', 'reveal', 'app']).default('default'),
        appId: z.string().optional(),
      },
      annotations: { readOnlyHint: false },
      _meta: APP_ONLY_META,
    },
    wrapAppAction('app_open_with'),
  );

  return server;
}

async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[file-preview] Fatal startup error:', err);
  process.exit(1);
});
