import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.min.mjs';
import * as pdfjsWorker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
import type { PdfPayload } from '../../shared/types.js';

// 挂载内联 Worker 模块到全局，确保在 strict CSP (default-src 'none') 沙箱下主线程无外链直接渲染
(globalThis as unknown as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function renderPdf(root: HTMLElement, data: PdfPayload): () => string {
  root.innerHTML = '';

  let scale = 1.2;
  let currentPage = 1;
  let numPages = 0;
  let renderAll = false;
  let pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']> | null = null;
  let rendering = false;

  const toolbar = document.createElement('div');
  toolbar.className = 'sub-toolbar';

  const navGroup = document.createElement('div');
  navGroup.className = 'sub-toolbar-group';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'btn';
  prevBtn.textContent = '上一页';

  const pageInput = document.createElement('input');
  pageInput.type = 'number';
  pageInput.min = '1';
  pageInput.value = '1';
  pageInput.className = 'search-input';
  pageInput.style.width = '58px';

  const totalSpan = document.createElement('span');
  totalSpan.className = 'muted';
  totalSpan.textContent = '/ ? 页';

  const nextBtn = document.createElement('button');
  nextBtn.className = 'btn';
  nextBtn.textContent = '下一页';

  navGroup.append(prevBtn, pageInput, totalSpan, nextBtn);

  const zoomGroup = document.createElement('div');
  zoomGroup.className = 'sub-toolbar-group';

  const zoomOutBtn = document.createElement('button');
  zoomOutBtn.className = 'btn';
  zoomOutBtn.textContent = '−';

  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'muted';
  zoomLabel.textContent = '120%';

  const zoomInBtn = document.createElement('button');
  zoomInBtn.className = 'btn';
  zoomInBtn.textContent = '+';

  const modeBtn = document.createElement('button');
  modeBtn.className = 'btn';
  modeBtn.textContent = '连续滚动';

  zoomGroup.append(zoomOutBtn, zoomLabel, zoomInBtn, modeBtn);
  toolbar.append(navGroup, zoomGroup);
  root.appendChild(toolbar);

  const stage = document.createElement('div');
  stage.className = 'pdf-stage';
  stage.innerHTML = '<div class="loading-state muted">正在解析并渲染 PDF 页面...</div>';
  root.appendChild(stage);

  async function renderSinglePage(pageNo: number, targetContainer: HTMLElement): Promise<void> {
    if (!pdfDoc) return;
    const page = await pdfDoc.getPage(pageNo);
    const viewport = page.getViewport({ scale });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const wrap = document.createElement('div');
    wrap.className = 'pdf-page-wrap';
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    }

    wrap.appendChild(canvas);
    targetContainer.appendChild(wrap);
  }

  async function redraw(): Promise<void> {
    if (!pdfDoc || rendering) return;
    rendering = true;
    try {
      stage.innerHTML = '';
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
      pageInput.value = String(currentPage);
      prevBtn.disabled = renderAll || currentPage <= 1;
      nextBtn.disabled = renderAll || currentPage >= numPages;
      pageInput.disabled = renderAll;

      if (renderAll) {
        const maxAllPages = Math.min(numPages, 25);
        for (let p = 1; p <= maxAllPages; p++) {
          await renderSinglePage(p, stage);
        }
        if (numPages > maxAllPages) {
          const note = document.createElement('div');
          note.className = 'muted';
          note.textContent = `连续模式默认渲染前 ${maxAllPages} 页（共 ${numPages} 页），可切换单页模式跳转任意页。`;
          stage.appendChild(note);
        }
      } else {
        await renderSinglePage(currentPage, stage);
      }
    } finally {
      rendering = false;
    }
  }

  prevBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      void redraw();
    }
  });
  nextBtn.addEventListener('click', () => {
    if (currentPage < numPages) {
      currentPage++;
      void redraw();
    }
  });
  pageInput.addEventListener('change', () => {
    const v = Number(pageInput.value);
    if (Number.isInteger(v) && v >= 1 && v <= numPages) {
      currentPage = v;
      void redraw();
    } else {
      pageInput.value = String(currentPage);
    }
  });
  zoomOutBtn.addEventListener('click', () => {
    scale = Math.max(0.5, Number((scale - 0.2).toFixed(2)));
    void redraw();
  });
  zoomInBtn.addEventListener('click', () => {
    scale = Math.min(3.0, Number((scale + 0.2).toFixed(2)));
    void redraw();
  });
  modeBtn.addEventListener('click', () => {
    renderAll = !renderAll;
    modeBtn.textContent = renderAll ? '单页模式' : '连续滚动';
    void redraw();
  });

  // 异步加载 PDF 文档
  void (async () => {
    try {
      const bytes = base64ToUint8Array(data.base64);
      const loadingTask = pdfjsLib.getDocument({
        data: bytes,
        useWorkerFetch: false,
        isEvalSupported: false,
        disableFontFace: true,
      });
      pdfDoc = await loadingTask.promise;
      numPages = pdfDoc.numPages;
      totalSpan.textContent = `/ ${numPages} 页`;
      pageInput.max = String(numPages);
      // 首次加载按当前侧边栏容器宽度自动适配缩放比例，避免横向裁剪
      const firstPage = await pdfDoc.getPage(1);
      const baseViewport = firstPage.getViewport({ scale: 1 });
      const availableWidth = Math.max(260, stage.clientWidth - 36);
      if (baseViewport.width > 0) {
        scale = Math.min(2.0, Math.max(0.5, Number((availableWidth / baseViewport.width).toFixed(2))));
      }
      await redraw();
    } catch (err) {
      stage.innerHTML = `<div class="error-state">PDF 渲染失败：${err instanceof Error ? err.message : String(err)}</div>`;
    }
  })();

  return () => `PDF 文件：${data.meta.path}（共 ${numPages || '?'} 页，当前查看第 ${currentPage} 页）`;
}
