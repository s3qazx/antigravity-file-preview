import DOMPurify from 'dompurify';
import type { PreviewKind } from '../../shared/types.js';

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function kindIcon(kind?: PreviewKind, isDir?: boolean): string {
  if (isDir) return '📁';
  switch (kind) {
    case 'spreadsheet': return '📊';
    case 'docx': return '📝';
    case 'pptx': return '📽️';
    case 'pdf': return '📕';
    case 'html': return '🌐';
    case 'markdown': return '📘';
    case 'json':
    case 'jsonl': return '🧩';
    case 'ipynb': return '📓';
    case 'image':
    case 'svg': return '🖼️';
    case 'audio': return '🎵';
    case 'video': return '🎬';
    case 'archive': return '🗜️';
    case 'binary': return '📦';
    default: return '📄';
  }
}

export function colLetter(index: number): string {
  let n = index;
  let s = '';
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

/** 严格清洗 HTML，禁止脚本与外部事件属性，允许 data: 图片与样式 */
export function sanitizeHtml(dirty: string, allowStyleTag = false): string {
  return DOMPurify.sanitize(dirty, {
    USE_PROFILES: { html: true, svg: true },
    ADD_TAGS: allowStyleTag ? ['style'] : [],
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'base'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
    ALLOW_DATA_ATTR: false,
  });
}

export function renderCodeLines(
  container: HTMLElement,
  text: string,
  wrap = false,
): void {
  const lines = text.split(/\r?\n/);
  const wrapDiv = document.createElement('div');
  wrapDiv.className = `code-scroll${wrap ? ' code-wrap' : ''}`;
  const table = document.createElement('table');
  table.className = 'code-table';
  const tbody = document.createElement('tbody');

  const maxDisplayLines = 5000;
  const limit = Math.min(lines.length, maxDisplayLines);
  for (let i = 0; i < limit; i++) {
    const tr = document.createElement('tr');
    const tdNum = document.createElement('td');
    tdNum.className = 'code-line-num';
    tdNum.textContent = String(i + 1);
    const tdCode = document.createElement('td');
    tdCode.className = 'code-line-text';
    tdCode.textContent = lines[i];
    tr.append(tdNum, tdCode);
    tbody.appendChild(tr);
  }
  if (lines.length > maxDisplayLines) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 2;
    td.className = 'muted';
    td.style.padding = '8px 12px';
    td.textContent = `... 已截断显示前 ${maxDisplayLines} 行（共 ${lines.length} 行）`;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }

  table.appendChild(tbody);
  wrapDiv.appendChild(table);
  container.appendChild(wrapDiv);
}
