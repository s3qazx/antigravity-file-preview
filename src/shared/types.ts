export type PreviewKind =
  | 'spreadsheet'
  | 'docx'
  | 'pptx'
  | 'pdf'
  | 'html'
  | 'markdown'
  | 'json'
  | 'jsonl'
  | 'ipynb'
  | 'image'
  | 'svg'
  | 'audio'
  | 'video'
  | 'text'
  | 'binary';

export interface FileMeta {
  path: string;
  name: string;
  ext: string;
  dir: string;
  size: number;
  mtimeMs: number;
  kind: PreviewKind;
}

export interface DirEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  ext: string;
  size: number;
  mtimeMs: number;
  kind?: PreviewKind;
  supported: boolean;
}

export interface ListDirResult {
  directory: string;
  parentDirectory: string | null;
  drives: string[];
  entries: DirEntry[];
  totalCount: number;
  truncated: boolean;
}

export interface SheetSummary {
  name: string;
  rowCount: number;
  colCount: number;
}

export interface SpreadsheetCell {
  v: string;
  f?: string;
  t?: string;
}

export interface SheetMerge {
  s: { r: number; c: number };
  e: { r: number; c: number };
}

export interface SpreadsheetPayload {
  kind: 'spreadsheet';
  meta: FileMeta;
  sheets: SheetSummary[];
  activeSheet: string;
  headers: string[];
  rows: SpreadsheetCell[][];
  merges: SheetMerge[];
  page: number;
  pageSize: number;
  totalRows: number;
  filteredRows: number;
  totalCols: number;
  search: string;
  sortCol: number | null;
  sortDir: 'asc' | 'desc' | null;
}

export interface DocxPayload {
  kind: 'docx';
  meta: FileMeta;
  html: string;
  plainTextExcerpt: string;
  warnings: string[];
}

export interface PptxSlide {
  index: number;
  title: string;
  paragraphs: string[];
  tables: string[][][];
  notes: string;
}

export interface PptxPayload {
  kind: 'pptx';
  meta: FileMeta;
  slides: PptxSlide[];
}

export interface PdfPayload {
  kind: 'pdf';
  meta: FileMeta;
  base64: string;
}

export interface HtmlPayload {
  kind: 'html';
  meta: FileMeta;
  inlinedHtml: string;
  rawHtml: string;
  hasScripts: boolean;
  hasExternalRefs: boolean;
}

export interface MarkdownPayload {
  kind: 'markdown';
  meta: FileMeta;
  source: string;
  inlineImages: Record<string, string>;
}

export interface JsonPayload {
  kind: 'json';
  meta: FileMeta;
  raw: string;
  parsed: unknown;
  parseError?: string;
}

export interface JsonlPayload {
  kind: 'jsonl';
  meta: FileMeta;
  columns: string[];
  rows: Record<string, string>[];
  totalLines: number;
  page: number;
  pageSize: number;
  rawExcerpt: string;
}

export interface NotebookOutput {
  type: 'stream' | 'text' | 'html' | 'image' | 'error';
  text?: string;
  html?: string;
  dataUri?: string;
  ename?: string;
  evalue?: string;
}

export interface NotebookCell {
  index: number;
  cellType: 'markdown' | 'code' | 'raw';
  source: string;
  executionCount?: number | null;
  outputs: NotebookOutput[];
}

export interface IpynbPayload {
  kind: 'ipynb';
  meta: FileMeta;
  kernelName: string;
  cells: NotebookCell[];
}

export interface ImagePayload {
  kind: 'image';
  meta: FileMeta;
  dataUri: string;
  mimeType: string;
}

export interface SvgPayload {
  kind: 'svg';
  meta: FileMeta;
  source: string;
  dataUri: string;
}

export interface MediaPayload {
  kind: 'audio' | 'video';
  meta: FileMeta;
  dataUri: string;
  mimeType: string;
}

export interface TextPayload {
  kind: 'text';
  meta: FileMeta;
  content: string;
  truncated: boolean;
  lineCount: number;
  language: string;
}

export interface BinaryPayload {
  kind: 'binary';
  meta: FileMeta;
  hexPreview: string;
  message: string;
}

export type PreviewPayload =
  | SpreadsheetPayload
  | DocxPayload
  | PptxPayload
  | PdfPayload
  | HtmlPayload
  | MarkdownPayload
  | JsonPayload
  | JsonlPayload
  | IpynbPayload
  | ImagePayload
  | SvgPayload
  | MediaPayload
  | TextPayload
  | BinaryPayload;

export interface RecentFileItem {
  path: string;
  name: string;
  ext: string;
  kind: PreviewKind;
  openedAt: number;
}

export interface BookmarkItem {
  label: string;
  path: string;
}

export interface PluginState {
  defaultDirectory: string;
  lastDirectory: string;
  recentFiles: RecentFileItem[];
  bookmarks: BookmarkItem[];
}

export interface LoadFileOptions {
  path: string;
  sheet?: string;
  page?: number;
  pageSize?: number;
  search?: string;
  sortCol?: number | null;
  sortDir?: 'asc' | 'desc' | null;
}
