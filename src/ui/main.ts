import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import type {
  ListDirResult,
  LoadFileOptions,
  PluginState,
  PreviewPayload,
} from '../shared/types.js';
import { renderDocx, renderHtml, renderMarkdown, renderPptx } from './renderers/documents.js';
import { renderBinary, renderImage, renderMedia, renderSvg, renderText } from './renderers/media.js';
import { renderPdf } from './renderers/pdf.js';
import { renderSpreadsheet } from './renderers/spreadsheet.js';
import { renderIpynb, renderJson, renderJsonl } from './renderers/structured.js';
import { formatBytes, kindIcon } from './renderers/utils.js';

const app = new App({ name: 'file-preview', version: '1.0.0' }, {});
const urlParams = new URLSearchParams(window.location.search);
const sidecarToken = urlParams.get('token');
const isSidecarMode = window.location.protocol === 'plugin:' || Boolean(sidecarToken);

async function callBackend(
  action: string,
  args: Record<string, unknown> = {},
): Promise<{ isError?: boolean; structuredContent?: Record<string, unknown> }> {
  if (isSidecarMode) {
    const endpoint = sidecarToken
      ? `/api/rpc?token=${encodeURIComponent(sidecarToken)}`
      : '/api/rpc';
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, args }),
    });
    if (!resp.ok) {
      return { isError: true, structuredContent: { error: `HTTP ${resp.status}` } };
    }
    return (await resp.json()) as {
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
  }
  const res = await app.callServerTool({ name: action, arguments: args });
  return {
    isError: res.isError,
    structuredContent: (res.structuredContent ?? {}) as Record<string, unknown>,
  };
}

const els = {
  btnToggleDrawer: document.getElementById('btn-toggle-drawer') as HTMLButtonElement,
  currentBadge: document.getElementById('current-badge') as HTMLSpanElement,
  currentFilename: document.getElementById('current-filename') as HTMLSpanElement,
  btnRefresh: document.getElementById('btn-refresh') as HTMLButtonElement,
  btnAttachCtx: document.getElementById('btn-attach-ctx') as HTMLButtonElement,
  btnOpenEditor: document.getElementById('btn-open-editor') as HTMLButtonElement,
  pathForm: document.getElementById('path-form') as HTMLFormElement,
  pathInput: document.getElementById('path-input') as HTMLInputElement,
  openTabsBar: document.getElementById('open-tabs-bar') as HTMLDivElement,
  toast: document.getElementById('toast') as HTMLDivElement,
  drawer: document.getElementById('drawer') as HTMLElement,
  drawerResizer: document.getElementById('drawer-resizer') as HTMLDivElement,
  tabBrowse: document.getElementById('tab-browse') as HTMLButtonElement,
  tabRecent: document.getElementById('tab-recent') as HTMLButtonElement,
  panelBrowse: document.getElementById('panel-browse') as HTMLDivElement,
  panelRecent: document.getElementById('panel-recent') as HTMLDivElement,
  btnParentDir: document.getElementById('btn-parent-dir') as HTMLButtonElement,
  btnBookmarkDir: document.getElementById('btn-bookmark-dir') as HTMLButtonElement,
  driveBar: document.getElementById('drive-bar') as HTMLDivElement,
  bookmarkBar: document.getElementById('bookmark-bar') as HTMLDivElement,
  dirPathLabel: document.getElementById('dir-path-label') as HTMLSpanElement,
  dirFilter: document.getElementById('dir-filter') as HTMLInputElement,
  dirList: document.getElementById('dir-list') as HTMLDivElement,
  recentList: document.getElementById('recent-list') as HTMLDivElement,
  viewerRoot: document.getElementById('viewer-root') as HTMLElement,
};

interface OpenTab {
  path: string;
  name: string;
  payload: PreviewPayload;
  loadOptions: LoadFileOptions;
}

const MAX_OPEN_TABS = 12;

