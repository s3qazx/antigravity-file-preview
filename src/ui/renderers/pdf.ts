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

export interface PdfRenderHandle {
  getSummary: () => string;
  dispose: () => void;
  navigate: (delta: number) => void;
  zoomBy: (delta: number) => void;
  resetZoom: () => void;
}

export function renderPdf(root: HTMLElement, data: PdfPayload): PdfRenderHandle {
  root.innerHTML = '';

  let scale = 1.2;
  let currentPage = 1;
  let numPages = 0;
  let renderAll = false;
  let disposed = false;
  let renderSeq = 0;
  let pdfDoc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']> | null = null;
  let activeRenderTask: { cancel?: () => void } | null = null;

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
  zoomOutBtn.title = '缩小（- 或 Ctrl+向下滚轮）';

  const zoomLabel = document.createElement('span');
  zoomLabel.className = 'muted';
  zoomLabel.textContent = '120%';

  const zoomInBtn = document.createElement('button');
  zoomInBtn.className = 'btn';
  zoomInBtn.textContent = '+';
  zoomInBtn.title = '放大（+ 或 Ctrl+向上滚轮）';

  const fitBtn = document.createElement('button');
  fitBtn.className = 'btn';
  fitBtn.textContent = '适应';
  fitBtn.title = '适应侧边栏宽度（Ctrl+0）';

  const modeBtn = document.createElement('button');
  modeBtn.className = 'btn';
  modeBtn.textContent = '连续滚动';

  zoomGroup.append(zoomOutBtn, zoomLabel, zoomInBtn, fitBtn, modeBtn);
  toolbar.append(navGroup, zoomGroup);
  root.appendChild(toolbar);

  const stage = document.createElement('div');
  stage.className = 'pdf-stage';
  stage.innerHTML = '<div class="loading-state muted">正在解析并渲染 PDF 页面...</div>';
  root.appendChild(stage);

  function clearStageCanvases(): void {
    for (const c of stage.querySelectorAll('canvas')) {
      c.width = 0;
      c.height = 0;
    }
    stage.innerHTML = '';
  }

  async function renderSinglePage(
    pageNo: number,
    targetContainer: HTMLElement,
    seq: number,
  ): Promise<void> {
    if (!pdfDoc || disposed || seq !== renderSeq) return;
    const page = await pdfDoc.getPage(pageNo);
    if (disposed || seq !== renderSeq) return;
    const viewport = page.getViewport({ scale });
    const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
    // 限制单页 Canvas 最大 12 MPix，防止超大尺寸 PDF 撑爆渲染内存
    const maxPixels = 12_000_000;
    const rawPixels = Math.max(1, viewport.width * viewport.height);
    const dpr = Math.min(baseDpr, Math.sqrt(maxPixels / rawPixels));

    const wrap = document.createElement('div');
    wrap.className = 'pdf-page-wrap';
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = `${Math.max(1, Math.floor(viewport.width))}px`;
    canvas.style.height = `${Math.max(1, Math.floor(viewport.height))}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.scale(dpr, dpr);
      const task = page.render({ canvasContext: ctx, viewport, canvas }) as {
        promise: Promise<void>;
        cancel?: () => void;
      };
      activeRenderTask = task;
      try {
        await task.promise;
      } catch (err) {
        // 忽略因切页/缩放主动 cancel 抛出的 RenderingCancelledException
        if (seq !== renderSeq || disposed) return;
        throw err;
      } finally {
        if (activeRenderTask === task) activeRenderTask = null;
      }
    }

    if (disposed || seq !== renderSeq) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    wrap.appendChild(canvas);
    targetContainer.appendChild(wrap);
  }

  let pendingAnchor: {
    cursorX: number;
    cursorY: number;
    ratioX: number;
    ratioY: number;
  } | null = null;

  async function redraw(): Promise<void> {
    if (!pdfDoc || disposed) return;
    const seq = ++renderSeq;
    const anchor = pendingAnchor;
    pendingAnchor = null;
    try {
      activeRenderTask?.cancel?.();
    } catch {
      // 忽略取消异常
    }

    clearStageCanvases();
    zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    pageInput.value = String(currentPage);
    prevBtn.disabled = renderAll || currentPage <= 1;
    nextBtn.disabled = renderAll || currentPage >= numPages;
    pageInput.disabled = renderAll;

    if (renderAll) {
      const maxAllPages = Math.min(numPages, 25);
      for (let p = 1; p <= maxAllPages; p++) {
        if (disposed || seq !== renderSeq) return;
        await renderSinglePage(p, stage, seq);
      }
      if (!disposed && seq === renderSeq && numPages > maxAllPages) {
        const note = document.createElement('div');
        note.className = 'muted';
        note.textContent = `连续模式默认渲染前 ${maxAllPages} 页（共 ${numPages} 页），可切换单页模式跳转任意页。`;
        stage.appendChild(note);
      }
    } else {
      await renderSinglePage(currentPage, stage, seq);
    }

    // 缩放重绘完成后按光标锚点恢复滚动位置
    if (anchor && !disposed && seq === renderSeq) {
      stage.scrollLeft = Math.max(0, anchor.ratioX * stage.scrollWidth - anchor.cursorX);
      stage.scrollTop = Math.max(0, anchor.ratioY * stage.scrollHeight - anchor.cursorY);
    }
  }

  const navigate = (delta: number) => {
    if (renderAll || numPages <= 0) return;
    const next = Math.min(numPages, Math.max(1, currentPage + delta));
    if (next !== currentPage) {
      currentPage = next;
      void redraw();
    }
  };

  let fitScale = 1.2;
  let wheelTimer: number | null = null;

  const zoomBy = (delta: number) => {
    const next = Math.min(3.0, Math.max(0.4, Number((scale + delta).toFixed(2))));
    if (next !== scale) {
      scale = next;
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
      void redraw();
    }
  };

  const resetZoom = () => {
    scale = fitScale;
    void redraw();
  };

  // 支持 Ctrl / Cmd + 鼠标滚轮以光标位置为锚点平滑缩放（60ms 防抖避免高频重绘卡顿）
  stage.addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      if (!pendingAnchor) {
        pendingAnchor = {
          cursorX,
          cursorY,
          ratioX: stage.scrollWidth > 0 ? (stage.scrollLeft + cursorX) / stage.scrollWidth : 0.5,
          ratioY: stage.scrollHeight > 0 ? (stage.scrollTop + cursorY) / stage.scrollHeight : 0.5,
        };
      }
      const step = e.deltaY < 0 ? 0.15 : -0.15;
      scale = Math.min(3.0, Math.max(0.4, Number((scale + step).toFixed(2))));
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
      if (wheelTimer !== null) window.clearTimeout(wheelTimer);
      wheelTimer = window.setTimeout(() => {
        wheelTimer = null;
        void redraw();
      }, 60);
    },
    { passive: false },
  );

  prevBtn.addEventListener('click', () => navigate(-1));
  nextBtn.addEventListener('click', () => navigate(1));
  pageInput.addEventListener('change', () => {
    const v = Number(pageInput.value);
    if (Number.isInteger(v) && v >= 1 && v <= numPages) {
      currentPage = v;
      void redraw();
    } else {
      pageInput.value = String(currentPage);
    }
  });
  zoomOutBtn.addEventListener('click', () => zoomBy(-0.2));
  zoomInBtn.addEventListener('click', () => zoomBy(0.2));
  fitBtn.addEventListener('click', () => resetZoom());
  modeBtn.addEventListener('click', () => {
    renderAll = !renderAll;
    modeBtn.textContent = renderAll ? '单页模式' : '连续滚动';
    void redraw();
  });

  const loadingTask = pdfjsLib.getDocument({
    data: base64ToUint8Array(data.base64),
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
  }) as {
    promise: Promise<Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>>;
    destroy?: () => Promise<void>;
  };

  void (async () => {
    try {
      const doc = await loadingTask.promise;
      if (disposed) {
        void (doc as unknown as { destroy?: () => Promise<void> }).destroy?.();
        return;
      }
      pdfDoc = doc;
      numPages = pdfDoc.numPages;
      totalSpan.textContent = `/ ${numPages} 页`;
      pageInput.max = String(numPages);
      const firstPage = await pdfDoc.getPage(1);
      if (disposed) return;
      const baseViewport = firstPage.getViewport({ scale: 1 });
      const availableWidth = Math.max(260, stage.clientWidth - 36);
      if (baseViewport.width > 0) {
        fitScale = Math.min(2.0, Math.max(0.5, Number((availableWidth / baseViewport.width).toFixed(2))));
        scale = fitScale;
      }
      await redraw();
    } catch (err) {
      if (!disposed) {
        stage.innerHTML = '';
        const errDiv = document.createElement('div');
        errDiv.className = 'error-state';
        errDiv.textContent = `PDF 渲染失败：${err instanceof Error ? err.message : String(err)}`;
        stage.appendChild(errDiv);
      }
    }
  })();

  return {
    getSummary: () =>
      `PDF 文件：${data.meta.path}（共 ${numPages || '?'} 页，当前查看第 ${currentPage} 页）`,
    dispose: () => {
      disposed = true;
      renderSeq++;
      if (wheelTimer !== null) {
        window.clearTimeout(wheelTimer);
        wheelTimer = null;
      }
      try {
        activeRenderTask?.cancel?.();
      } catch {}
      clearStageCanvases();
      void (pdfDoc as unknown as { destroy?: () => Promise<void> } | null)?.destroy?.();
      void loadingTask.destroy?.();
      pdfDoc = null;
    },
    navigate,
    zoomBy,
    resetZoom,
  };
}
