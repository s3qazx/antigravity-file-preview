import { marked } from 'marked';
import type {
  DocxPayload,
  HtmlPayload,
  MarkdownPayload,
  PptxPayload,
} from '../../shared/types.js';
import { escapeHtml, renderCodeLines, sanitizeHtml } from './utils.js';

export function renderDocx(root: HTMLElement, data: DocxPayload): () => string {
  root.innerHTML = '';

  if (data.warnings.length > 0) {
    const banner = document.createElement('div');
    banner.className = 'info-banner';
    banner.textContent = `转换提示（${data.warnings.length} 条）：${data.warnings[0]}`;
    root.appendChild(banner);
  }

  const scroll = document.createElement('div');
  scroll.className = 'doc-scroll';
  const paper = document.createElement('article');
  paper.className = 'doc-paper';
  paper.innerHTML = sanitizeHtml(data.html, false);
  scroll.appendChild(paper);
  root.appendChild(scroll);

  return () => `DOCX 文件：${data.meta.path}\n\n${data.plainTextExcerpt.slice(0, 3000)}`;
}

export function renderPptx(root: HTMLElement, data: PptxPayload): () => string {
  root.innerHTML = '';
  let singleMode = false;
  let currentIdx = 0;

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const info = document.createElement('span');
  info.className = 'muted';
  info.textContent = `共 ${data.slides.length} 页幻灯片`;
  left.appendChild(info);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const prevBtn = document.createElement('button');
  prevBtn.className = 'btn hidden';
  prevBtn.textContent = '上一页';
  const nextBtn = document.createElement('button');
  nextBtn.className = 'btn hidden';
  nextBtn.textContent = '下一页';
  const toggleBtn = document.createElement('button');
  toggleBtn.className = 'btn';
  toggleBtn.textContent = '单页放映';

  right.append(prevBtn, nextBtn, toggleBtn);
  toolbar.append(left, right);
  root.appendChild(toolbar);

  const container = document.createElement('div');
  container.className = 'slides-container';
  root.appendChild(container);

  function buildSlideCard(slide: PptxPayload['slides'][number]): HTMLElement {
    const card = document.createElement('section');
    card.className = 'slide-card';

    const header = document.createElement('div');
    header.className = 'slide-header';
    const h = document.createElement('h3');
    h.className = 'slide-title';
    h.textContent = slide.title;
    const num = document.createElement('span');
    num.className = 'slide-num';
    num.textContent = `#${slide.index}`;
    header.append(h, num);
    card.appendChild(header);

    if (slide.paragraphs.length > 0) {
      const ul = document.createElement('ul');
      for (const p of slide.paragraphs) {
        const li = document.createElement('li');
        li.textContent = p;
        ul.appendChild(li);
      }
      card.appendChild(ul);
    }

    for (const tbl of slide.tables) {
      const table = document.createElement('table');
      table.className = 'data-table';
      table.style.marginTop = '10px';
      tbl.forEach((row, rIdx) => {
        const tr = document.createElement('tr');
        row.forEach((cell) => {
          const el = document.createElement(rIdx === 0 ? 'th' : 'td');
          el.textContent = cell;
          tr.appendChild(el);
        });
        table.appendChild(tr);
      });
      card.appendChild(table);
    }

    if (slide.notes) {
      const notes = document.createElement('div');
      notes.className = 'slide-notes';
      notes.textContent = `备注：${slide.notes}`;
      card.appendChild(notes);
    }
    return card;
  }

  function renderView(): void {
    container.innerHTML = '';
    if (data.slides.length === 0) {
      container.innerHTML = '<div class="empty-state muted">未检测到可提取的幻灯片内容</div>';
      return;
    }
    prevBtn.classList.toggle('hidden', !singleMode);
    nextBtn.classList.toggle('hidden', !singleMode);
    toggleBtn.textContent = singleMode ? '全部列表' : '单页放映';

    if (singleMode) {
      prevBtn.disabled = currentIdx <= 0;
      nextBtn.disabled = currentIdx >= data.slides.length - 1;
      info.textContent = `第 ${currentIdx + 1} / ${data.slides.length} 页`;
      container.appendChild(buildSlideCard(data.slides[currentIdx]));
    } else {
      info.textContent = `共 ${data.slides.length} 页幻灯片`;
      for (const s of data.slides) {
        container.appendChild(buildSlideCard(s));
      }
    }
  }

  toggleBtn.addEventListener('click', () => {
    singleMode = !singleMode;
    renderView();
  });
  prevBtn.addEventListener('click', () => {
    if (currentIdx > 0) {
      currentIdx--;
      renderView();
    }
  });
  nextBtn.addEventListener('click', () => {
    if (currentIdx < data.slides.length - 1) {
      currentIdx++;
      renderView();
    }
  });

  renderView();

  return () =>
    [
      `PPTX 文件：${data.meta.path}（共 ${data.slides.length} 页）`,
      ...data.slides.slice(0, 15).map(
        (s) => `## Slide ${s.index}: ${s.title}\n${s.paragraphs.map((p) => `- ${p}`).join('\n')}`,
      ),
    ].join('\n\n');
}