let currentState: PluginState | null = null;
let currentDirListing: ListDirResult | null = null;
let currentPayload: PreviewPayload | null = null;
let currentLoadOptions: LoadFileOptions | null = null;
let openTabs: OpenTab[] = [];
let getContextSummary: (() => string) | null = null;
let canUpdateModelContext = false;
let toastTimer: number | null = null;

function renderEmptyHome(): void {
  currentPayload = null;
  currentLoadOptions = null;
  getContextSummary = null;
  els.currentFilename.textContent = '文件预览器';
  els.currentFilename.title = '';
  els.currentBadge.classList.add('hidden');
  els.btnRefresh.classList.add('hidden');
  els.btnOpenEditor.classList.add('hidden');
  els.btnAttachCtx.classList.add('hidden');
  els.viewerRoot.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">📂</div>
      <h2>侧边栏多格式文件预览</h2>
      <p>支持 <code>xlsx / xls / csv</code>、<code>doc / docx / rtf</code>、<code>ppt / pptx</code>、<code>pdf</code>、<code>html</code>、<code>markdown</code>、<code>json / ipynb</code> 及图片音视频。</p>
      <p class="muted">从左侧目录或收藏栏选择文件，支持同时打开多个标签页秒切。</p>
    </div>`;
}

function renderOpenTabs(): void {
  els.openTabsBar.innerHTML = '';
  if (openTabs.length === 0) {
    els.openTabsBar.classList.add('hidden');
    return;
  }
  els.openTabsBar.classList.remove('hidden');

  for (const tab of openTabs) {
    const isActive = currentPayload?.meta.path.toLowerCase() === tab.path.toLowerCase();
    const tabEl = document.createElement('div');
    tabEl.className = `file-tab${isActive ? ' active' : ''}`;
    tabEl.title = tab.path;

    const iconSpan = document.createElement('span');
    iconSpan.textContent = kindIcon(tab.payload.kind);

    const labelSpan = document.createElement('span');
    labelSpan.className = 'file-tab-label';
    labelSpan.textContent = tab.name;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'file-tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭标签页';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = openTabs.findIndex((t) => t.path.toLowerCase() === tab.path.toLowerCase());
      if (idx < 0) return;
      openTabs.splice(idx, 1);
      if (isActive) {
        const nextTab = openTabs[idx] ?? openTabs[idx - 1];
        if (nextTab) {
          currentLoadOptions = nextTab.loadOptions;
          renderPayload(nextTab.payload);
        } else {
          renderEmptyHome();
          renderOpenTabs();
        }
      } else {
        renderOpenTabs();
      }
    });

    tabEl.append(iconSpan, labelSpan, closeBtn);
    tabEl.addEventListener('click', () => {
      if (!isActive) {
        currentLoadOptions = tab.loadOptions;
        renderPayload(tab.payload);
      }
    });
    els.openTabsBar.appendChild(tabEl);
  }
}

function upsertOpenTab(payload: PreviewPayload, loadOptions: LoadFileOptions): void {
  const key = payload.meta.path.toLowerCase();
  const idx = openTabs.findIndex((t) => t.path.toLowerCase() === key);
  const entry: OpenTab = {
    path: payload.meta.path,
    name: payload.meta.name,
    payload,
    loadOptions,
  };
  if (idx >= 0) {
    openTabs[idx] = entry;
  } else {
    openTabs.push(entry);
    if (openTabs.length > MAX_OPEN_TABS) {
      openTabs.shift();
    }
  }
  renderOpenTabs();
}

function renderBookmarkBar(): void {
  const bookmarks = currentState?.bookmarks ?? [];
  const curDir = currentDirListing?.directory.toLowerCase() ?? '';
  const isBookmarked = Boolean(curDir && bookmarks.some((b) => b.path.toLowerCase() === curDir));
  els.btnBookmarkDir.textContent = isBookmarked ? '★' : '☆';
  els.btnBookmarkDir.title = isBookmarked ? '取消收藏当前目录' : '收藏当前目录';

  els.bookmarkBar.innerHTML = '';
  if (bookmarks.length === 0) {
    els.bookmarkBar.classList.add('hidden');
    return;
  }
  els.bookmarkBar.classList.remove('hidden');

  for (const bm of bookmarks) {
    const chip = document.createElement('button');
    const isCurrent = curDir === bm.path.toLowerCase();
    chip.className = `bookmark-chip${isCurrent ? ' active' : ''}`;
    chip.textContent = `★ ${bm.label}`;
    chip.title = bm.path;
    chip.addEventListener('click', () => {
      els.dirFilter.value = '';
      void browseDirectory(bm.path, '');
    });
    els.bookmarkBar.appendChild(chip);
  }
}

function showToast(msg: string, isError = false): void {
  els.toast.textContent = msg;
  els.toast.className = `toast${isError ? ' error' : ''}`;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    els.toast.classList.add('hidden');
  }, 3500);
}

function renderRecentList(): void {
  els.recentList.innerHTML = '';
  const items = currentState?.recentFiles ?? [];
  if (items.length === 0) {
    els.recentList.innerHTML = '<div class="muted" style="padding:12px;">暂无最近打开记录</div>';
    return;
  }
  for (const item of items) {
    const btn = document.createElement('button');
    btn.className = `file-item${currentPayload?.meta.path === item.path ? ' active' : ''}`;
    btn.title = item.path;
    btn.innerHTML = `<span class="file-item-icon">${kindIcon(item.kind)}</span><span class="file-item-name"></span><span class="file-item-meta">${item.ext || item.kind}</span>`;
    (btn.querySelector('.file-item-name') as HTMLElement).textContent = item.name;
    btn.addEventListener('click', () => {
      void loadFile({ path: item.path });
    });
    els.recentList.appendChild(btn);
  }
}

function renderDirListing(): void {
  els.dirList.innerHTML = '';
  if (!currentDirListing) return;

  // 渲染盘符快捷栏（Windows 多盘符一键切换）
  const drives = currentDirListing.drives ?? [];
  if (drives.length > 1) {
    els.driveBar.innerHTML = '';
    els.driveBar.classList.remove('hidden');
    const curLower = currentDirListing.directory.toLowerCase();
    for (const drv of drives) {
      const btn = document.createElement('button');
      const isCurrent = curLower.startsWith(drv.toLowerCase());
      btn.className = `drive-btn${isCurrent ? ' active' : ''}`;
      btn.textContent = drv.replace(/\\$/, '');
      btn.title = `切换到 ${drv}`;
      btn.addEventListener('click', () => {
        els.dirFilter.value = '';
        void browseDirectory(drv, '');
      });
      els.driveBar.appendChild(btn);
    }
  } else {
    els.driveBar.classList.add('hidden');
  }

  els.dirPathLabel.textContent = currentDirListing.directory;
  els.dirPathLabel.title = currentDirListing.directory;
  els.btnParentDir.disabled = !currentDirListing.parentDirectory;
  renderBookmarkBar();

  if (currentDirListing.entries.length === 0) {
    els.dirList.innerHTML = '<div class="muted" style="padding:12px;">目录为空或无匹配项</div>';
    return;
  }

  for (const entry of currentDirListing.entries) {
    const btn = document.createElement('button');
    btn.className = `file-item${currentPayload?.meta.path === entry.path ? ' active' : ''}`;
    btn.title = entry.path;
    const metaText = entry.isDirectory ? '' : formatBytes(entry.size);
    btn.innerHTML = `<span class="file-item-icon">${kindIcon(entry.kind, entry.isDirectory)}</span><span class="file-item-name"></span><span class="file-item-meta">${metaText}</span>`;
    (btn.querySelector('.file-item-name') as HTMLElement).textContent = entry.name;
    btn.addEventListener('click', () => {
      if (entry.isDirectory) {
        void browseDirectory(entry.path);
      } else {
        void loadFile({ path: entry.path });
      }
    });
    els.dirList.appendChild(btn);
  }
}

async function browseDirectory(directory?: string, filter?: string): Promise<void> {
  try {
    const res = await callBackend('app_list_dir', {
      directory,
      filter: filter ?? els.dirFilter.value.trim(),
    });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      showToast(String(sc.error || '读取目录失败'), true);
      return;
    }
    currentDirListing = sc as unknown as ListDirResult;
    renderDirListing();
  } catch (err) {
    showToast(`浏览目录失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function renderPayload(payload: PreviewPayload): void {
  currentPayload = payload;
  els.currentFilename.textContent = payload.meta.name;
  els.currentFilename.title = payload.meta.path;
  els.currentBadge.textContent = (payload.meta.ext.replace(/^\./, '') || payload.kind).toUpperCase();
  els.currentBadge.classList.remove('hidden');
  els.pathInput.value = payload.meta.path;
  els.btnRefresh.classList.remove('hidden');
  els.btnOpenEditor.classList.toggle('hidden', isSidecarMode);
  els.btnAttachCtx.classList.toggle('hidden', !canUpdateModelContext);

  const onQueryChange = (patch: Partial<LoadFileOptions>) => {
    if (!currentLoadOptions) return;
    void loadFile({ ...currentLoadOptions, ...patch });
  };

  switch (payload.kind) {
    case 'spreadsheet':
      getContextSummary = renderSpreadsheet(els.viewerRoot, payload, { onQueryChange });
      break;
    case 'docx':
      getContextSummary = renderDocx(els.viewerRoot, payload);
      break;
    case 'pptx':
      getContextSummary = renderPptx(els.viewerRoot, payload);
      break;
    case 'pdf':
      getContextSummary = renderPdf(els.viewerRoot, payload);
      break;
    case 'html':
      getContextSummary = renderHtml(els.viewerRoot, payload);
      break;
    case 'markdown':
      getContextSummary = renderMarkdown(els.viewerRoot, payload);
      break;
    case 'json':
      getContextSummary = renderJson(els.viewerRoot, payload);
      break;
    case 'jsonl':
      getContextSummary = renderJsonl(els.viewerRoot, payload, onQueryChange);
      break;
    case 'ipynb':
      getContextSummary = renderIpynb(els.viewerRoot, payload);
      break;
    case 'image':
      getContextSummary = renderImage(els.viewerRoot, payload);
      break;
    case 'svg':
      getContextSummary = renderSvg(els.viewerRoot, payload);
      break;
    case 'audio':
    case 'video':
      getContextSummary = renderMedia(els.viewerRoot, payload);
      break;
    case 'text':
      getContextSummary = renderText(els.viewerRoot, payload);
      break;
    case 'binary':
      getContextSummary = renderBinary(els.viewerRoot, payload);
      break;
  }

  // 窄屏下打开文件自动折叠目录抽屉，给预览区留足空间
  if (window.innerWidth < 720) {
    els.drawer.classList.add('collapsed');
  }
  upsertOpenTab(payload, currentLoadOptions ?? { path: payload.meta.path });
  renderDirListing();
  renderRecentList();
}

async function loadFile(options: LoadFileOptions, forceReload = false): Promise<void> {
  // 若无特殊查询参数且非强制刷新，命中已打开标签页缓存实现零延迟秒切
  const isSimpleOpen =
    !forceReload &&
    !options.sheet &&
    !options.page &&
    !options.search &&
    options.sortCol === undefined;
  if (isSimpleOpen) {
    const existing = openTabs.find((t) => t.path.toLowerCase() === options.path.toLowerCase());
    if (existing) {
      currentLoadOptions = existing.loadOptions;
      renderPayload(existing.payload);
      return;
    }
  }

  currentLoadOptions = options;
  els.viewerRoot.innerHTML = '<div class="loading-state muted">正在解析文件...</div>';

  try {
    const res = await callBackend(
      'app_load_file',
      options as unknown as Record<string, unknown>,
    );
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      const errMsg = String(sc.error || '文件加载失败');
      els.viewerRoot.innerHTML = `<div class="error-state"><strong>无法预览</strong><p class="muted">${errMsg}</p></div>`;
      showToast(errMsg, true);
      return;
    }
    if (sc.state) {
      currentState = sc.state as PluginState;
    }
    const payload = sc.payload as PreviewPayload;
    renderPayload(payload);
    if (!currentDirListing || currentDirListing.directory !== payload.meta.dir) {
      void browseDirectory(payload.meta.dir);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    els.viewerRoot.innerHTML = `<div class="error-state"><strong>加载异常</strong><p class="muted">${msg}</p></div>`;
    showToast(msg, true);
  }
}

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return normalized.startsWith('/') ? `file://${normalized}` : `file:///${normalized}`;
}

