import type {
  BinaryPayload,
  ImagePayload,
  MediaPayload,
  SvgPayload,
  TextPayload,
} from '../../shared/types.js';
import { formatBytes, renderCodeLines } from './utils.js';

export interface ZoomableHandle {
  getSummary: () => string;
  zoomBy: (delta: number) => void;
  resetZoom: () => void;
}

export function renderImage(root: HTMLElement, data: ImagePayload): ZoomableHandle {
  root.innerHTML = '';
  let naturalW = 0;
  let naturalH = 0;
  let fitScale = 1;
  let zoom = 1;
  let isFitMode = true;

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const metaSpan = document.createElement('span');
  metaSpan.className = 'muted';
  metaSpan.textContent = `${data.mimeType} · ${formatBytes(data.meta.size)}`;
  left.appendChild(metaSpan);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const btnOut = document.createElement('button');
  btnOut.className = 'btn';
  btnOut.textContent = '−';
  btnOut.title = '缩小（- 或 Ctrl+向下滚轮）';
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'muted';
  zoomLabel.textContent = '适应';
  const btnIn = document.createElement('button');
  btnIn.className = 'btn';
  btnIn.textContent = '+';
  btnIn.title = '放大（+ 或 Ctrl+向上滚轮）';
  const btnFit = document.createElement('button');
  btnFit.className = 'btn';
  btnFit.textContent = '适应';
  btnFit.title = '恢复适应窗口（Ctrl+0）';
  right.append(btnOut, zoomLabel, btnIn, btnFit);
  toolbar.append(left, right);
  root.appendChild(toolbar);

  const stage = document.createElement('div');
  stage.className = 'media-stage';
  const img = document.createElement('img');
  img.src = data.dataUri;
  img.alt = data.meta.name;
  img.style.maxWidth = '100%';
  img.style.maxHeight = '100%';
  stage.appendChild(img);
  root.appendChild(stage);

  function computeFitScale(): number {
    if (!naturalW || !naturalH) return 1;
    const availW = Math.max(80, stage.clientWidth - 40);
    const availH = Math.max(80, stage.clientHeight - 40);
    return Math.min(1, availW / naturalW, availH / naturalH);
  }

  function applyZoom(fit: boolean): void {
    isFitMode = fit;
    if (fit) {
      fitScale = computeFitScale();
      zoom = fitScale;
      img.style.width = '';
      img.style.height = '';
      img.style.maxWidth = '100%';
      img.style.maxHeight = '100%';
      zoomLabel.textContent = `适应 (${Math.round(fitScale * 100)}%)`;
      return;
    }

    if (!naturalW || !naturalH) return;
    img.style.maxWidth = 'none';
    img.style.maxHeight = 'none';
    img.style.width = `${Math.max(16, Math.round(naturalW * zoom))}px`;
    img.style.height = 'auto';
    zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  }

  img.addEventListener('load', () => {
    naturalW = img.naturalWidth;
    naturalH = img.naturalHeight;
    metaSpan.textContent = `${data.mimeType} · ${naturalW}×${naturalH} · ${formatBytes(data.meta.size)}`;
    if (isFitMode) {
      applyZoom(true);
    }
  });

  const zoomBy = (delta: number, anchor?: { clientX: number; clientY: number }) => {
    if (!naturalW || !naturalH) return;
    if (isFitMode) {
      fitScale = computeFitScale();
      zoom = fitScale;
    }

    // 缩放前记录光标在图片上的归一化锚点比例
    const oldRect = anchor ? img.getBoundingClientRect() : null;
    const ratioX =
      anchor && oldRect && oldRect.width > 0
        ? (anchor.clientX - oldRect.left) / oldRect.width
        : 0.5;
    const ratioY =
      anchor && oldRect && oldRect.height > 0
        ? (anchor.clientY - oldRect.top) / oldRect.height
        : 0.5;

    const factor = delta > 0 ? 1.2 : 1 / 1.2;
    const next = Math.min(8, Math.max(0.05, zoom * factor));
    // 缩放到接近 fitScale 时自动吸附回适应模式，保证缩小再放大能精准回到初始模样
    if (Math.abs(next - fitScale) / Math.max(fitScale, 0.01) < 0.06) {
      applyZoom(true);
      return;
    }
    zoom = next;
    applyZoom(false);

    // 缩放后反向修正滚动偏移，使光标正下方的图像像素保持原地不动
    if (anchor) {
      const newRect = img.getBoundingClientRect();
      const targetClientX = newRect.left + ratioX * newRect.width;
      const targetClientY = newRect.top + ratioY * newRect.height;
      stage.scrollLeft += targetClientX - anchor.clientX;
      stage.scrollTop += targetClientY - anchor.clientY;
    }
  };
  const resetZoom = () => applyZoom(true);

  stage.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1 : -1, { clientX: e.clientX, clientY: e.clientY });
    },
    { passive: false },
  );

  // 放大后支持鼠标按住拖拽平移
  let panning = false;
  let panStartX = 0;
  let panStartY = 0;
  let panScrollLeft = 0;
  let panScrollTop = 0;
  img.draggable = false;
  stage.style.cursor = 'grab';
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (stage.scrollWidth <= stage.clientWidth && stage.scrollHeight <= stage.clientHeight) return;
    panning = true;
    panStartX = e.clientX;
    panStartY = e.clientY;
    panScrollLeft = stage.scrollLeft;
    panScrollTop = stage.scrollTop;
    stage.style.cursor = 'grabbing';
    stage.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!panning) return;
    stage.scrollLeft = panScrollLeft - (e.clientX - panStartX);
    stage.scrollTop = panScrollTop - (e.clientY - panStartY);
  });
  const stopPan = () => {
    if (!panning) return;
    panning = false;
    stage.style.cursor = 'grab';
  };
  stage.addEventListener('pointerup', stopPan);
  stage.addEventListener('pointercancel', stopPan);

  btnOut.addEventListener('click', () => zoomBy(-1));
  btnIn.addEventListener('click', () => zoomBy(1));
  btnFit.addEventListener('click', () => resetZoom());

  return {
    getSummary: () => `图片文件：${data.meta.path}（${data.mimeType}, ${formatBytes(data.meta.size)}）`,
    zoomBy,
    resetZoom,
  };
}

