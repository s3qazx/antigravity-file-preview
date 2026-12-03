import fs from 'node:fs/promises';
import type {
  FileMeta,
  ImagePayload,
  MediaPayload,
  PdfPayload,
  SvgPayload,
} from '../../shared/types.js';
import { SIZE_LIMITS } from '../security.js';

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

export async function parsePdf(meta: FileMeta): Promise<PdfPayload> {
  if (meta.size > SIZE_LIMITS.PDF) {
    throw new Error('PDF 文件超过 25 MB 预览上限');
  }
  const buf = await fs.readFile(meta.path);
  return {
    kind: 'pdf',
    meta,
    base64: buf.toString('base64'),
  };
}

export async function parseImage(meta: FileMeta): Promise<ImagePayload> {
  if (meta.size > SIZE_LIMITS.MEDIA) {
    throw new Error('图片文件超过 20 MB 预览上限');
  }
  const mimeType = MIME_BY_EXT[meta.ext] || 'application/octet-stream';
  const buf = await fs.readFile(meta.path);
  return {
    kind: 'image',
    meta,
    mimeType,
    dataUri: `data:${mimeType};base64,${buf.toString('base64')}`,
  };
}

export async function parseSvg(meta: FileMeta): Promise<SvgPayload> {
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('SVG 文件超过 5 MB 预览上限');
  }
  const source = await fs.readFile(meta.path, 'utf-8');
  const b64 = Buffer.from(source, 'utf-8').toString('base64');
  return {
    kind: 'svg',
    meta,
    source,
    dataUri: `data:image/svg+xml;base64,${b64}`,
  };
}

export async function parseMedia(
  meta: FileMeta,
  mediaKind: 'audio' | 'video',
): Promise<MediaPayload> {
  if (meta.size > SIZE_LIMITS.MEDIA) {
    throw new Error(`媒体文件超过 20 MB 预览上限`);
  }
  const mimeType =
    MIME_BY_EXT[meta.ext] || (mediaKind === 'audio' ? 'audio/mpeg' : 'video/mp4');
  const buf = await fs.readFile(meta.path);
  return {
    kind: mediaKind,
    meta,
    mimeType,
    dataUri: `data:${mimeType};base64,${buf.toString('base64')}`,
  };
}
