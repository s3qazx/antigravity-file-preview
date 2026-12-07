import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  DirEntry,
  FormatCategoryId,
  ListDirResult,
  LoadFileOptions,
  OpenWithMode,
} from '../shared/types.js';
import {
  CategoryDisabledError,
  detectKindByExt,
  isRichSupportedExt,
  listSupportedExtensions,
  parseFileByPath,
} from './parsers/registry.js';
import { isSensitivePath, resolveReadableDir } from './security.js';
import { StateStore } from './state.js';

const IGNORED_DIRS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv']);
const DRIVES_CACHE_TTL_MS = 30_000;

export const stateStore = new StateStore(process.env.FILE_PREVIEW_DATA_DIR);

let drivesCache: { drives: string[]; expiresAt: number } | null = null;

async function detectWindowsDrives(): Promise<string[]> {
  if (process.platform !== 'win32') return ['/'];
  if (drivesCache && Date.now() < drivesCache.expiresAt) {
    return drivesCache.drives;
  }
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
  const drives = checks.filter((d): d is string => d !== null);
  drivesCache = { drives, expiresAt: Date.now() + DRIVES_CACHE_TTL_MS };
  return drives;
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
  const candidates = dirents.filter((d) => {
    if (!includeHidden && d.name.startsWith('.')) return false;
    if (d.isDirectory() && IGNORED_DIRS.has(d.name)) return false;
    if (filterLower && !d.name.toLowerCase().includes(filterLower)) return false;
    const fullPath = path.join(targetDir, d.name);
    if (!d.isDirectory() && isSensitivePath(fullPath)) return false;
    return true;
  });

  // 分批限制 stat 并发为 24，并以 stat.isDirectory() 统一识别目录与目录符号链接
  const entries: DirEntry[] = [];
  const batchSize = 24;
  for (let i = 0; i < candidates.length; i += batchSize) {
    const batch = candidates.slice(i, i + batchSize);
    const settled = await Promise.all(
      batch.map(async (d): Promise<DirEntry | null> => {
        const fullPath = path.join(targetDir, d.name);
        try {
          const stat = await fs.stat(fullPath);
          const isDir = stat.isDirectory();
          if (!isDir && isSensitivePath(fullPath)) return null;
          const ext = isDir ? '' : path.extname(d.name).toLowerCase();
          return {
            name: d.name,
            path: fullPath,
            isDirectory: isDir,
            ext,
            size: isDir ? 0 : stat.size,
            mtimeMs: stat.mtimeMs,
            kind: isDir ? undefined : detectKindByExt(ext),
            supported: isDir ? true : isRichSupportedExt(ext),
          };
        } catch {
          return null;
        }
      }),
    );
    for (const item of settled) {
      if (item) entries.push(item);
    }
  }
  entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
  });

  const maxEntries = 300;
  const parentDir = path.dirname(targetDir);
  await stateStore.recordDirectory(targetDir);

  // 仅当办公文档开关开启且目录存在 Word/RTF 文件时，按需动态加载并预热热 COM 引擎
  if (
    state.enabledCategories.office &&
    entries.some((e) => !e.isDirectory && ['.doc', '.docx', '.rtf', '.wps'].includes(e.ext))
  ) {
    void import('./parsers/office-pdf.js').then(({ warmupOfficeWorker }) =>
      warmupOfficeWorker('word'),
    );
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
      if (typeof args.path !== 'string' || !args.path.trim()) {
        return { isError: true, structuredContent: { error: '文件路径不能为空' } };
      }
      const state = await stateStore.load();
      const payload = await parseFileByPath(
        args as unknown as LoadFileOptions,
        state.enabledCategories,
      );
      const updatedState = await stateStore.recordOpenedFile(payload.meta);
      return {
        structuredContent: {
          payload,
          state: updatedState,
        },
      };
    }

    if (action === 'app_toggle_bookmark') {
      if (typeof args.directory !== 'string' || !args.directory.trim()) {
        return { isError: true, structuredContent: { error: '目录路径不能为空' } };
      }
      const target = await resolveReadableDir(args.directory);
      const { state, added } = await stateStore.toggleBookmark(target);
      return {
        structuredContent: { state, added },
      };
    }

    if (action === 'app_set_category') {
      const categoryId = String(args.categoryId ?? '') as FormatCategoryId;
      const enabled = Boolean(args.enabled);
      const state = await stateStore.setCategoryEnabled(categoryId, enabled);
      return {
        structuredContent: { state },
      };
    }

    if (action === 'app_check_update') {
      const { checkForUpdates } = await import('./updater.js');
      const result = await checkForUpdates(Boolean(args.force));
      return {
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }

    if (action === 'app_apply_update') {
      const { applyPluginUpdate } = await import('./updater.js');
      const expectedVersion =
        typeof args.expectedVersion === 'string' ? args.expectedVersion : undefined;
      const result = await applyPluginUpdate(expectedVersion);
      return {
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }

    if (action === 'app_list_open_apps') {
      if (typeof args.path !== 'string' || !args.path.trim()) {
        return { isError: true, structuredContent: { error: '文件路径不能为空' } };
      }
      const { listOpenWithApps } = await import('./open-with.js');
      const result = await listOpenWithApps(args.path);
      return {
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }

    if (action === 'app_open_with') {
      if (typeof args.path !== 'string' || !args.path.trim()) {
        return { isError: true, structuredContent: { error: '文件路径不能为空' } };
      }
      const mode = String(args.mode ?? 'default') as OpenWithMode;
      const appId = typeof args.appId === 'string' ? args.appId : undefined;
      const { openFileWithApp } = await import('./open-with.js');
      const result = await openFileWithApp(args.path, mode, appId);
      return {
        structuredContent: result as unknown as Record<string, unknown>,
      };
    }

    if (action === 'app_load_archive_entry') {
      const state = await stateStore.load();
      if (state.enabledCategories.archive === false) {
        throw new CategoryDisabledError('archive', '压缩包归档');
      }
      if (typeof args.archivePath !== 'string' || typeof args.entryPath !== 'string') {
        return { isError: true, structuredContent: { error: '压缩包与条目路径参数无效' } };
      }
      const { extractArchiveEntryToCache } = await import('./parsers/archive.js');
      const { extractedPath, entryPath, archivePath } = await extractArchiveEntryToCache(
        args.archivePath,
        args.entryPath,
      );
      const payload = await parseFileByPath(
        { path: extractedPath },
        state.enabledCategories,
      );
      return {
        structuredContent: {
          payload: {
            ...payload,
            meta: {
              ...payload.meta,
              name: path.posix.basename(entryPath),
            },
          },
          archiveContext: {
            archivePath,
            archiveName: path.basename(archivePath),
            entryPath,
          },
        },
      };
    }

    return {
      isError: true,
      structuredContent: { error: `Unknown action: ${action}` },
    };
  } catch (err) {
    if (err instanceof CategoryDisabledError) {
      return {
        isError: true,
        structuredContent: {
          error: err.message,
          disabledCategoryId: err.categoryId,
          disabledCategoryLabel: err.categoryLabel,
        },
      };
    }
    return {
      isError: true,
      structuredContent: { error: err instanceof Error ? err.message : String(err) },
    };
  }
}
