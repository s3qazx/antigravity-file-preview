import type { ArchivePayload } from '../../shared/types.js';
import { formatBytes, kindIcon } from './utils.js';

export interface ArchiveCallbacks {
  onOpenEntry: (archivePath: string, entryPath: string) => void;
}

export function renderArchive(
  root: HTMLElement,
  data: ArchivePayload,
  callbacks: ArchiveCallbacks,
): () => string {
  root.innerHTML = '';

  let filterText = '';
  let hideDirs = false;

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'search-input';
  searchInput.style.width = '200px';
  searchInput.placeholder = '搜索压缩包内文件...';

  const toggleDirsBtn = document.createElement('button');
  toggleDirsBtn.className = 'btn';
  toggleDirsBtn.textContent = '仅看文件';

  left.append(searchInput, toggleDirsBtn);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const stat = document.createElement('span');
  stat.className = 'muted';
  stat.textContent = `${data.format} (${data.engine}) · ${data.totalFiles} 文件 / ${data.totalDirs} 目录 · 解压约 ${formatBytes(data.totalUncompressedSize)}`;
  right.appendChild(stat);

  toolbar.append(left, right);
  root.appendChild(toolbar);

  if (data.truncated) {
    const banner = document.createElement('div');
    banner.className = 'info-banner';
    banner.textContent = `压缩包条目较多，当前显示前 ${data.entries.length} 项（共 ${data.totalFiles + data.totalDirs} 项）。`;
    root.appendChild(banner);
  }

  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';
  root.appendChild(scroll);

  function drawTable(): void {
    scroll.innerHTML = '';
    const kw = filterText.trim().toLowerCase();
    const list = data.entries.filter((e) => {
      if (hideDirs && e.isDirectory) return false;
      if (kw && !e.path.toLowerCase().includes(kw)) return false;
      return true;
    });

    if (list.length === 0) {
      scroll.innerHTML = '<div class="empty-state muted">未找到匹配的压缩包条目</div>';
      return;
    }

    const table = document.createElement('table');
    table.className = 'data-table';

    const thead = document.createElement('thead');
    thead.innerHTML =
      '<tr><th style="width:36px;">类型</th><th>包内路径</th><th style="width:92px;text-align:right;">大小</th><th style="width:76px;text-align:center;">操作</th></tr>';
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    for (const entry of list) {
      const tr = document.createElement('tr');
      if (!entry.isDirectory) {
        tr.style.cursor = 'pointer';
        tr.addEventListener('click', () => {
          callbacks.onOpenEntry(data.meta.path, entry.path);
        });
      }

      const tdIcon = document.createElement('td');
      tdIcon.style.textAlign = 'center';
      tdIcon.textContent = kindIcon(entry.kind, entry.isDirectory);

      const tdPath = document.createElement('td');
      tdPath.textContent = entry.path;
      tdPath.title = entry.path;
      if (entry.isDirectory) {
        tdPath.style.color = 'var(--text-secondary)';
        tdPath.style.fontWeight = '600';
      }

      const tdSize = document.createElement('td');
      tdSize.className = 'num-cell';
      tdSize.textContent = entry.isDirectory ? '-' : formatBytes(entry.size);

      const tdAction = document.createElement('td');
      tdAction.style.textAlign = 'center';
      if (!entry.isDirectory) {
        const btn = document.createElement('button');
        btn.className = 'btn btn-ghost';
        btn.style.height = '22px';
        btn.style.padding = '0 8px';
        btn.style.fontSize = '11px';
        btn.textContent = '预览';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          callbacks.onOpenEntry(data.meta.path, entry.path);
        });
        tdAction.appendChild(btn);
      } else {
        tdAction.textContent = '—';
        tdAction.className = 'muted';
      }

      tr.append(tdIcon, tdPath, tdSize, tdAction);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    scroll.appendChild(table);
  }

  searchInput.addEventListener('input', () => {
    filterText = searchInput.value;
    drawTable();
  });

  toggleDirsBtn.addEventListener('click', () => {
    hideDirs = !hideDirs;
    toggleDirsBtn.className = hideDirs ? 'btn btn-primary' : 'btn';
    drawTable();
  });

  drawTable();

  return () => {
    const sample = data.entries
      .slice(0, 40)
      .map((e) => `${e.isDirectory ? '[DIR]' : '[FILE]'} ${e.path} (${e.isDirectory ? '-' : formatBytes(e.size)})`);
    return [
      `压缩包：${data.meta.path}（${data.format}，${data.totalFiles} 个文件 / ${data.totalDirs} 个目录）`,
      '',
      ...sample,
    ].join('\n');
  };
}
