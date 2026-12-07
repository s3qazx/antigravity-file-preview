import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';
import {
  FORMAT_CATEGORIES,
  type FormatCategoryId,
  type ListDirResult,
  type LoadFileOptions,
  type OpenWithLaunchResult,
  type OpenWithListResult,
  type OpenWithMode,
  type PluginState,
  type PreviewPayload,
  type UpdateApplyResult,
  type UpdateCheckResult,
} from '../shared/types.js';
import { renderArchive } from './renderers/archive.js';
import { renderDocx, renderHtml, renderMarkdown, renderPptx } from './renderers/documents.js';
import { renderBinary, renderImage, renderMedia, renderSvg, renderText, type ZoomableHandle } from './renderers/media.js';
import { type PdfRenderHandle, renderPdf } from './renderers/pdf.js';
import { renderSpreadsheet } from './renderers/spreadsheet.js';
import { renderIpynb, renderJson, renderJsonl } from './renderers/structured.js';
import { formatBytes, kindIcon } from './renderers/utils.js';

const app = new App({ name: 'file-preview', version: '1.4.0' }, {});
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
  btnCopyPath: document.getElementById('btn-copy-path') as HTMLButtonElement,
  btnRefresh: document.getElementById('btn-refresh') as HTMLButtonElement,
  btnAttachCtx: document.getElementById('btn-attach-ctx') as HTMLButtonElement,
  btnOpenEditor: document.getElementById('btn-open-editor') as HTMLButtonElement,
  btnSettings: document.getElementById('btn-settings') as HTMLButtonElement,
  settingsModal: document.getElementById('settings-modal') as HTMLDivElement,
  btnCloseSettings: document.getElementById('btn-close-settings') as HTMLButtonElement,
  updateVersionBadge: document.getElementById('update-version-badge') as HTMLSpanElement,
  updateChannelLabel: document.getElementById('update-channel-label') as HTMLSpanElement,
  btnCheckUpdate: document.getElementById('btn-check-update') as HTMLButtonElement,
  btnApplyUpdate: document.getElementById('btn-apply-update') as HTMLButtonElement,
  updateStatusText: document.getElementById('update-status-text') as HTMLDivElement,
  categoryList: document.getElementById('category-list') as HTMLDivElement,
  pathForm: document.getElementById('path-form') as HTMLFormElement,
  pathInput: document.getElementById('path-input') as HTMLInputElement,
  btnOpenWith: document.getElementById('btn-open-with') as HTMLButtonElement,
  openWithMenu: document.getElementById('open-with-menu') as HTMLDivElement,
  openWithMenuList: document.getElementById('open-with-menu-list') as HTMLDivElement,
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
  kind: PreviewPayload['kind'];
  /** 仅缓存轻量级文本/表格 payload；PDF/媒体类只存路径，切换时从后端缓存重读以防内存膨胀 */
  payload?: PreviewPayload;
  loadOptions: LoadFileOptions;
}

const MAX_OPEN_TABS = 12;
const STORAGE_DRAWER_WIDTH = 'fp_drawer_width';
const STORAGE_DRAWER_COLLAPSED = 'fp_drawer_collapsed';
const STORAGE_OPEN_TABS = 'fp_open_tabs';

let currentState: PluginState | null = null;
let currentDirListing: ListDirResult | null = null;
let currentPayload: PreviewPayload | null = null;
let currentLoadOptions: LoadFileOptions | null = null;
let openTabs: OpenTab[] = [];
let getContextSummary: (() => string) | null = null;
let activePdfHandle: PdfRenderHandle | null = null;
let activeZoomHandle: ZoomableHandle | null = null;
let canUpdateModelContext = false;
let toastTimer: number | null = null;
let loadRequestSeq = 0;