// 绑定 UI 事件
els.btnToggleDrawer.addEventListener('click', () => {
  els.drawer.classList.toggle('collapsed');
});

// 左侧文件栏自由拖拽调宽（双击恢复默认 250px）
let draggingDrawer = false;
els.drawerResizer.addEventListener('pointerdown', (e) => {
  draggingDrawer = true;
  els.drawerResizer.classList.add('dragging');
  els.drawerResizer.setPointerCapture(e.pointerId);
  e.preventDefault();
});

els.drawerResizer.addEventListener('pointermove', (e) => {
  if (!draggingDrawer) return;
  const workspace = els.drawer.parentElement;
  if (!workspace) return;
  const rect = workspace.getBoundingClientRect();
  const maxW = Math.max(220, rect.width - 160);
  const nextW = Math.min(maxW, Math.max(160, Math.round(e.clientX - rect.left)));
  els.drawer.style.width = `${nextW}px`;
});

const stopDrawerDrag = () => {
  if (!draggingDrawer) return;
  draggingDrawer = false;
  els.drawerResizer.classList.remove('dragging');
};
els.drawerResizer.addEventListener('pointerup', stopDrawerDrag);
els.drawerResizer.addEventListener('pointercancel', stopDrawerDrag);
els.drawerResizer.addEventListener('dblclick', () => {
  els.drawer.style.width = '250px';
});

