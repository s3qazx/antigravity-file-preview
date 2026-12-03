import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type BookmarkItem,
  type FileMeta,
  FORMAT_CATEGORIES,
  type FormatCategoryId,
  type PluginState,
  type RecentFileItem,
} from '../shared/types.js';

const MAX_RECENT_FILES = 20;
const MAX_BOOKMARKS = 12;

export function buildDefaultEnabledCategories(): Record<FormatCategoryId, boolean> {
  const map = {} as Record<FormatCategoryId, boolean>;
  for (const cat of FORMAT_CATEGORIES) {
    map[cat.id] = cat.defaultEnabled;
  }
  return map;
}

function normalizeEnabledCategories(
  raw?: Partial<Record<FormatCategoryId, boolean>>,
): Record<FormatCategoryId, boolean> {
  const defaults = buildDefaultEnabledCategories();
  if (!raw || typeof raw !== 'object') return defaults;
  for (const cat of FORMAT_CATEGORIES) {
    if (typeof raw[cat.id] === 'boolean') {
      defaults[cat.id] = raw[cat.id]!;
    }
  }
  return defaults;
}

async function detectDefaultBookmarks(): Promise<BookmarkItem[]> {
  const home = os.homedir();
  const candidates: BookmarkItem[] = [
    { label: 'Desktop', path: path.join(home, 'Desktop') },
    { label: 'Downloads', path: path.join(home, 'Downloads') },
    { label: 'Documents', path: path.join(home, 'Documents') },
  ];
  const found: BookmarkItem[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const key = item.path.toLowerCase();
    if (seen.has(key)) continue;
    try {
      const st = await fs.stat(item.path);
      if (st.isDirectory()) {
        seen.add(key);
        found.push(item);
      }
    } catch {
      // 跳过不存在的目录
    }
  }
  return found;
}

export class StateStore {
  private readonly stateFile: string;
  private readonly fallbackDir: string;

  constructor(dataDir?: string) {
    const baseDir = dataDir && dataDir.trim()
      ? path.resolve(dataDir)
      : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview', '.data');
    this.stateFile = path.join(baseDir, 'state.json');
    this.fallbackDir = process.cwd() || os.homedir();
  }

  async load(): Promise<PluginState> {
    try {
      const raw = await fs.readFile(this.stateFile, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<PluginState>;
      const bookmarks = Array.isArray(parsed.bookmarks)
        ? parsed.bookmarks.slice(0, MAX_BOOKMARKS)
        : await detectDefaultBookmarks();
      return {
        defaultDirectory: parsed.defaultDirectory || this.fallbackDir,
        lastDirectory: parsed.lastDirectory || parsed.defaultDirectory || this.fallbackDir,
        recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles.slice(0, MAX_RECENT_FILES) : [],
        bookmarks,
        enabledCategories: normalizeEnabledCategories(parsed.enabledCategories),
      };
    } catch {
      const bookmarks = await detectDefaultBookmarks();
      return {
        defaultDirectory: this.fallbackDir,
        lastDirectory: bookmarks[0]?.path || this.fallbackDir,
        recentFiles: [],
        bookmarks,
        enabledCategories: buildDefaultEnabledCategories(),
      };
    }
  }

  async save(state: PluginState): Promise<void> {
    await fs.mkdir(path.dirname(this.stateFile), { recursive: true });
    await fs.writeFile(this.stateFile, JSON.stringify(state, null, 2), 'utf-8');
  }

  async recordOpenedFile(meta: FileMeta): Promise<PluginState> {
    const state = await this.load();
    const item: RecentFileItem = {
      path: meta.path,
      name: meta.name,
      ext: meta.ext,
      kind: meta.kind,
      openedAt: Date.now(),
    };
    const filtered = state.recentFiles.filter(
      (entry) => entry.path.toLowerCase() !== meta.path.toLowerCase(),
    );
    state.recentFiles = [item, ...filtered].slice(0, MAX_RECENT_FILES);
    state.lastDirectory = meta.dir;
    await this.save(state);
    return state;
  }

  async recordDirectory(dir: string): Promise<PluginState> {
    const state = await this.load();
    state.lastDirectory = dir;
    await this.save(state);
    return state;
  }

  async toggleBookmark(dir: string): Promise<{ state: PluginState; added: boolean }> {
    const state = await this.load();
    const normalized = path.resolve(dir);
    const idx = state.bookmarks.findIndex(
      (b) => b.path.toLowerCase() === normalized.toLowerCase(),
    );
    let added = false;
    if (idx >= 0) {
      state.bookmarks.splice(idx, 1);
    } else {
      const label = path.basename(normalized) || normalized.replace(/\\$/, '');
      state.bookmarks = [{ label, path: normalized }, ...state.bookmarks].slice(0, MAX_BOOKMARKS);
      added = true;
    }
    await this.save(state);
    return { state, added };
  }

  async setCategoryEnabled(
    categoryId: FormatCategoryId,
    enabled: boolean,
  ): Promise<PluginState> {
    const state = await this.load();
    state.enabledCategories[categoryId] = enabled;
    await this.save(state);
    return state;
  }
}