function samePath(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return false;
  if (/^[a-zA-Z]:[\\/]/.test(a) || /^[a-zA-Z]:[\\/]/.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function setViewerStatus(className: 'loading-state' | 'error-state', title: string, detail?: string): void {
  els.viewerRoot.innerHTML = '';
  const box = document.createElement('div');
  box.className = className;
  if (detail !== undefined) {
    const strong = document.createElement('strong');
    strong.textContent = title;
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = detail;
    box.append(strong, p);
  } else {
    box.className = `${className} muted`;
    box.textContent = title;
  }
  els.viewerRoot.appendChild(box);
}

function disposeActiveRenderer(): void {
  if (activePdfHandle) {
    activePdfHandle.dispose();
    activePdfHandle = null;
  }
  activeZoomHandle = null;
}

function saveUiPrefs(): void {
  try {
    if (els.drawer.style.width) {
      localStorage.setItem(STORAGE_DRAWER_WIDTH, els.drawer.style.width);
    }
    localStorage.setItem(
      STORAGE_DRAWER_COLLAPSED,
      els.drawer.classList.contains('collapsed') ? '1' : '0',
    );
    const persistedTabs = openTabs.map((t) => ({
      path: t.path,
      name: t.name,
      kind: t.kind,
      loadOptions: t.loadOptions,
    }));
    localStorage.setItem(STORAGE_OPEN_TABS, JSON.stringify(persistedTabs));
  } catch {
    // 隔离 iframe 中 localStorage 可能不可用，静默忽略
  }
}

function restoreUiPrefs(): void {
  try {
    const w = localStorage.getItem(STORAGE_DRAWER_WIDTH);
    if (w && /^\d+px$/.test(w)) els.drawer.style.width = w;
    if (localStorage.getItem(STORAGE_DRAWER_COLLAPSED) === '1') {
      els.drawer.classList.add('collapsed');
    }
    const rawTabs = localStorage.getItem(STORAGE_OPEN_TABS);
    if (rawTabs) {
      const parsed = JSON.parse(rawTabs) as OpenTab[];
      if (Array.isArray(parsed)) {
        openTabs = parsed
          .filter((t) => t && typeof t.path === 'string' && typeof t.name === 'string')
          .slice(0, MAX_OPEN_TABS);
        renderOpenTabs();
      }
    }
  } catch {
    // 静默忽略
  }
}

function renderEmptyHome(): void {
  disposeActiveRenderer();
  currentPayload = null;
  currentLoadOptions = null;
  getContextSummary = null;
  els.currentFilename.textContent = '文件预览器';
  els.currentFilename.title = '';
  els.currentBadge.classList.add('hidden');
  els.btnCopyPath.classList.add('hidden');
  els.btnRefresh.classList.add('hidden');
  els.btnOpenEditor.classList.add('hidden');
  els.btnAttachCtx.classList.add('hidden');
  syncOpenWithButtonState();
  els.viewerRoot.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">📂</div>
      <h2>侧边栏多格式文件预览</h2>
      <p>支持 <code>xlsx / xls / csv</code>、<code>doc / docx / rtf</code>、<code>ppt / pptx</code>、<code>pdf</code>、<code>html</code>、<code>markdown</code>、<code>json / ipynb</code>、<code>zip / 7z / rar</code>、<code>sqlite</code>、<code>epub / eml</code> 及音视频。</p>
      <p class="muted">右上角「⚙ 格式」可按需开关各分类解析器，支持多标签页与快捷键操作。</p>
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
    const isActive = samePath(currentPayload?.meta.path, tab.path);
    const tabEl = document.createElement('div');
    tabEl.className = `file-tab${isActive ? ' active' : ''}`;
    tabEl.title = tab.path;

    const iconSpan = document.createElement('span');
    iconSpan.textContent = kindIcon(tab.kind);

    const labelSpan = document.createElement('span');
    labelSpan.className = 'file-tab-label';
    labelSpan.textContent = tab.name;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'file-tab-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭标签页';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = openTabs.findIndex((t) => samePath(t.path, tab.path));
      if (idx < 0) return;
      openTabs.splice(idx, 1);
      saveUiPrefs();
      if (isActive) {
        const nextTab = openTabs[idx] ?? openTabs[idx - 1];
        if (nextTab) {
          if (nextTab.payload) {
            currentLoadOptions = nextTab.loadOptions;
            renderPayload(nextTab.payload);
          } else {
            void loadFile(nextTab.loadOptions);
          }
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
        if (tab.payload) {
          currentLoadOptions = tab.loadOptions;
          renderPayload(tab.payload);
        } else {
          void loadFile(tab.loadOptions);
        }
      }
    });
    els.openTabsBar.appendChild(tabEl);
  }
}

function isHeavyPayload(payload: PreviewPayload): boolean {
  return payload.kind === 'pdf' || payload.kind === 'video' || payload.kind === 'audio' || payload.kind === 'image';
}

