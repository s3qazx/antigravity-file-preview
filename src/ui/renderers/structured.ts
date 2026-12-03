import type {
  IpynbPayload,
  JsonlPayload,
  JsonPayload,
  LoadFileOptions,
} from '../../shared/types.js';
import { renderInlineMarkdown } from './documents.js';
import { escapeHtml, renderCodeLines, sanitizeHtml } from './utils.js';

const MAX_JSON_DEPTH = 20;
const MAX_JSON_NODES = 4000;

function buildJsonTreeNode(
  key: string | null,
  value: unknown,
  depth: number,
  budget: { remaining: number },
): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'json-node';

  const keyPrefix = key !== null ? `<span class="json-key">"${escapeHtml(key)}"</span>: ` : '';

  if (budget.remaining <= 0) {
    wrap.innerHTML = `${keyPrefix}<span class="muted">...（已达树节点渲染上限）</span>`;
    return wrap;
  }
  budget.remaining--;

  if (value === null) {
    wrap.innerHTML = `${keyPrefix}<span class="json-null">null</span>`;
    return wrap;
  }
  if (typeof value === 'string') {
    wrap.innerHTML = `${keyPrefix}<span class="json-str">"${escapeHtml(value)}"</span>`;
    return wrap;
  }
  if (typeof value === 'number') {
    wrap.innerHTML = `${keyPrefix}<span class="json-num">${value}</span>`;
    return wrap;
  }
  if (typeof value === 'boolean') {
    wrap.innerHTML = `${keyPrefix}<span class="json-bool">${String(value)}</span>`;
    return wrap;
  }

  const isArray = Array.isArray(value);
  const entries = isArray
    ? value.map((v, i) => [String(i), v] as const)
    : Object.entries(value as Record<string, unknown>);

  if (depth >= MAX_JSON_DEPTH) {
    wrap.innerHTML = `${keyPrefix}<span class="muted">${isArray ? `Array(${entries.length})` : `Object(${entries.length})`} [超过最大展开深度]</span>`;
    return wrap;
  }

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  summary.innerHTML = `${keyPrefix}<span class="muted">${isArray ? `Array(${entries.length})` : `Object(${entries.length})`}</span>`;
  details.appendChild(summary);

  let populated = false;
  const populateChildren = () => {
    if (populated) return;
    populated = true;
    const maxChildren = 500;
    for (let i = 0; i < Math.min(entries.length, maxChildren); i++) {
      if (budget.remaining <= 0) {
        const cap = document.createElement('div');
        cap.className = 'muted';
        cap.style.marginLeft = '14px';
        cap.textContent = '... 已达全局节点渲染上限，请切换源码视图查看完整内容';
        details.appendChild(cap);
        break;
      }
      const [k, v] = entries[i];
      details.appendChild(buildJsonTreeNode(isArray ? `[${k}]` : k, v, depth + 1, budget));
    }
    if (entries.length > maxChildren) {
      const more = document.createElement('div');
      more.className = 'muted';
      more.style.marginLeft = '14px';
      more.textContent = `... 其余 ${entries.length - maxChildren} 项已折叠`;
      details.appendChild(more);
    }
  };

  // 折叠节点懒渲染子节点，避免宽树/深树初次打开卡死界面
  if (depth < 2) {
    details.open = true;
    populateChildren();
  } else {
    details.addEventListener('toggle', () => {
      if (details.open) populateChildren();
    });
  }

  wrap.appendChild(details);
  return wrap;
}

