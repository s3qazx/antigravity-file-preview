import fs from 'node:fs/promises';
import path from 'node:path';
import type { FileMeta, HtmlPayload, MarkdownPayload } from '../../shared/types.js';
import { resolveSafeChildPath, SIZE_LIMITS } from '../security.js';

const IMAGE_MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
};

async function readLocalImageAsDataUri(baseDir: string, ref: string): Promise<string | null> {
  const safePath = resolveSafeChildPath(baseDir, ref);
  if (!safePath) return null;
  const ext = path.extname(safePath).toLowerCase();
  const mime = IMAGE_MIME_MAP[ext];
  if (!mime) return null;
  try {
    const stat = await fs.stat(safePath);
    if (!stat.isFile() || stat.size > SIZE_LIMITS.INLINE_ASSET) return null;
    const buf = await fs.readFile(safePath);
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function readLocalCss(baseDir: string, ref: string): Promise<string | null> {
  const safePath = resolveSafeChildPath(baseDir, ref);
  if (!safePath || path.extname(safePath).toLowerCase() !== '.css') return null;
  try {
    const stat = await fs.stat(safePath);
    if (!stat.isFile() || stat.size > SIZE_LIMITS.INLINE_ASSET) return null;
    return await fs.readFile(safePath, 'utf-8');
  } catch {
    return null;
  }
}

export async function parseHtml(meta: FileMeta): Promise<HtmlPayload> {
  const rawHtml = await fs.readFile(meta.path, 'utf-8');
  const hasScripts = /<script\b/i.test(rawHtml);
  const hasExternalRefs = /(?:src|href)\s*=\s*["']https?:\/\//i.test(rawHtml);

  let inlinedHtml = rawHtml;

  // 1. 内联同目录/子目录的相对 CSS 样式表
  const linkRegex = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi;
  const linkMatches = [...inlinedHtml.matchAll(linkRegex)];
  for (const m of linkMatches) {
    const css = await readLocalCss(meta.dir, m[1]);
    if (css !== null) {
      inlinedHtml = inlinedHtml.replace(m[0], `<style>\n${css}\n</style>`);
    }
  }

  // 2. 内联同目录/子目录的相对图片为 data: URI
  const imgRegex = /(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi;
  const imgMatches = [...inlinedHtml.matchAll(imgRegex)];
  const replaced = new Map<string, string>();
  for (const m of imgMatches) {
    const ref = m[2];
    if (replaced.has(ref)) continue;
    const dataUri = await readLocalImageAsDataUri(meta.dir, ref);
    if (dataUri) replaced.set(ref, dataUri);
  }
  if (replaced.size > 0) {
    inlinedHtml = inlinedHtml.replace(imgRegex, (full, prefix, ref, suffix) => {
      const uri = replaced.get(ref);
      return uri ? `${prefix}${uri}${suffix}` : full;
    });
  }

  return {
    kind: 'html',
    meta,
    inlinedHtml,
    rawHtml,
    hasScripts,
    hasExternalRefs,
  };
}

export async function parseMarkdown(meta: FileMeta): Promise<MarkdownPayload> {
  const source = await fs.readFile(meta.path, 'utf-8');
  const inlineImages: Record<string, string> = {};

  // 匹配 Markdown 图片语法 ![alt](path) 与 HTML <img src="path">
  const refs = new Set<string>();
  for (const m of source.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    refs.add(m[1]);
  }
  for (const m of source.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    refs.add(m[1]);
  }

  for (const ref of refs) {
    const dataUri = await readLocalImageAsDataUri(meta.dir, ref);
    if (dataUri) {
      inlineImages[ref] = dataUri;
    }
  }

  return {
    kind: 'markdown',
    meta,
    source,
    inlineImages,
  };
}
