declare module 'pdfjs-dist/legacy/build/pdf.min.mjs' {
  export function getDocument(src: Record<string, unknown>): {
    promise: Promise<{
      numPages: number;
      getPage(pageNumber: number): Promise<{
        getViewport(opts: { scale: number }): { width: number; height: number };
        render(opts: {
          canvasContext: CanvasRenderingContext2D;
          viewport: { width: number; height: number };
          canvas: HTMLCanvasElement;
        }): { promise: Promise<void> };
      }>;
    }>;
  };
}

declare module 'pdfjs-dist/legacy/build/pdf.worker.min.mjs' {
  const worker: Record<string, unknown>;
  export default worker;
  export const WorkerMessageHandler: unknown;
}
