import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { DirEntry, ListDirResult } from '../shared/types.js';
import {
  detectKindByExt,
  isRichSupportedExt,
  listSupportedExtensions,
  parseFileByPath,
} from './parsers/registry.js';
import { warmupOfficeWorker } from './parsers/office-pdf.js';
import { isSensitivePath, resolveReadableDir, resolveReadableFile } from './security.js';
import { StateStore } from './state.js';

const APP_URI = 'ui://file-preview/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const IGNORED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);

const PANE_META = {
  ui: { resourceUri: APP_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'File Preview' },
      { type: 'global', title: 'File Preview' },
    ],
  },
};

const APP_ONLY_META = {
  ui: { visibility: ['app'] },
};

const stateStore = new StateStore(process.env.FILE_PREVIEW_DATA_DIR);

async function readAppHtml(): Promise<string> {
  const candidates = [
    process.env.FILE_PREVIEW_APP_HTML,
    path.resolve(__dirname, 'app.html'),
    path.resolve(process.cwd(), 'dist', 'app.html'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    try {
      const html = await fs.readFile(candidate, 'utf-8');
      if (html.trim().length > 0) return html;
    } catch {
      // 尝试下一个候选路径
    }
  }
  return '<!doctype html><html><body><h3>File Preview UI bundle not found. Run npm run build first.</h3></body></html>';
}

async function detectWindowsDrives(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const root = `${letter}:\\`;
      try {
        await fs.access(root);
        return root;
      } catch {
        return null;
      }
    }),
  );
  return checks.filter((d): d is string => d !== null);
}

async function listDirectory(
  rawDir?: string,
  filter?: string,
  includeHidden = false,
): Promise<ListDirResult> {
  const state = await stateStore.load();
  const targetDir = await resolveReadableDir(rawDir || state.lastDirectory);
  const [dirents, drives] = await Promise.all([
    fs.readdir(targetDir, { withFileTypes: true }),
    detectWindowsDrives(),
  ]);

  const filterLower = (filter ?? '').trim().toLowerCase();
  const entries: DirEntry[] = [];

  for (const d of dirents) {
    if (!includeHidden && d.name.startsWith('.')) continue;
    if (d.isDirectory() && IGNORED_DIRS.has(d.name)) continue;
    if (filterLower && !d.name.toLowerCase().includes(filterLower)) continue;

    const fullPath = path.join(targetDir, d.name);
    if (!d.isDirectory() && isSensitivePath(fullPath)) continue;

    try {
      const stat = await fs.stat(fullPath);
      const ext = d.isDirectory() ? '' : path.extname(d.name).toLowerCase();
      entries.push({
        name: d.name,
        path: fullPath,
        isDirectory: d.isDirectory(),
        ext,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        kind: d.isDirectory() ? undefined : detectKindByExt(ext),
        supported: d.isDirectory() ? true : isRichSupportedExt(ext),
      });
    } catch {
      // 跳过无权限或损坏的符号链接
    }
  }

  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  const maxEntries = 300;
  const parentDir = path.dirname(targetDir);
  await stateStore.recordDirectory(targetDir);

  // 若目录内存在 Word/RTF 文档，异步预热常驻 COM 实例（不阻塞目录返回）
  if (entries.some((e) => !e.isDirectory && ['.doc', '.docx', '.rtf', '.wps'].includes(e.ext))) {
    warmupOfficeWorker('word');
  }

  return {
    directory: targetDir,
    parentDirectory: parentDir !== targetDir ? parentDir : null,
    drives,
    entries: entries.slice(0, maxEntries),
    totalCount: entries.length,
    truncated: entries.length > maxEntries,
  };
}

function createServer(): McpServer {
  const server = new McpServer(
    {
      name: 'file-preview',
      version: '1.0.0',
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
        'Side-pane previewer for xlsx, xls, csv, docx, pptx, pdf, html, markdown, json, jsonl, ipynb, images, audio, and video.',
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

  // 2. 主入口工具（模型可见 + aux_pane / global 双入口）
  server.registerTool(
    'preview_file',
    {
      title: 'File Preview',
      description:
        'Open the interactive File Preview panel in the side pane. Pass an optional file path to preview xlsx, csv, docx, pptx, pdf, html, markdown, json, ipynb, images, or any text file; omit arguments to open the workspace file browser.',
      inputSchema: {
        path: z.string().optional().describe('Absolute or workspace path of the file to preview.'),
        directory: z.string().optional().describe('Optional directory to browse when no file path is given.'),
        sheet: z.string().optional().describe('Optional worksheet name for spreadsheet files.'),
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
                text: `已在侧边栏打开文件预览：${path.basename(resolvedPath)} (${kind}, ${sizeKb} KB)\n路径：${resolvedPath}`,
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
            text: `已打开侧边栏文件预览面板（目录：${targetDir}）。支持 xlsx/xls/csv/tsv、docx、pptx、pdf、html、markdown、json/jsonl、ipynb、图片与媒体预览。`,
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

  // 3. App-only：获取持久化状态
  server.registerTool(
    'app_get_state',
    {
      title: 'Get preview state',
      description: 'Internal app-only tool to load recent files and last directory.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
      _meta: APP_ONLY_META,
    },
    async () => {
      const state = await stateStore.load();
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: {
          state,
          supportedExtensions: listSupportedExtensions(),
        },
      };
    },
  );

  // 4. App-only：浏览本地目录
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
    async ({ directory, filter, includeHidden }) => {
      try {
        const listing = await listDirectory(directory, filter, includeHidden ?? false);
        return {
          content: [{ type: 'text', text: `listed ${listing.entries.length} items` }],
          structuredContent: listing as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
          structuredContent: { error: msg },
        };
      }
    },
  );

  // 5. App-only：加载并解析文件（支持分页/切Sheet/过滤/排序，绕过 1 MiB trajectory 限制）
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
    async (args) => {
      try {
        const payload = await parseFileByPath(args);
        const updatedState = await stateStore.recordOpenedFile(payload.meta);
        return {
          content: [{ type: 'text', text: `loaded ${payload.meta.name}` }],
          structuredContent: {
            payload,
            state: updatedState,
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
          structuredContent: { error: msg },
        };
      }
    },
  );

  // 6. App-only：收藏/取消收藏目录
  server.registerTool(
    'app_toggle_bookmark',
    {
      title: 'Toggle directory bookmark',
      description: 'Internal app-only tool to bookmark or unbookmark a directory.',
      inputSchema: {
        directory: z.string(),
      },
      annotations: { readOnlyHint: false },
      _meta: APP_ONLY_META,
    },
    async ({ directory }) => {
      try {
        const target = await resolveReadableDir(directory);
        const { state, added } = await stateStore.toggleBookmark(target);
        return {
          content: [{ type: 'text', text: added ? 'bookmarked' : 'unbookmarked' }],
          structuredContent: { state, added },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: 'text', text: msg }],
          structuredContent: { error: msg },
        };
      }
    },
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