els.tabBrowse.addEventListener('click', () => {
  els.tabBrowse.classList.add('active');
  els.tabRecent.classList.remove('active');
  els.panelBrowse.classList.remove('hidden');
  els.panelRecent.classList.add('hidden');
});

els.tabRecent.addEventListener('click', () => {
  els.tabRecent.classList.add('active');
  els.tabBrowse.classList.remove('active');
  els.panelRecent.classList.remove('hidden');
  els.panelBrowse.classList.add('hidden');
  renderRecentList();
});

els.btnParentDir.addEventListener('click', () => {
  if (currentDirListing?.parentDirectory) {
    void browseDirectory(currentDirListing.parentDirectory);
  }
});

els.btnBookmarkDir.addEventListener('click', async () => {
  if (!currentDirListing?.directory) return;
  try {
    const res = await callBackend('app_toggle_bookmark', {
      directory: currentDirListing.directory,
    });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (!res.isError && sc.state) {
      currentState = sc.state as PluginState;
      renderBookmarkBar();
      showToast(sc.added ? '已收藏当前目录' : '已取消收藏');
    }
  } catch (err) {
    showToast(`操作失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
});

let filterTimer: number | null = null;
els.dirFilter.addEventListener('input', () => {
  if (filterTimer !== null) window.clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    void browseDirectory(currentDirListing?.directory, els.dirFilter.value.trim());
  }, 180);
});

els.pathForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const target = els.pathInput.value.trim();
  if (!target) return;
  if (/^[a-zA-Z]:\\?$/.test(target)) {
    els.dirFilter.value = '';
    await browseDirectory(target, '');
    els.drawer.classList.remove('collapsed');
    showToast(`已切换盘符：${target.toUpperCase()}`);
    return;
  }
  // 先尝试按文件打开，若是目录则自动切换目录浏览
  const res = await callBackend('app_load_file', { path: target });
  const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
  if (!res.isError && sc.payload) {
    currentLoadOptions = { path: target };
    if (sc.state) currentState = sc.state as PluginState;
    renderPayload(sc.payload as PreviewPayload);
    return;
  }
  if (String(sc.error || '').includes('不是文件')) {
    await browseDirectory(target);
    els.drawer.classList.remove('collapsed');
    showToast(`已切换目录：${target}`);
    return;
  }
  showToast(String(sc.error || '路径无法打开'), true);
});

els.btnRefresh.addEventListener('click', () => {
  if (currentLoadOptions) {
    void loadFile(currentLoadOptions, true);
  }
});

els.btnAttachCtx.addEventListener('click', async () => {
  if (!canUpdateModelContext || !getContextSummary) return;
  try {
    const summary = getContextSummary();
    await app.updateModelContext({
      content: [{ type: 'text', text: summary }],
    });
    showToast('已将当前预览片段附加到下一条对话上下文');
  } catch (err) {
    showToast(`附加失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
});

els.btnOpenEditor.addEventListener('click', async () => {
  if (!currentPayload) return;
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane' as never,
        params: { tabType: 'fileView', uri: toFileUri(currentPayload.meta.path) },
      } as never,
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (res.isError) {
      showToast('当前视图不支持在侧边栏打开编辑器标签页', true);
    }
  } catch {
    showToast('当前宿主不支持直接打开编辑器标签页', true);
  }
});

