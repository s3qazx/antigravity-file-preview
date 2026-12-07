export type FormatCategoryId =
  | 'spreadsheet'
  | 'office'
  | 'pdf'
  | 'web'
  | 'data'
  | 'media'
  | 'archive'
  | 'database'
  | 'ebook'
  | 'subtitle';

export interface FormatCategoryInfo {
  id: FormatCategoryId;
  label: string;
  description: string;
  extensions: string[];
  defaultEnabled: boolean;
}

export const FORMAT_CATEGORIES: FormatCategoryInfo[] = [
  {
    id: 'spreadsheet',
    label: '电子表格',
    description: 'Excel、ODS、CSV、TSV 多 Sheet 表格与公式',
    extensions: ['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods', '.csv', '.tsv'],
    defaultEnabled: true,
  },
  {
    id: 'office',
    label: '办公文档',
    description: 'Word、RTF、WPS、PowerPoint 原版排版',
    extensions: ['.doc', '.docx', '.rtf', '.wps', '.ppt', '.pptx', '.dps'],
    defaultEnabled: true,
  },
  {
    id: 'pdf',
    label: 'PDF 文档',
    description: '内置 pdf.js Canvas 逐页渲染与缩放',
    extensions: ['.pdf'],
    defaultEnabled: true,
  },
  {
    id: 'web',
    label: '网页与 Markdown',
    description: 'HTML 隔离渲染与 Markdown 排版',
    extensions: ['.html', '.htm', '.md', '.markdown', '.mdx'],
    defaultEnabled: true,
  },
  {
    id: 'data',
    label: '结构化数据',
    description: 'JSON 树、JSONL 表格、Jupyter Notebook',
    extensions: ['.json', '.jsonc', '.jsonl', '.ndjson', '.ipynb'],
    defaultEnabled: true,
  },
  {
    id: 'media',
    label: '图片与音视频',
    description: '常见图片、SVG 源码、音频与视频播放',
    extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svg', '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.mp4', '.webm'],
    defaultEnabled: true,
  },
  {
    id: 'archive',
    label: '压缩包归档',
    description: 'ZIP/TAR/GZ/7Z/RAR 清单与包内在线预览',
    extensions: ['.zip', '.jar', '.apk', '.whl', '.vsix', '.tar', '.tgz', '.gz', '.7z', '.rar', '.bz2', '.xz', '.zst'],
    defaultEnabled: true,
  },
  {
    id: 'database',
    label: 'SQLite 数据库',
    description: '只读浏览 SQLite 数据表与分页查询',
    extensions: ['.sqlite', '.sqlite3', '.db'],
    defaultEnabled: true,
  },
  {
    id: 'ebook',
    label: '电子书与邮件',
    description: 'EPUB 电子书章节阅读、EML 邮件预览',
    extensions: ['.epub', '.eml'],
    defaultEnabled: true,
  },
  {
    id: 'subtitle',
    label: '字幕时间轴',
    description: 'SRT / WebVTT 字幕时间轴表格预览',
    extensions: ['.srt', '.vtt'],
    defaultEnabled: false,
  },
];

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
  | 'archive'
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

export interface ArchiveEntry {
  path: string;
  name: string;
  isDirectory: boolean;
  size: number;
  compressedSize?: number;
  mtimeMs?: number;
  kind?: PreviewKind;
}

export interface ArchivePayload {
  kind: 'archive';
  meta: FileMeta;
  format: string;
  engine: string;
  entries: ArchiveEntry[];
  totalFiles: number;
  totalDirs: number;
  totalUncompressedSize: number;
  truncated: boolean;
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
  | ArchivePayload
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
  enabledCategories: Record<FormatCategoryId, boolean>;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  channel: 'git' | 'zip' | 'dev_readonly';
  canAutoUpdate: boolean;
  reason?: string;
  repoUrl: string;
  checkedAt: number;
}

export interface UpdateApplyResult {
  ok: boolean;
  channel: 'git' | 'zip';
  previousVersion: string;
  newVersion: string;
  restartedMcp: boolean;
  message: string;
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

export type OpenWithMode = 'default' | 'picker' | 'reveal' | 'app';

export interface OpenWithAppInfo {
  id: string;
  name: string;
  exeName: string;
  isDefault?: boolean;
  iconDataUri?: string;
}

export interface OpenWithListResult {
  filePath: string;
  fileName: string;
  ext: string;
  defaultAppName?: string;
  defaultAppIcon?: string;
  apps: OpenWithAppInfo[];
  supportsPicker: boolean;
  revealLabel: string;
  defaultBlockedReason?: string;
}

export interface OpenWithLaunchResult {
  ok: boolean;
  mode: OpenWithMode;
  appName: string;
  filePath: string;
}