export function renderJson(root: HTMLElement, data: JsonPayload): () => string {
  root.innerHTML = '';
  let viewMode: 'tree' | 'raw' = data.parseError ? 'raw' : 'tree';

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';

  const btnTree = document.createElement('button');
  btnTree.className = 'btn';
  btnTree.textContent = '树形视图';
  btnTree.disabled = Boolean(data.parseError);

  const btnRaw = document.createElement('button');
  btnRaw.className = 'btn';
  btnRaw.textContent = '源码';

  left.append(btnTree, btnRaw);
  toolbar.appendChild(left);
  root.appendChild(toolbar);

  if (data.parseError) {
    const banner = document.createElement('div');
    banner.className = 'info-banner';
    banner.textContent = `JSON 解析警告：${data.parseError}（已切换源码模式）`;
    root.appendChild(banner);
  }

  const body = document.createElement('div');
  body.style.flex = '1';
  body.style.minHeight = '0';
  body.style.display = 'flex';
  body.style.flexDirection = 'column';
  root.appendChild(body);

  function draw(): void {
    body.innerHTML = '';
    btnTree.className = viewMode === 'tree' ? 'btn btn-primary' : 'btn';
    btnRaw.className = viewMode === 'raw' ? 'btn btn-primary' : 'btn';

    if (viewMode === 'raw') {
      renderCodeLines(body, data.raw, true);
      return;
    }

    const scroll = document.createElement('div');
    scroll.className = 'doc-scroll json-tree';
    scroll.appendChild(buildJsonTreeNode(null, data.parsed, 0, { remaining: MAX_JSON_NODES }));
    body.appendChild(scroll);
  }

  btnTree.addEventListener('click', () => {
    viewMode = 'tree';
    draw();
  });
  btnRaw.addEventListener('click', () => {
    viewMode = 'raw';
    draw();
  });

  draw();
  return () => `JSON 文件：${data.meta.path}\n\n\`\`\`json\n${data.raw.slice(0, 3500)}\n\`\`\``;
}

