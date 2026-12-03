import path from 'node:path';
import {
  type FileMeta,
  FORMAT_CATEGORIES,
  type FormatCategoryId,
  type LoadFileOptions,
  type PreviewKind,
  type PreviewPayload,
} from '../../shared/types.js';
import { resolveReadableFile } from '../security.js';
import { parseTextOrBinary } from './text.js';

export type FileParserFn = (
  meta: FileMeta,
  options: LoadFileOptions,
) => Promise<PreviewPayload>;

export interface ParserRegistration {
  category: FormatCategoryId;
  kind: PreviewKind;
  extensions: string[];
  load: () => Promise<FileParserFn>;
}

export class CategoryDisabledError extends Error {
  constructor(
    public readonly categoryId: FormatCategoryId,
    public readonly categoryLabel: string,
  ) {
    super(`格式分类「${categoryLabel}」当前已关闭`);
    this.name = 'CategoryDisabledError';
  }
}

/**
 * 按分类按需动态加载（Lazy Loading）解析器注册表：
 * 只有当用户开启对应分类开关且实际打开该类文件时，才动态加载该解析模块。
 */
const REGISTRATIONS: ParserRegistration[] = [
  {
    category: 'spreadsheet',
    kind: 'spreadsheet',
    extensions: ['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods', '.csv', '.tsv'],
    load: async () => (await import('./spreadsheet.js')).parseSpreadsheet,
  },
  {
    category: 'office',
    kind: 'docx',
    extensions: ['.docx'],
    load: async () => {
      const [{ tryConvertOfficeToPdf }, { parseDocx }] = await Promise.all([
        import('./office-pdf.js'),
        import('./office.js'),
      ]);
      return async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseDocx(meta);
    },
  },
  {
    category: 'office',
    kind: 'docx',
    extensions: ['.doc', '.wps'],
    load: async () => {
      const [{ tryConvertOfficeToPdf }, { parseDoc }] = await Promise.all([
        import('./office-pdf.js'),
        import('./office.js'),
      ]);
      return async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseDoc(meta);
    },
  },
  {
    category: 'office',
    kind: 'docx',
    extensions: ['.rtf'],
    load: async () => {
      const [{ tryConvertOfficeToPdf }, { parseRtf }] = await Promise.all([
        import('./office-pdf.js'),
        import('./office.js'),
      ]);
      return async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseRtf(meta);
    },
  },
  {
    category: 'office',
    kind: 'pptx',
    extensions: ['.pptx', '.ppt', '.dps'],
    load: async () => {
      const [{ tryConvertOfficeToPdf }, { parsePptx }] = await Promise.all([
        import('./office-pdf.js'),
        import('./office.js'),
      ]);
      return async (meta) => (await tryConvertOfficeToPdf(meta, 'ppt')) ?? parsePptx(meta);
    },
  },
  {
    category: 'pdf',
    kind: 'pdf',
    extensions: ['.pdf'],
    load: async () => (await import('./media.js')).parsePdf,
  },
  {
    category: 'web',
    kind: 'html',
    extensions: ['.html', '.htm'],
    load: async () => (await import('./web.js')).parseHtml,
  },
  {
    category: 'web',
    kind: 'markdown',
    extensions: ['.md', '.markdown', '.mdx'],
    load: async () => (await import('./web.js')).parseMarkdown,
  },
  {
    category: 'data',
    kind: 'json',
    extensions: ['.json', '.jsonc'],
    load: async () => (await import('./structured.js')).parseJson,
  },
  {
    category: 'data',
    kind: 'jsonl',
    extensions: ['.jsonl', '.ndjson'],
    load: async () => (await import('./structured.js')).parseJsonl,
  },
  {
    category: 'data',
    kind: 'ipynb',
    extensions: ['.ipynb'],
    load: async () => (await import('./structured.js')).parseIpynb,
  },
  {
    category: 'media',
    kind: 'svg',
    extensions: ['.svg'],
    load: async () => (await import('./media.js')).parseSvg,
  },
  {
    category: 'media',
    kind: 'image',
    extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico'],
    load: async () => (await import('./media.js')).parseImage,
  },
  {
    category: 'media',
    kind: 'audio',
    extensions: ['.mp3', '.wav', '.ogg', '.m4a', '.flac'],
    load: async () => {
      const { parseMedia } = await import('./media.js');
      return (meta) => parseMedia(meta, 'audio');
    },
  },
  {
    category: 'media',
    kind: 'video',
    extensions: ['.mp4', '.webm'],
    load: async () => {
      const { parseMedia } = await import('./media.js');
      return (meta) => parseMedia(meta, 'video');
    },
  },
  {
    category: 'archive',
    kind: 'archive',
    extensions: ['.zip', '.jar', '.apk', '.whl', '.vsix', '.tar', '.tgz', '.gz', '.7z', '.rar', '.bz2', '.xz', '.zst'],
    load: async () => (await import('./archive.js')).parseArchive,
  },
  {
    category: 'database',
    kind: 'spreadsheet',
    extensions: ['.sqlite', '.sqlite3', '.db'],
    load: async () => (await import('./extras.js')).parseSqlite,
  },
  {
    category: 'ebook',
    kind: 'docx',
    extensions: ['.epub'],
    load: async () => (await import('./extras.js')).parseEpub,
  },
  {
    category: 'ebook',
    kind: 'docx',
    extensions: ['.eml'],
    load: async () => (await import('./extras.js')).parseEml,
  },
  {
    category: 'subtitle',
    kind: 'spreadsheet',
    extensions: ['.srt', '.vtt'],
    load: async () => (await import('./extras.js')).parseSubtitle,
  },
];

const EXT_TO_REG = new Map<string, ParserRegistration>();
const LOADED_PARSERS = new Map<ParserRegistration, FileParserFn>();

for (const reg of REGISTRATIONS) {
  for (const ext of reg.extensions) {
    EXT_TO_REG.set(ext.toLowerCase(), reg);
  }
}

export function detectKindByExt(ext: string): PreviewKind {
  return EXT_TO_REG.get(ext.toLowerCase())?.kind ?? 'text';
}

export function isRichSupportedExt(ext: string): boolean {
  return EXT_TO_REG.has(ext.toLowerCase());
}

export function listSupportedExtensions(): string[] {
  return Array.from(EXT_TO_REG.keys());
}

export async function parseFileByPath(
  options: LoadFileOptions,
  enabledCategories?: Record<FormatCategoryId, boolean>,
): Promise<PreviewPayload> {
  const { resolvedPath, stat } = await resolveReadableFile(options.path);
  const ext = path.extname(resolvedPath).toLowerCase();
  const reg = EXT_TO_REG.get(ext);

  const meta: FileMeta = {
    path: resolvedPath,
    name: path.basename(resolvedPath),
    ext,
    dir: path.dirname(resolvedPath),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    kind: reg?.kind ?? 'text',
  };

  if (reg) {
    if (enabledCategories && enabledCategories[reg.category] === false) {
      const info = FORMAT_CATEGORIES.find((c) => c.id === reg.category);
      throw new CategoryDisabledError(reg.category, info?.label ?? reg.category);
    }
    let parser = LOADED_PARSERS.get(reg);
    if (!parser) {
      parser = await reg.load();
      LOADED_PARSERS.set(reg, parser);
    }
    return parser(meta, options);
  }

  return parseTextOrBinary(meta);
}
