import type {
  BinaryPayload,
  ImagePayload,
  MediaPayload,
  SvgPayload,
  TextPayload,
} from '../../shared/types.js';
import { formatBytes, renderCodeLines } from './utils.js';

export function renderImage(root: HTMLElement, data: ImagePayload): () => string {
  root.innerHTML = '';
  let zoom = 1;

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
  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'muted';
  zoomLabel.textContent = '适应';
  const btnIn = document.createElement('button');
  btnIn.className = 'btn';
  btnIn.textContent = '+';
  const btnFit = document.createElement('button');
  btnFit.className = 'btn';
  btnFit.textContent = '重置';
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

  function applyZoom(isFit: boolean): void {
    if (isFit) {
      zoom = 1;
      img.style.maxWidth = '100%';
      img.style.maxHeight = '100%';
      img.style.transform = 'none';
      zoomLabel.textContent = '适应';
    } else {
      img.style.maxWidth = 'none';
      img.style.maxHeight = 'none';
      img.style.transform = `scale(${zoom})`;
      zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
    }
  }

  btnOut.addEventListener('click', () => {
    zoom = Math.max(0.25, Number((zoom - 0.25).toFixed(2)));
    applyZoom(false);
  });
  btnIn.addEventListener('click', () => {
    zoom = Math.min(4, Number((zoom + 0.25).toFixed(2)));
    applyZoom(false);
  });
  btnFit.addEventListener('click', () => applyZoom(true));

  return () => `图片文件：${data.meta.path}（${data.mimeType}, ${formatBytes(data.meta.size)}）`;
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
