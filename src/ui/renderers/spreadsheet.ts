import type { LoadFileOptions, SpreadsheetPayload } from '../../shared/types.js';
import { colLetter } from './utils.js';

export interface SpreadsheetCallbacks {
  onQueryChange: (patch: Partial<LoadFileOptions>) => void;
}

export function renderSpreadsheet(
  root: HTMLElement,
  data: SpreadsheetPayload,
  callbacks: SpreadsheetCallbacks,
): () => string {
  root.innerHTML = '';

  // 1. Sheet 标签栏
  if (data.sheets.length > 0) {
    const tabs = document.createElement('div');
    tabs.className = 'sheet-tabs';
    for (const s of data.sheets) {
      const btn = document.createElement('button');
      btn.className = `sheet-tab${s.name === data.activeSheet ? ' active' : ''}`;
      btn.textContent = `${s.name} (${Math.max(0, s.rowCount - 1)}×${s.colCount})`;
      btn.addEventListener('click', () => {
        if (s.name !== data.activeSheet) {
          callbacks.onQueryChange({
            sheet: s.name,
            page: 1,
            sortCol: null,
            sortDir: null,
          });
        }
      });
      tabs.appendChild(btn);
    }
    root.appendChild(tabs);
  }

  // 2. 工具栏（搜索、统计、分页）
  const totalPages = Math.max(1, Math.ceil(data.filteredRows / data.pageSize));
  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const leftGroup = document.createElement('div');
  leftGroup.className = 'sub-toolbar-group';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'search-input';
  searchInput.style.width = '180px';
  searchInput.placeholder = '搜索当前工作表...';
  searchInput.value = data.search;

  const searchBtn = document.createElement('button');
  searchBtn.className = 'btn';
  searchBtn.textContent = '筛选';
  const triggerSearch = () => {
    callbacks.onQueryChange({ search: searchInput.value.trim(), page: 1 });
  };
  searchBtn.addEventListener('click', triggerSearch);
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') triggerSearch();
  });

  leftGroup.append(searchInput, searchBtn);
  if (data.search) {
    const clearBtn = document.createElement('button');
    clearBtn.className = 'btn btn-ghost';
    clearBtn.textContent = '清除';
    clearBtn.addEventListener('click', () => {
      callbacks.onQueryChange({ search: '', page: 1 });
    });
    leftGroup.appendChild(clearBtn);
  }

  const statSpan = document.createElement('span');
  statSpan.className = 'muted';
  statSpan.textContent = data.search
    ? `命中 ${data.filteredRows} / ${data.totalRows} 行 · ${data.totalCols} 列`
    : `共 ${data.totalRows} 行 · ${data.totalCols} 列`;
  leftGroup.appendChild(statSpan);

  const rightGroup = document.createElement('div');
  rightGroup.className = 'sub-toolbar-group';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'btn';
  prevBtn.textContent = '上一页';
  prevBtn.disabled = data.page <= 1;
  prevBtn.addEventListener('click', () =>
    callbacks.onQueryChange({ page: Math.max(1, data.page - 1) }),
  );

  const pageLabel = document.createElement('span');
  pageLabel.className = 'muted';
  pageLabel.textContent = `${data.page} / ${totalPages}`;

  const nextBtn = document.createElement('button');
  nextBtn.className = 'btn';
  nextBtn.textContent = '下一页';
  nextBtn.disabled = data.page >= totalPages;
  nextBtn.addEventListener('click', () =>
    callbacks.onQueryChange({ page: Math.min(totalPages, data.page + 1) }),
  );

  rightGroup.append(prevBtn, pageLabel, nextBtn);
  toolbar.append(leftGroup, rightGroup);
  root.appendChild(toolbar);

  // 3. 公式/单元格检查栏
  const formulaBar = document.createElement('div');
  formulaBar.className = 'formula-bar';
  const refSpan = document.createElement('span');
  refSpan.className = 'formula-ref';
  refSpan.textContent = 'CELL';
  const valSpan = document.createElement('span');
  valSpan.className = 'formula-val muted';
  valSpan.textContent = '点击任意单元格查看完整内容与公式';
  formulaBar.append(refSpan, valSpan);
  root.appendChild(formulaBar);

  // 4. 表格主体
  const scroll = document.createElement('div');
  scroll.className = 'table-scroll';

  if (data.headers.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state muted';
    empty.textContent = '当前工作表为空';
    scroll.appendChild(empty);
    root.appendChild(scroll);
    return () => `空工作表：${data.activeSheet}`;
  }

  // 构建合并单元格查找表
  const mergeStart = new Map<string, { rowSpan: number; colSpan: number }>();
  const mergeSkip = new Set<string>();
  for (const m of data.merges) {
    const rowSpan = m.e.r - m.s.r + 1;
    const colSpan = m.e.c - m.s.c + 1;
    mergeStart.set(`${m.s.r}:${m.s.c}`, { rowSpan, colSpan });
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (r === m.s.r && c === m.s.c) continue;
        mergeSkip.add(`${r}:${c}`);
      }
    }
  }

  const table = document.createElement('table');
  table.className = 'data-table';

  const thead = document.createElement('thead');
  const headTr = document.createElement('tr');
  const cornerTh = document.createElement('th');
  cornerTh.className = 'row-num';
  cornerTh.textContent = '#';
  headTr.appendChild(cornerTh);

  data.headers.forEach((h, idx) => {
    const th = document.createElement('th');
    let indicator = '';
    if (data.sortCol === idx) {
      indicator = data.sortDir === 'asc' ? ' ▲' : ' ▼';
    }
    th.textContent = `${h}${indicator}`;
    th.title = `列 ${colLetter(idx)}（点击排序）`;
    th.addEventListener('click', () => {
      let nextDir: 'asc' | 'desc' | null = 'asc';
      let nextCol: number | null = idx;
      if (data.sortCol === idx && data.sortDir === 'asc') {
        nextDir = 'desc';
      } else if (data.sortCol === idx && data.sortDir === 'desc') {
        nextDir = null;
        nextCol = null;
      }
      callbacks.onQueryChange({ sortCol: nextCol, sortDir: nextDir, page: 1 });
    });
    headTr.appendChild(th);
  });
  thead.appendChild(headTr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  let selectedTd: HTMLElement | null = null;
  const rowOffset = (data.page - 1) * data.pageSize;

  data.rows.forEach((row, rIdx) => {
    const tr = document.createElement('tr');
    const numTd = document.createElement('td');
    numTd.className = 'row-num';
    numTd.textContent = String(rowOffset + rIdx + 2);
    tr.appendChild(numTd);

    for (let cIdx = 0; cIdx < data.headers.length; cIdx++) {
      const key = `${rIdx}:${cIdx}`;
      if (mergeSkip.has(key)) continue;

      const cell = row[cIdx] ?? { v: '' };
      const td = document.createElement('td');
      const span = mergeStart.get(key);
      if (span) {
        if (span.rowSpan > 1) td.rowSpan = span.rowSpan;
        if (span.colSpan > 1) td.colSpan = span.colSpan;
      }

      td.textContent = cell.v;
      td.title = cell.f ? `${cell.v}\n公式: ${cell.f}` : cell.v;
      if (cell.t === 'n') td.classList.add('num-cell');

      td.addEventListener('click', () => {
        if (selectedTd) selectedTd.classList.remove('selected-cell');
        selectedTd = td;
        td.classList.add('selected-cell');
        refSpan.textContent = `${colLetter(cIdx)}${rowOffset + rIdx + 2}`;
        valSpan.className = 'formula-val';
        valSpan.textContent = cell.f ? `${cell.v}   [公式: ${cell.f}]` : cell.v || '(空)';
      });

      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  scroll.appendChild(table);
  root.appendChild(scroll);

  // 返回供“附加到对话上下文”使用的 Markdown 表格摘要
  return () => {
    const sampleRows = data.rows.slice(0, 30);
    const headerLine = `| ${data.headers.join(' | ')} |`;
    const sepLine = `| ${data.headers.map(() => '---').join(' | ')} |`;
    const bodyLines = sampleRows.map(
      (r) => `| ${r.map((c) => c.v.replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ')} |`,
    );
    return [
      `文件：${data.meta.path}`,
      `工作表：${data.activeSheet}（第 ${data.page}/${totalPages} 页，共 ${data.totalRows} 行 × ${data.totalCols} 列${data.search ? `，筛选词="${data.search}"` : ''}）`,
      '',
      headerLine,
      sepLine,
      ...bodyLines,
    ].join('\n');
  };
}