// 注册 MCP App 宿主回调（必须在 connect() 之前注册）
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

app.ontoolinput = ({ arguments: args }) => {
  const pathArg = typeof args?.path === 'string' ? args.path : '';
  if (pathArg) {
    els.viewerRoot.innerHTML = `<div class="loading-state muted">正在打开 ${pathArg}...</div>`;
  }
};

app.ontoolresult = (result) => {
  const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
  if (sc.state) {
    currentState = sc.state as PluginState;
    renderRecentList();
  }
  if (sc.mode === 'file' && typeof sc.filePath === 'string') {
    const sheet = typeof sc.sheet === 'string' ? sc.sheet : undefined;
    void loadFile({ path: sc.filePath, sheet });
    return;
  }
  if (sc.mode === 'error' && typeof sc.error === 'string') {
    showToast(sc.error, true);
  }
  if (typeof sc.directory === 'string') {
    void browseDirectory(sc.directory);
  }
};

async function bootstrap(): Promise<void> {
  if (isSidecarMode) {
    canUpdateModelContext = false;
    try {
      const res = await callBackend('app_get_state', {});
      const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
      if (sc.state) {
        currentState = sc.state as PluginState;
        renderRecentList();
      }
      const initialFile = urlParams.get('file');
      const initialSheet = urlParams.get('sheet') || undefined;
      if (initialFile && initialFile.trim()) {
        await loadFile({ path: initialFile.trim(), sheet: initialSheet });
      } else if (currentState?.lastDirectory) {
        await browseDirectory(currentState.lastDirectory);
      }
    } catch (err) {
      showToast(`初始化失败：${err instanceof Error ? err.message : String(err)}`, true);
    }
    return;
  }

  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

  const caps = app.getHostCapabilities();
  canUpdateModelContext = Boolean(caps?.updateModelContext);

  // 初始化状态与目录（用于直接从 + 菜单打开且尚未收到 ontoolresult 的情况）
  if (!currentDirListing) {
    try {
      const res = await callBackend('app_get_state', {});
      const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
      if (sc.state) {
        currentState = sc.state as PluginState;
        renderRecentList();
        await browseDirectory(currentState.lastDirectory);
      }
    } catch {
      // 忽略初始化竞争
    }
  }
}

void bootstrap();