export function renderSvg(root: HTMLElement, data: SvgPayload): () => string {
  root.innerHTML = '';
  let mode: 'preview' | 'source' = 'preview';

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const btnPrev = document.createElement('button');
  btnPrev.className = 'btn btn-primary';
  btnPrev.textContent = '图形预览';
  const btnSrc = document.createElement('button');
  btnSrc.className = 'btn';
  btnSrc.textContent = 'SVG 源码';
  left.append(btnPrev, btnSrc);
  toolbar.appendChild(left);
  root.appendChild(toolbar);

  const body = document.createElement('div');
  body.style.flex = '1';
  body.style.minHeight = '0';
  body.style.display = 'flex';
  body.style.flexDirection = 'column';
  root.appendChild(body);

  function draw(): void {
    body.innerHTML = '';
    btnPrev.className = mode === 'preview' ? 'btn btn-primary' : 'btn';
    btnSrc.className = mode === 'source' ? 'btn btn-primary' : 'btn';
    if (mode === 'source') {
      renderCodeLines(body, data.source, true);
      return;
    }
    const stage = document.createElement('div');
    stage.className = 'media-stage';
    const img = document.createElement('img');
    img.src = data.dataUri;
    img.alt = data.meta.name;
    img.style.maxWidth = '100%';
    img.style.maxHeight = '100%';
    stage.appendChild(img);
    body.appendChild(stage);
  }

  btnPrev.addEventListener('click', () => {
    mode = 'preview';
    draw();
  });
  btnSrc.addEventListener('click', () => {
    mode = 'source';
    draw();
  });

  draw();
  return () => `SVG 文件：${data.meta.path}\n\n\`\`\`xml\n${data.source.slice(0, 3000)}\n\`\`\``;
}

export function renderMedia(root: HTMLElement, data: MediaPayload): () => string {
  root.innerHTML = '';
  const stage = document.createElement('div');
  stage.className = 'media-stage';
  const el = document.createElement(data.kind === 'audio' ? 'audio' : 'video');
  el.controls = true;
  el.src = data.dataUri;
  stage.appendChild(el);
  root.appendChild(stage);
  return () => `${data.kind.toUpperCase()} 文件：${data.meta.path}（${data.mimeType}, ${formatBytes(data.meta.size)}）`;
}

export function renderText(root: HTMLElement, data: TextPayload): () => string {
  root.innerHTML = '';
  let wrap = true;

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';
  const left = document.createElement('div');
  left.className = 'sub-toolbar-group';
  const info = document.createElement('span');
  info.className = 'muted';
  info.textContent = `${data.language.toUpperCase()} · ${data.lineCount} 行 · ${formatBytes(data.meta.size)}${data.truncated ? '（已截断前 1 MB）' : ''}`;
  left.appendChild(info);

  const right = document.createElement('div');
  right.className = 'sub-toolbar-group';
  const wrapBtn = document.createElement('button');
  wrapBtn.className = 'btn';
  wrapBtn.textContent = '取消换行';
  right.appendChild(wrapBtn);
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
    wrapBtn.textContent = wrap ? '取消换行' : '自动换行';
    renderCodeLines(body, data.content, wrap);
  }

  wrapBtn.addEventListener('click', () => {
    wrap = !wrap;
    draw();
  });

  draw();
  return () => `文本文件：${data.meta.path}\n\n\`\`\`${data.language}\n${data.content.slice(0, 3500)}\n\`\`\``;
}

export function renderBinary(root: HTMLElement, data: BinaryPayload): () => string {
  root.innerHTML = '';
  const banner = document.createElement('div');
  banner.className = 'info-banner';
  banner.textContent = `${data.message}（总大小：${formatBytes(data.meta.size)}）`;
  root.appendChild(banner);
  renderCodeLines(root, data.hexPreview, false);
  return () => `二进制文件：${data.meta.path}（${formatBytes(data.meta.size)}）`;
}
