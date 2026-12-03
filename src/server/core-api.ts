import fs from 'node:fs/promises';
import path from 'node:path';
import type { DirEntry, ListDirResult, LoadFileOptions } from '../shared/types.js';
import { warmupOfficeWorker } from './parsers/office-pdf.js';
import {
  detectKindByExt,
  isRichSupportedExt,
  listSupportedExtensions,
  parseFileByPath,
} from './parsers/registry.js';
import { isSensitivePath, resolveReadableDir } from './security.js';
import { StateStore } from './state.js';

const IGNORED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);

export const stateStore = new StateStore(process.env.FILE_PREVIEW_DATA_DIR);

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

export async function listDirectory(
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

export async function handleAppAction(
  action: string,
  args: Record<string, unknown> = {},
): Promise<{ isError?: boolean; structuredContent: Record<string, unknown> }> {
  try {
    if (action === 'app_get_state') {
      const state = await stateStore.load();
      return {
        structuredContent: {
          state,
          supportedExtensions: listSupportedExtensions(),
        },
      };
    }

    if (action === 'app_list_dir') {
      const listing = await listDirectory(
        typeof args.directory === 'string' ? args.directory : undefined,
        typeof args.filter === 'string' ? args.filter : undefined,
        Boolean(args.includeHidden),
      );
      return {
        structuredContent: listing as unknown as Record<string, unknown>,
      };
    }

    if (action === 'app_load_file') {
      const payload = await parseFileByPath(args as unknown as LoadFileOptions);
      const updatedState = await stateStore.recordOpenedFile(payload.meta);
      return {
        structuredContent: {
          payload,
          state: updatedState,
        },
      };
    }

    if (action === 'app_toggle_bookmark') {
      const target = await resolveReadableDir(String(args.directory ?? ''));
      const { state, added } = await stateStore.toggleBookmark(target);
      return {
        structuredContent: { state, added },
      };
    }

    return {
      isError: true,
      structuredContent: { error: `Unknown action: ${action}` },
    };
  } catch (err) {
    return {
      isError: true,
      structuredContent: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}