export function renderJsonl(
  root: HTMLElement,
  data: JsonlPayload,
  onQueryChange: (patch: Partial<LoadFileOptions>) => void,
): () => string {
  root.innerHTML = '';
  let viewMode: 'table' | 'raw' = 'table';
  const totalPages = Math.max(1, Math.ceil(data.totalLines / data.pageSize));

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const btnTable = document.createElement('button');
  btnTable.className = 'btn btn-primary';
  btnTable.textContent = '表格视图';
  const btnRaw = document.createElement('button');
  btnRaw.className = 'btn';
  btnRaw.textContent = '原始行';
  const stat = document.createElement('span');
  stat.className = 'muted';
  stat.textContent = `共 ${data.totalLines} 条记录`;
  left.append(btnTable, btnRaw, stat);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const prevBtn = document.createElement('button');
  prevBtn.className = 'btn';
  prevBtn.textContent = '上一页';
  prevBtn.disabled = data.page <= 1;
  prevBtn.addEventListener('click', () => onQueryChange({ page: data.page - 1 }));
  const pageLabel = document.createElement('span');
  pageLabel.className = 'muted';
  pageLabel.textContent = `${data.page} / ${totalPages}`;
  const nextBtn = document.createElement('button');
  nextBtn.className = 'btn';
  nextBtn.textContent = '下一页';
  nextBtn.disabled = data.page >= totalPages;
  nextBtn.addEventListener('click', () => onQueryChange({ page: data.page + 1 }));
  right.append(prevBtn, pageLabel, nextBtn);

  toolbar.append(left, right);
  root.appendChild(toolbar);

  const body = document.createElement('div');
  body.style.flex = '1';
  body.style.minHeight = '0';
  body.style.display = 'flex';
  body.style.flexDirection = 'column';
  root.appendChild(body);

  function draw(): void {
    body.innerHTML = '';
    btnTable.className = viewMode === 'table' ? 'btn btn-primary' : 'btn';
    btnRaw.className = viewMode === 'raw' ? 'btn btn-primary' : 'btn';

    if (viewMode === 'raw') {
      renderCodeLines(body, data.rawExcerpt, true);
      return;
    }

    const scroll = document.createElement('div');
    scroll.className = 'table-scroll';
    const table = document.createElement('table');
    table.className = 'data-table';

    const thead = document.createElement('thead');
    const htr = document.createElement('tr');
    const numTh = document.createElement('th');
    numTh.className = 'row-num';
    numTh.textContent = '#';
    htr.appendChild(numTh);
    for (const col of data.columns) {
      const th = document.createElement('th');
      th.textContent = col;
      htr.appendChild(th);
    }
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const startLine = (data.page - 1) * data.pageSize;
    data.rows.forEach((row, idx) => {
      const tr = document.createElement('tr');
      const numTd = document.createElement('td');
      numTd.className = 'row-num';
      numTd.textContent = String(startLine + idx + 1);
      tr.appendChild(numTd);
      for (const col of data.columns) {
        const td = document.createElement('td');
        const val = row[col] ?? '';
        td.textContent = val;
        td.title = val;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    scroll.appendChild(table);
    body.appendChild(scroll);
  }

  btnTable.addEventListener('click', () => {
    viewMode = 'table';
    draw();
  });
  btnRaw.addEventListener('click', () => {
    viewMode = 'raw';
    draw();
  });

  draw();
  return () => `JSONL 文件：${data.meta.path}（共 ${data.totalLines} 行）\n\n${data.rawExcerpt.slice(0, 3000)}`;
}

export function renderIpynb(root: HTMLElement, data: IpynbPayload): () => string {
  root.innerHTML = '';

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const info = document.createElement('span');
  info.className = 'muted';
  info.textContent = `Kernel: ${data.kernelName} · 共 ${data.cells.length} 个单元格`;
  toolbar.appendChild(info);
  root.appendChild(toolbar);

  const scroll = document.createElement('div');
  scroll.className = 'doc-scroll';
  const nbWrap = document.createElement('div');
  nbWrap.className = 'nb-container';

  for (const cell of data.cells) {
    const card = document.createElement('div');
    card.className = 'nb-cell';

    const head = document.createElement('div');
    head.className = 'nb-cell-head';
    head.textContent =
      cell.cellType === 'code'
        ? `In [${cell.executionCount ?? ' '}] · Code`
        : cell.cellType === 'markdown'
          ? `Cell #${cell.index + 1} · Markdown`
          : `Cell #${cell.index + 1} · Raw`;
    card.appendChild(head);

    const body = document.createElement('div');
    body.className = 'nb-cell-body';
    if (cell.cellType === 'markdown') {
      const md = document.createElement('div');
      md.className = 'doc-paper';
      md.innerHTML = renderInlineMarkdown(cell.source);
      body.appendChild(md);
    } else {
      const pre = document.createElement('pre');
      pre.style.margin = '0';
      pre.style.overflowX = 'auto';
      pre.style.fontFamily = 'var(--font-mono)';
      pre.style.fontSize = '12px';
      pre.textContent = cell.source;
      body.appendChild(pre);
    }
    card.appendChild(body);

    if (cell.outputs.length > 0) {
      const outs = document.createElement('div');
      outs.className = 'nb-outputs';
      for (const out of cell.outputs) {
        if (out.type === 'image' && out.dataUri) {
          const img = document.createElement('img');
          img.src = out.dataUri;
          img.style.maxWidth = '100%';
          outs.appendChild(img);
        } else if (out.type === 'html' && out.html) {
          const div = document.createElement('div');
          div.className = 'doc-paper';
          div.innerHTML = sanitizeHtml(out.html, false);
          outs.appendChild(div);
        } else if (out.type === 'error') {
          const errDiv = document.createElement('div');
          errDiv.className = 'nb-error';
          errDiv.textContent = out.text || `${out.ename}: ${out.evalue}`;
          outs.appendChild(errDiv);
        } else if (out.text) {
          const pre = document.createElement('pre');
          pre.style.margin = '0';
          pre.style.whiteSpace = 'pre-wrap';
          pre.style.fontFamily = 'var(--font-mono)';
          pre.style.fontSize = '12px';
          pre.textContent = out.text;
          outs.appendChild(pre);
        }
      }
      card.appendChild(outs);
    }

    nbWrap.appendChild(card);
  }

  scroll.appendChild(nbWrap);
  root.appendChild(scroll);

  return () =>
    [
      `Jupyter Notebook：${data.meta.path}（Kernel: ${data.kernelName}，${data.cells.length} cells）`,
      ...data.cells.slice(0, 10).map((c) => `[${c.cellType}]\n${c.source.slice(0, 400)}`),
    ].join('\n\n');
}