function upsertOpenTab(payload: PreviewPayload, loadOptions: LoadFileOptions): void {
  const idx = openTabs.findIndex((t) => samePath(t.path, payload.meta.path));
  const entry: OpenTab = {
    path: payload.meta.path,
    name: payload.meta.name,
    kind: payload.kind,
    payload: isHeavyPayload(payload) ? undefined : payload,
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
  saveUiPrefs();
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
    btn.className = `file-item${samePath(currentPayload?.meta.path, item.path) ? ' active' : ''}`;
    btn.title = item.path;
    const iconEl = document.createElement('span');
    iconEl.className = 'file-item-icon';
    iconEl.textContent = kindIcon(item.kind);
    const nameEl = document.createElement('span');
    nameEl.className = 'file-item-name';
    nameEl.textContent = item.name;
    const metaEl = document.createElement('span');
    metaEl.className = 'file-item-meta';
    metaEl.textContent = item.ext || item.kind;
    btn.append(iconEl, nameEl, metaEl);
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

interface ArchiveContext {
  archivePath: string;
  archiveName: string;
  entryPath: string;
}

function renderPayload(payload: PreviewPayload, archiveCtx?: ArchiveContext): void {
  disposeActiveRenderer();
  currentPayload = payload;
  els.currentFilename.textContent = payload.meta.name;
  els.currentFilename.title = payload.meta.path;
  els.currentBadge.textContent = (payload.meta.ext.replace(/^\./, '') || payload.kind).toUpperCase();
  els.currentBadge.classList.remove('hidden');
  els.pathInput.value = payload.meta.path;
  syncOpenWithButtonState();
  els.btnCopyPath.classList.remove('hidden');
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
    case 'pdf': {
      activePdfHandle = renderPdf(els.viewerRoot, payload);
      getContextSummary = activePdfHandle.getSummary;
      break;
    }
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
    case 'image': {
      activeZoomHandle = renderImage(els.viewerRoot, payload);
      getContextSummary = activeZoomHandle.getSummary;
      break;
    }
    case 'svg':
      getContextSummary = renderSvg(els.viewerRoot, payload);
      break;
    case 'audio':
    case 'video':
      getContextSummary = renderMedia(els.viewerRoot, payload);
      break;
    case 'archive':
      getContextSummary = renderArchive(els.viewerRoot, payload, {
        onOpenEntry: (archivePath, entryPath) => {
          void loadArchiveEntry(archivePath, entryPath);
        },
      });
      break;
    case 'text':
      getContextSummary = renderText(els.viewerRoot, payload);
      break;
    case 'binary':
      getContextSummary = renderBinary(els.viewerRoot, payload);
      break;
  }

  // 若当前正在预览压缩包内部文件，在顶部插入返回压缩包的快捷导航栏
  if (archiveCtx) {
    const bar = document.createElement('div');
    bar.className = 'sub-toolbar';
    bar.style.background = 'var(--bg-info)';
    const left = document.createElement('div');
    left.className = 'sub-toolbar-group';
    const backBtn = document.createElement('button');
    backBtn.className = 'btn btn-primary';
    backBtn.textContent = `← 返回 ${archiveCtx.archiveName}`;
    backBtn.addEventListener('click', () => {
      void loadFile({ path: archiveCtx.archivePath });
    });
    const label = document.createElement('span');
    label.style.fontSize = '12px';
    label.style.color = 'var(--text-info)';
    label.textContent = `📦 ${archiveCtx.entryPath}`;
    left.append(backBtn, label);
    bar.appendChild(left);
    els.viewerRoot.prepend(bar);
  }

  // 窄屏下打开文件自动折叠目录抽屉，给预览区留足空间
  if (window.innerWidth < 720) {
    els.drawer.classList.add('collapsed');
  }
  if (!archiveCtx) {
    upsertOpenTab(payload, currentLoadOptions ?? { path: payload.meta.path });
  }
  renderDirListing();
  renderRecentList();
}

async function loadArchiveEntry(archivePath: string, entryPath: string): Promise<void> {
  const seq = ++loadRequestSeq;
  setViewerStatus('loading-state', `正在从压缩包提取 ${entryPath}...`);
  try {
    const res = await callBackend('app_load_archive_entry', { archivePath, entryPath });
    if (seq !== loadRequestSeq) return;
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      if (typeof sc.disabledCategoryId === 'string') {
        renderDisabledCategoryState(
          sc.disabledCategoryId as FormatCategoryId,
          String(sc.disabledCategoryLabel || sc.disabledCategoryId),
          () => void loadArchiveEntry(archivePath, entryPath),
        );
        return;
      }
      const errMsg = String(sc.error || '提取压缩包条目失败');
      setViewerStatus('error-state', '无法预览包内文件', errMsg);
      showToast(errMsg, true);
      return;
    }
    const payload = sc.payload as PreviewPayload;
    const archiveCtx = sc.archiveContext as ArchiveContext | undefined;
    currentLoadOptions = { path: payload.meta.path };
    renderPayload(payload, archiveCtx);
  } catch (err) {
    if (seq !== loadRequestSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    setViewerStatus('error-state', '提取异常', msg);
    showToast(msg, true);
  }
}

function renderCategorySettings(): void {
  els.categoryList.innerHTML = '';
  const enabledMap = currentState?.enabledCategories;

  for (const cat of FORMAT_CATEGORIES) {
    const isEnabled = enabledMap ? enabledMap[cat.id] !== false : cat.defaultEnabled;
    const row = document.createElement('div');
    row.className = 'category-row';

    const info = document.createElement('div');
    info.className = 'category-info';
    info.innerHTML = `<div class="category-title">${cat.label}</div><div class="muted" style="font-size:11px;">${cat.description}</div><div class="category-exts">${cat.extensions.join(' ')}</div>`;

    const label = document.createElement('label');
    label.className = 'toggle-switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = isEnabled;
    const slider = document.createElement('span');
    slider.className = 'toggle-slider';

    input.addEventListener('change', async () => {
      const nextVal = input.checked;
      try {
        const res = await callBackend('app_set_category', {
          categoryId: cat.id,
          enabled: nextVal,
        });
        const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
        if (!res.isError && sc.state) {
          currentState = sc.state as PluginState;
          showToast(`${cat.label}：已${nextVal ? '开启' : '关闭'}`);
        } else {
          input.checked = !nextVal;
          showToast(String(sc.error || '更新失败'), true);
        }
      } catch {
        input.checked = !nextVal;
      }
    });

    label.append(input, slider);
    row.append(info, label);
    els.categoryList.appendChild(row);
  }
}

function renderDisabledCategoryState(
  categoryId: FormatCategoryId,
  categoryLabel: string,
  retryAction: () => void,
): void {
  disposeActiveRenderer();
  els.viewerRoot.innerHTML = '';
  const box = document.createElement('div');
  box.className = 'empty-state';
  const icon = document.createElement('div');
  icon.className = 'empty-icon';
  icon.textContent = '🔒';
  const heading = document.createElement('h3');
  heading.textContent = `格式分类「${categoryLabel}」已关闭`;
  const desc = document.createElement('p');
  desc.className = 'muted';
  desc.textContent = '按需加载策略下，已关闭分类的解析器不会被加载。';
  const btn = document.createElement('button');
  btn.className = 'btn btn-primary';
  btn.textContent = `开启「${categoryLabel}」并立即预览`;
  btn.addEventListener('click', async () => {
    const res = await callBackend('app_set_category', { categoryId, enabled: true });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (!res.isError && sc.state) {
      currentState = sc.state as PluginState;
      showToast(`已开启「${categoryLabel}」`);
      retryAction();
    }
  });
  box.append(icon, heading, desc, btn);
  els.viewerRoot.appendChild(box);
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
    const existing = openTabs.find((t) => samePath(t.path, options.path));
    if (existing?.payload) {
      loadRequestSeq++;
      currentLoadOptions = existing.loadOptions;
      renderPayload(existing.payload);
      return;
    }
  }

  const seq = ++loadRequestSeq;
  setViewerStatus('loading-state', '正在解析文件...');

  try {
    const res = await callBackend(
      'app_load_file',
      options as unknown as Record<string, unknown>,
    );
    if (seq !== loadRequestSeq) return;
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      if (typeof sc.disabledCategoryId === 'string') {
        renderDisabledCategoryState(
          sc.disabledCategoryId as FormatCategoryId,
          String(sc.disabledCategoryLabel || sc.disabledCategoryId),
          () => void loadFile(options, true),
        );
        return;
      }
      const errMsg = String(sc.error || '文件加载失败');
      setViewerStatus('error-state', '无法预览', errMsg);
      showToast(errMsg, true);
      return;
    }
    if (sc.state) {
      currentState = sc.state as PluginState;
    }
    currentLoadOptions = options;
    const payload = sc.payload as PreviewPayload;
    renderPayload(payload);
    if (!currentDirListing || !samePath(currentDirListing.directory, payload.meta.dir)) {
      void browseDirectory(payload.meta.dir);
    }
  } catch (err) {
    if (seq !== loadRequestSeq) return;
    const msg = err instanceof Error ? err.message : String(err);
    setViewerStatus('error-state', '加载异常', msg);
    showToast(msg, true);
  }
}

