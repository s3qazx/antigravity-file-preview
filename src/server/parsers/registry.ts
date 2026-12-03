import path from 'node:path';
import type { FileMeta, LoadFileOptions, PreviewKind, PreviewPayload } from '../../shared/types.js';
import { resolveReadableFile } from '../security.js';
import { parseImage, parseMedia, parsePdf, parseSvg } from './media.js';
import { parseDoc, parseDocx, parsePptx, parseRtf } from './office.js';
import { tryConvertOfficeToPdf } from './office-pdf.js';
import { parseSpreadsheet } from './spreadsheet.js';
import { parseIpynb, parseJson, parseJsonl } from './structured.js';
import { parseTextOrBinary } from './text.js';
import { parseHtml, parseMarkdown } from './web.js';

export type FileParserFn = (
  meta: FileMeta,
  options: LoadFileOptions,
) => Promise<PreviewPayload>;

export interface ParserRegistration {
  kind: PreviewKind;
  extensions: string[];
  parse: FileParserFn;
}

/**
 * 可扩展解析器注册表：新增任意文件格式只需在此注册扩展名与解析函数。
 */
const REGISTRATIONS: ParserRegistration[] = [
  {
    kind: 'spreadsheet',
    extensions: ['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods', '.csv', '.tsv'],
    parse: parseSpreadsheet,
  },
  {
    kind: 'docx',
    extensions: ['.docx'],
    parse: async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseDocx(meta),
  },
  {
    kind: 'docx',
    extensions: ['.doc', '.wps'],
    parse: async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseDoc(meta),
  },
  {
    kind: 'docx',
    extensions: ['.rtf'],
    parse: async (meta) => (await tryConvertOfficeToPdf(meta, 'word')) ?? parseRtf(meta),
  },
  {
    kind: 'pptx',
    extensions: ['.pptx', '.ppt', '.dps'],
    parse: async (meta) => (await tryConvertOfficeToPdf(meta, 'ppt')) ?? parsePptx(meta),
  },
  {
    kind: 'pdf',
    extensions: ['.pdf'],
    parse: (meta) => parsePdf(meta),
  },
  {
    kind: 'html',
    extensions: ['.html', '.htm'],
    parse: (meta) => parseHtml(meta),
  },
  {
    kind: 'markdown',
    extensions: ['.md', '.markdown', '.mdx'],
    parse: (meta) => parseMarkdown(meta),
  },
  {
    kind: 'json',
    extensions: ['.json', '.jsonc'],
    parse: (meta) => parseJson(meta),
  },
  {
    kind: 'jsonl',
    extensions: ['.jsonl', '.ndjson'],
    parse: parseJsonl,
  },
  {
    kind: 'ipynb',
    extensions: ['.ipynb'],
    parse: (meta) => parseIpynb(meta),
  },
  {
    kind: 'svg',
    extensions: ['.svg'],
    parse: (meta) => parseSvg(meta),
  },
  {
    kind: 'image',
    extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico'],
    parse: (meta) => parseImage(meta),
  },
  {
    kind: 'audio',
    extensions: ['.mp3', '.wav', '.ogg', '.m4a', '.flac'],
    parse: (meta) => parseMedia(meta, 'audio'),
  },
  {
    kind: 'video',
    extensions: ['.mp4', '.webm'],
    parse: (meta) => parseMedia(meta, 'video'),
  },
];

const EXT_TO_REG = new Map<string, ParserRegistration>();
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

export async function parseFileByPath(options: LoadFileOptions): Promise<PreviewPayload> {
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
    return reg.parse(meta, options);
  }
  return parseTextOrBinary(meta);
}