export function renderHtml(root: HTMLElement, data: HtmlPayload): () => string {
  root.innerHTML = '';
  let viewMode: 'preview' | 'source' = 'preview';

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const btnPreview = document.createElement('button');
  btnPreview.className = 'btn btn-primary';
  btnPreview.textContent = '渲染预览';
  const btnSource = document.createElement('button');
  btnSource.className = 'btn';
  btnSource.textContent = 'HTML 源码';
  left.append(btnPreview, btnSource);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const hint = document.createElement('span');
  hint.className = 'muted';
  hint.textContent = '已启用 Shadow DOM 样式隔离与 XSS 清洗';
  right.appendChild(hint);

  toolbar.append(left, right);
  root.appendChild(toolbar);

  if (data.hasScripts || data.hasExternalRefs) {
    const banner = document.createElement('div');
    banner.className = 'info-banner';
    const reasons: string[] = [];
    if (data.hasScripts) reasons.push('包含 <script> 脚本（沙箱静态渲染模式下不执行）');
    if (data.hasExternalRefs) reasons.push('包含外部 http(s) 资源引用（严格 CSP 下仅加载已内联的本地资源）');
    banner.textContent = `安全沙箱提示：该页面${reasons.join('；')}。`;
    root.appendChild(banner);
  }

  const bodyArea = document.createElement('div');
  bodyArea.style.flex = '1';
  bodyArea.style.minHeight = '0';
  bodyArea.style.display = 'flex';
  bodyArea.style.flexDirection = 'column';
  root.appendChild(bodyArea);

  function draw(): void {
    bodyArea.innerHTML = '';
    btnPreview.className = viewMode === 'preview' ? 'btn btn-primary' : 'btn';
    btnSource.className = viewMode === 'source' ? 'btn btn-primary' : 'btn';

    if (viewMode === 'source') {
      renderCodeLines(bodyArea, data.rawHtml, true);
      return;
    }

    const scroll = document.createElement('div');
    scroll.className = 'doc-scroll';
    const stage = document.createElement('div');
    stage.className = 'html-stage';

    // 使用 Shadow DOM 隔离本地 HTML 中的 <style>，避免污染插件自身界面
    const shadow = stage.attachShadow({ mode: 'open' });
    const cleaned = sanitizeHtml(data.inlinedHtml, true);
    shadow.innerHTML = `
      <style>
        :host { display: block; color: #1f2328; font-family: system-ui, -apple-system, sans-serif; line-height: 1.6; }
        img { max-width: 100%; height: auto; }
        table { border-collapse: collapse; }
      </style>
      ${cleaned}
    `;
    scroll.appendChild(stage);
    bodyArea.appendChild(scroll);
  }

  btnPreview.addEventListener('click', () => {
    viewMode = 'preview';
    draw();
  });
  btnSource.addEventListener('click', () => {
    viewMode = 'source';
    draw();
  });

  draw();
  return () => `HTML 文件：${data.meta.path}\n\n\`\`\`html\n${data.rawHtml.slice(0, 3500)}\n\`\`\``;
}

export function renderMarkdown(root: HTMLElement, data: MarkdownPayload): () => string {
  root.innerHTML = '';
  let viewMode: 'preview' | 'source' = 'preview';

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const btnPreview = document.createElement('button');
  btnPreview.className = 'btn btn-primary';
  btnPreview.textContent = '渲染预览';
  const btnSource = document.createElement('button');
  btnSource.className = 'btn';
  btnSource.textContent = 'Markdown 源码';
  left.append(btnPreview, btnSource);
  toolbar.appendChild(left);
  root.appendChild(toolbar);

  const bodyArea = document.createElement('div');
  bodyArea.style.flex = '1';
  bodyArea.style.minHeight = '0';
  bodyArea.style.display = 'flex';
  bodyArea.style.flexDirection = 'column';
  root.appendChild(bodyArea);

  function draw(): void {
    bodyArea.innerHTML = '';
    btnPreview.className = viewMode === 'preview' ? 'btn btn-primary' : 'btn';
    btnSource.className = viewMode === 'source' ? 'btn btn-primary' : 'btn';

    if (viewMode === 'source') {
      renderCodeLines(bodyArea, data.source, true);
      return;
    }

    const scroll = document.createElement('div');
    scroll.className = 'doc-scroll';
    const paper = document.createElement('article');
    paper.className = 'doc-paper';

    const rawHtml = marked.parse(data.source, { async: false }) as string;
    paper.innerHTML = sanitizeHtml(rawHtml, false);

    // 替换本地相对图片路径为后端内联的 data: URI（Object.hasOwn 防止原型链属性误命中）
    for (const img of paper.querySelectorAll('img')) {
      const src = img.getAttribute('src');
      if (src && Object.hasOwn(data.inlineImages, src)) {
        img.setAttribute('src', data.inlineImages[src]);
      }
    }

    scroll.appendChild(paper);
    bodyArea.appendChild(scroll);
  }

  btnPreview.addEventListener('click', () => {
    viewMode = 'preview';
    draw();
  });
  btnSource.addEventListener('click', () => {
    viewMode = 'source';
    draw();
  });

  draw();
  return () => `Markdown 文件：${data.meta.path}\n\n${data.source.slice(0, 3500)}`;
}

export function renderInlineMarkdown(text: string): string {
  const html = marked.parse(text, { async: false }) as string;
  return sanitizeHtml(html, false);
}

export { escapeHtml };