function toFileUri(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const encoded = normalized
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

// 绑定 UI 事件
els.btnToggleDrawer.addEventListener('click', () => {
  els.drawer.classList.toggle('collapsed');
  saveUiPrefs();
});

els.btnCopyPath.addEventListener('click', async () => {
  if (!currentPayload) return;
  try {
    await navigator.clipboard.writeText(currentPayload.meta.path);
    showToast('已复制文件路径到剪贴板');
  } catch {
    showToast(`路径：${currentPayload.meta.path}`);
  }
});

els.btnSettings.addEventListener('click', () => {
  renderCategorySettings();
  els.settingsModal.classList.remove('hidden');
});

els.btnCloseSettings.addEventListener('click', () => {
  els.settingsModal.classList.add('hidden');
});

let pendingUpdateVersion: string | undefined;

els.btnCheckUpdate.addEventListener('click', async () => {
  els.btnCheckUpdate.disabled = true;
  els.btnApplyUpdate.classList.add('hidden');
  pendingUpdateVersion = undefined;
  els.updateStatusText.textContent = '正在向 GitHub 查询最新版本...';
  try {
    const res = await callBackend('app_check_update', { force: true });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      els.updateStatusText.textContent = `检查失败：${String(sc.error || '网络异常')}`;
      return;
    }
    const info = sc as unknown as UpdateCheckResult;
    els.updateVersionBadge.textContent = `v${info.currentVersion}`;
    const channelText =
      info.channel === 'git'
        ? 'Git 通道'
        : info.channel === 'zip'
          ? 'ZIP 通道'
          : '开发目录（只读）';
    els.updateChannelLabel.textContent = channelText;

    if (info.hasUpdate && info.latestVersion) {
      if (info.canAutoUpdate) {
        pendingUpdateVersion = info.latestVersion;
        els.updateStatusText.textContent = `发现新版本 v${info.latestVersion}（当前 v${info.currentVersion}），点击右侧按钮即可安全备份并一键升级。`;
        els.btnApplyUpdate.textContent = `一键升级到 v${info.latestVersion}`;
        els.btnApplyUpdate.classList.remove('hidden');
      } else {
        els.updateStatusText.textContent = `发现新版本 v${info.latestVersion}。${info.reason || ''}`;
      }
    } else {
      els.updateStatusText.textContent = `已是最新版本（v${info.currentVersion}）。`;
    }
  } catch (err) {
    els.updateStatusText.textContent = `检查异常：${err instanceof Error ? err.message : String(err)}`;
  } finally {
    els.btnCheckUpdate.disabled = false;
  }
});

els.btnApplyUpdate.addEventListener('click', async () => {
  els.btnApplyUpdate.disabled = true;
  els.btnCheckUpdate.disabled = true;
  els.updateStatusText.textContent = '正在校验并备份当前版本，下载安全更新包...';
  try {
    const res = await callBackend('app_apply_update', {
      expectedVersion: pendingUpdateVersion,
    });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      const msg = String(sc.error || '升级失败');
      els.updateStatusText.textContent = `升级失败：${msg}`;
      showToast(msg, true);
      return;
    }
    const result = sc as unknown as UpdateApplyResult;
    els.updateVersionBadge.textContent = `v${result.newVersion}`;
    els.btnApplyUpdate.classList.add('hidden');
    els.updateStatusText.textContent = result.message;
    showToast(`升级成功：v${result.previousVersion} → v${result.newVersion}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    els.updateStatusText.textContent = `升级异常：${msg}`;
    showToast(msg, true);
  } finally {
    els.btnApplyUpdate.disabled = false;
    els.btnCheckUpdate.disabled = false;
  }
});

els.settingsModal.addEventListener('click', (e) => {
  if (e.target === els.settingsModal) {
    els.settingsModal.classList.add('hidden');
  }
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
  saveUiPrefs();
};
els.drawerResizer.addEventListener('pointerup', stopDrawerDrag);
els.drawerResizer.addEventListener('pointercancel', stopDrawerDrag);
els.drawerResizer.addEventListener('dblclick', () => {
  els.drawer.style.width = '250px';
  saveUiPrefs();
});

// 全局快捷键（Esc 关弹窗、Ctrl+B 切换文件栏、Ctrl+0 复位缩放、+/−/Ctrl+滚轮缩放、←/→/PageUp/PageDown 翻页）
window.addEventListener('keydown', (e) => {
  const tag = (e.target as HTMLElement | null)?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA';

  if (e.key === 'Escape' && !els.settingsModal.classList.contains('hidden')) {
    els.settingsModal.classList.add('hidden');
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    els.drawer.classList.toggle('collapsed');
    saveUiPrefs();
    return;
  }
  if (inInput) return;

  const zoomTarget = activePdfHandle ?? activeZoomHandle;
  if (zoomTarget) {
    if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      zoomTarget.resetZoom();
      return;
    }
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomTarget.zoomBy(0.2);
      return;
    }
    if (e.key === '-') {
      e.preventDefault();
      zoomTarget.zoomBy(-0.2);
      return;
    }
  }

  if (activePdfHandle) {
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      activePdfHandle.navigate(-1);
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      activePdfHandle.navigate(1);
    }
  }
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

// 使用外部应用打开（打开方式下拉菜单，遵循 Modern Web Guidance Popover + Anchor Positioning + Focusgroup 回退模式）
const OPEN_WITH_CACHE_TTL_MS = 30_000;
const openWithCache = new Map<string, { expiresAt: number; data: OpenWithListResult }>();
const supportsPopover = 'popover' in HTMLElement.prototype;
const supportsInvoker = 'commandForElement' in HTMLButtonElement.prototype;
const supportsFocusGroup = 'focusGroup' in HTMLElement.prototype;
const supportsAnchorArea =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('position-area: block-end');
const supportsToggleSource = typeof ToggleEvent !== 'undefined' && 'source' in ToggleEvent.prototype;
const needsManualMenuPosition = !supportsAnchorArea || (!supportsInvoker && !supportsToggleSource);

let openWithRequestSeq = 0;
let enterOpenWithOnOpen = false;
let pointerOpeningMenu = false;

function getActiveOpenWithPath(): string {
  const inputVal = els.pathInput.value.trim().replace(/^["']|["']$/g, '');
  if (inputVal && !/^[a-zA-Z]:\\?$/.test(inputVal)) {
    return inputVal;
  }
  return currentPayload?.meta.path ?? '';
}

function syncOpenWithButtonState(): void {
  const targetPath = getActiveOpenWithPath();
  els.btnOpenWith.disabled = !targetPath;
  els.btnOpenWith.title = targetPath
    ? `选择本机应用打开：${targetPath}`
    : '请先打开或输入一个本地文件路径';
}

function isOpenWithMenuOpen(): boolean {
  if (supportsPopover) {
    try {
      return els.openWithMenu.matches(':popover-open');
    } catch {
      return false;
    }
  }
  return els.openWithMenu.classList.contains('open-fallback');
}

function closeOpenWithMenu(): void {
  if (supportsPopover) {
    if (isOpenWithMenuOpen()) {
      els.openWithMenu.hidePopover();
    }
  } else {
    els.openWithMenu.classList.remove('open-fallback');
    els.btnOpenWith.setAttribute('aria-expanded', 'false');
  }
}

function positionOpenWithMenuFallback(): void {
  if (!needsManualMenuPosition) return;
  const triggerRect = els.btnOpenWith.getBoundingClientRect();
  const menu = els.openWithMenu;
  menu.style.position = 'fixed';
  menu.style.inset = 'auto';
  menu.style.margin = '0';

  const menuRect = menu.getBoundingClientRect();
  const margin = 8;
  const width = menuRect.width || 240;
  const height = menuRect.height || 180;

  let left = triggerRect.right - width;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));

  let top = triggerRect.bottom + 4;
  if (top + height > window.innerHeight - margin && triggerRect.top - height - 4 >= margin) {
    top = triggerRect.top - height - 4;
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function getEnabledMenuItems(): HTMLButtonElement[] {
  return Array.from(els.openWithMenuList.querySelectorAll<HTMLButtonElement>('button.open-with-item')).filter(
    (btn) => !btn.disabled,
  );
}

function focusFirstMenuItem(): void {
  const first = getEnabledMenuItems()[0];
  if (first) first.focus({ preventScroll: true });
}

function getAppGlyph(name: string, exeName: string): { text: string; isEmoji: boolean } {
  const key = `${name} ${exeName}`.toLowerCase();
  if (key.includes('chrome') || key.includes('edge') || key.includes('firefox') || key.includes('quark')) {
    return { text: '🌐', isEmoji: true };
  }
  if (key.includes('code') || key.includes('antigravity') || key.includes('cursor') || key.includes('idea')) {
    return { text: '💻', isEmoji: true };
  }
  if (key.includes('wps') || key.includes('excel') || key.includes('word') || key.includes('powerpnt') || key.includes('tencentdocs')) {
    return { text: '📄', isEmoji: true };
  }
  if (key.includes('sumatra') || key.includes('acrobat') || key.includes('pdf')) {
    return { text: '📕', isEmoji: true };
  }
  if (key.includes('obsidian') || key.includes('typora') || key.includes('notepad')) {
    return { text: '📝', isEmoji: true };
  }
  if (key.includes('image') || key.includes('photo') || key.includes('paint')) {
    return { text: '🖼', isEmoji: true };
  }
  const initial = (name.trim()[0] || exeName[0] || 'A').toUpperCase();
  return { text: initial, isEmoji: false };
}

async function triggerOpenWithAction(
  filePath: string,
  mode: OpenWithMode,
  appId?: string,
  label?: string,
): Promise<void> {
  closeOpenWithMenu();
  try {
    const res = await callBackend('app_open_with', { path: filePath, mode, appId });
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      showToast(String(sc.error || '打开外部应用失败'), true);
      return;
    }
    const result = sc as unknown as OpenWithLaunchResult;
    if (mode === 'picker') {
      showToast('已呼出系统「打开方式」选择窗口');
    } else if (mode === 'reveal') {
      showToast(`已定位文件：${result.filePath}`);
    } else {
      showToast(`已调用 ${label || result.appName} 打开文件`);
    }
  } catch (err) {
    showToast(`打开失败：${err instanceof Error ? err.message : String(err)}`, true);
  }
}

function createMenuItem(opts: {
  icon: string;
  iconDataUri?: string;
  iconIsBadge?: boolean;
  label: string;
  hint?: string;
  tag?: string;
  disabled?: boolean;
  title?: string;
  onSelect: () => void;
}): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'open-with-item';
  if (!supportsFocusGroup) {
    btn.setAttribute('role', 'menuitem');
  }
  if (opts.disabled) btn.disabled = true;
  if (opts.title) btn.title = opts.title;

  const iconEl = document.createElement('span');
  iconEl.setAttribute('aria-hidden', 'true');
  if (opts.iconDataUri && opts.iconDataUri.startsWith('data:image/png;base64,')) {
    iconEl.className = 'open-with-item-icon';
    const img = document.createElement('img');
    img.className = 'open-with-item-img';
    img.src = opts.iconDataUri;
    img.width = 16;
    img.height = 16;
    img.alt = '';
    img.addEventListener('error', () => {
      iconEl.innerHTML = '';
      iconEl.className = `open-with-item-icon${opts.iconIsBadge ? ' badge-glyph' : ''}`;
      iconEl.textContent = opts.icon;
    });
    iconEl.appendChild(img);
  } else {
    iconEl.className = `open-with-item-icon${opts.iconIsBadge ? ' badge-glyph' : ''}`;
    iconEl.textContent = opts.icon;
  }

  const labelEl = document.createElement('span');
  labelEl.className = 'open-with-item-label';
  labelEl.textContent = opts.label;

  btn.append(iconEl, labelEl);

  if (opts.tag) {
    const tagEl = document.createElement('span');
    tagEl.className = 'open-with-item-tag';
    tagEl.textContent = opts.tag;
    btn.appendChild(tagEl);
  } else if (opts.hint) {
    const hintEl = document.createElement('span');
    hintEl.className = 'open-with-item-hint';
    hintEl.setAttribute('aria-hidden', 'true');
    hintEl.textContent = opts.hint;
    btn.appendChild(hintEl);
  }

  btn.addEventListener('pointermove', () => {
    if (!btn.disabled && document.activeElement !== btn) {
      btn.focus({ preventScroll: true });
    }
  });

  btn.addEventListener('click', () => {
    if (!btn.disabled) {
      opts.onSelect();
    }
  });

  return btn;
}

function renderOpenWithMenuData(data: OpenWithListResult, shouldFocusFirst: boolean): void {
  const list = els.openWithMenuList;
  list.innerHTML = '';

  const header = document.createElement('div');
  header.className = 'open-with-header';
  header.textContent = `选择应用打开 · ${data.fileName}`;
  header.title = data.filePath;
  list.appendChild(header);

  // 1. 系统默认应用
  list.appendChild(
    createMenuItem({
      icon: '🚀',
      iconDataUri: data.defaultBlockedReason ? undefined : data.defaultAppIcon,
      label: '系统默认应用',
      hint: data.defaultBlockedReason ? '已拦截' : data.defaultAppName,
      disabled: Boolean(data.defaultBlockedReason),
      title: data.defaultBlockedReason || (data.defaultAppName ? `使用系统默认应用（${data.defaultAppName}）打开` : '使用系统默认应用打开'),
      onSelect: () => {
        void triggerOpenWithAction(data.filePath, 'default', undefined, data.defaultAppName || '系统默认应用');
      },
    }),
  );

  // 2. 本机已检测关联应用
  if (data.apps.length > 0) {
    const sep1 = document.createElement('hr');
    sep1.className = 'open-with-sep';
    list.appendChild(sep1);

    const sec = document.createElement('div');
    sec.className = 'open-with-section-label';
    sec.textContent = `已检测到 ${data.apps.length} 个可用应用`;
    list.appendChild(sec);

    for (const item of data.apps) {
      const glyph = getAppGlyph(item.name, item.exeName);
      list.appendChild(
        createMenuItem({
          icon: glyph.text,
          iconDataUri: item.iconDataUri,
          iconIsBadge: !glyph.isEmoji,
          label: item.name,
          tag: item.isDefault ? '默认' : undefined,
          hint: item.isDefault ? undefined : item.exeName,
          title: `使用 ${item.name} (${item.exeName}) 打开`,
          onSelect: () => {
            void triggerOpenWithAction(data.filePath, 'app', item.id, item.name);
          },
        }),
      );
    }
  }

  // 3. 系统弹窗与文件管理器定位
  const sep2 = document.createElement('hr');
  sep2.className = 'open-with-sep';
  list.appendChild(sep2);

  if (data.supportsPicker) {
    list.appendChild(
      createMenuItem({
        icon: '🪟',
        label: '选择其他应用...',
        hint: '系统弹窗',
        title: '呼出 Windows 系统「打开方式」选择器（支持全部已安装应用及商店应用）',
        onSelect: () => {
          void triggerOpenWithAction(data.filePath, 'picker');
        },
      }),
    );
  }

  list.appendChild(
    createMenuItem({
      icon: '📁',
      label: data.revealLabel,
      title: `${data.revealLabel}并选中该文件`,
      onSelect: () => {
        void triggerOpenWithAction(data.filePath, 'reveal');
      },
    }),
  );

  positionOpenWithMenuFallback();
  if (shouldFocusFirst) {
    focusFirstMenuItem();
  }
}

async function populateOpenWithMenu(shouldFocusFirst: boolean): Promise<void> {
  const targetPath = getActiveOpenWithPath();
  if (!targetPath) {
    els.openWithMenuList.innerHTML = '<div class="open-with-status muted">请先打开或输入一个本地文件路径</div>';
    positionOpenWithMenuFallback();
    return;
  }

  const cacheKey = targetPath.toLowerCase();
  const cached = openWithCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    renderOpenWithMenuData(cached.data, shouldFocusFirst);
    return;
  }

  const seq = ++openWithRequestSeq;
  els.openWithMenuList.innerHTML = '<div class="open-with-status muted">正在检测本机可用应用...</div>';
  positionOpenWithMenuFallback();

  try {
    const res = await callBackend('app_list_open_apps', { path: targetPath });
    if (seq !== openWithRequestSeq || !isOpenWithMenuOpen()) return;
    const sc = (res.structuredContent ?? {}) as Record<string, unknown>;
    if (res.isError || sc.error) {
      els.openWithMenuList.innerHTML = '';
      const errBox = document.createElement('div');
      errBox.className = 'open-with-status muted';
      errBox.textContent = String(sc.error || '无法检测可用应用');
      els.openWithMenuList.appendChild(errBox);
      positionOpenWithMenuFallback();
      return;
    }
    const data = sc as unknown as OpenWithListResult;
    openWithCache.set(cacheKey, { expiresAt: Date.now() + OPEN_WITH_CACHE_TTL_MS, data });
    renderOpenWithMenuData(data, shouldFocusFirst);
  } catch (err) {
    if (seq !== openWithRequestSeq || !isOpenWithMenuOpen()) return;
    els.openWithMenuList.innerHTML = '';
    const errBox = document.createElement('div');
    errBox.className = 'open-with-status muted';
    errBox.textContent = `检测失败：${err instanceof Error ? err.message : String(err)}`;
    els.openWithMenuList.appendChild(errBox);
    positionOpenWithMenuFallback();
  }
}

if (!supportsFocusGroup) {
  els.openWithMenuList.setAttribute('role', 'menu');
  els.openWithMenuList.addEventListener('keydown', (e) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = getEnabledMenuItems();
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : current < 0
            ? 0
            : (current + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length;
    e.preventDefault();
    items[next].focus({ preventScroll: true });
  });
}

els.openWithMenuList.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    closeOpenWithMenu();
  }
});

els.btnOpenWith.addEventListener('pointerdown', () => {
  pointerOpeningMenu = true;
});

els.btnOpenWith.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (!isOpenWithMenuOpen()) {
      enterOpenWithOnOpen = true;
      pointerOpeningMenu = false;
      els.btnOpenWith.click();
    } else {
      focusFirstMenuItem();
    }
  } else if (e.key === 'Enter' || e.key === ' ') {
    enterOpenWithOnOpen = true;
    pointerOpeningMenu = false;
  }
});

if (!supportsInvoker) {
  els.btnOpenWith.addEventListener('click', () => {
    if (els.btnOpenWith.disabled) return;
    if (supportsPopover) {
      if (isOpenWithMenuOpen()) {
        els.openWithMenu.hidePopover();
      } else {
        try {
          (els.openWithMenu as HTMLElement & { showPopover: (opts?: { source?: HTMLElement }) => void }).showPopover({
            source: els.btnOpenWith,
          });
        } catch {
          els.openWithMenu.showPopover();
        }
      }
    } else {
      const opening = !els.openWithMenu.classList.contains('open-fallback');
      els.openWithMenu.classList.toggle('open-fallback', opening);
      els.btnOpenWith.setAttribute('aria-expanded', String(opening));
      if (opening) {
        const shouldEnter = enterOpenWithOnOpen && !pointerOpeningMenu;
        enterOpenWithOnOpen = false;
        pointerOpeningMenu = false;
        void populateOpenWithMenu(shouldEnter);
      }
    }
  });
}

if (supportsPopover) {
  els.openWithMenu.addEventListener('toggle', (event) => {
    const newState = (event as ToggleEvent).newState;
    const isOpen = newState === 'open';
    els.btnOpenWith.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) {
      const shouldEnter = enterOpenWithOnOpen && !pointerOpeningMenu;
      enterOpenWithOnOpen = false;
      pointerOpeningMenu = false;
      positionOpenWithMenuFallback();
      void populateOpenWithMenu(shouldEnter);
    } else {
      enterOpenWithOnOpen = false;
      pointerOpeningMenu = false;
    }
  });
}

window.addEventListener('resize', () => {
  if (isOpenWithMenuOpen()) {
    positionOpenWithMenuFallback();
  }
});

els.pathInput.addEventListener('input', () => {
  syncOpenWithButtonState();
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
    setViewerStatus('loading-state', `正在打开 ${pathArg}...`);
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
  restoreUiPrefs();
  syncOpenWithButtonState();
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
