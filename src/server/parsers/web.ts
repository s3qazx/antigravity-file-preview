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

async function readLocalImageAsDataUri(
  baseDir: string,
  ref: string,
  budget: { remaining: number },
): Promise<string | null> {
  const safePath = await resolveSafeChildPath(baseDir, ref);
  if (!safePath) return null;
  const ext = path.extname(safePath).toLowerCase();
  const mime = IMAGE_MIME_MAP[ext];
  if (!mime) return null;
  try {
    const stat = await fs.stat(safePath);
    if (!stat.isFile() || stat.size > SIZE_LIMITS.INLINE_ASSET || stat.size > budget.remaining) {
      return null;
    }
    const buf = await fs.readFile(safePath);
    budget.remaining -= buf.length;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function readLocalCss(
  baseDir: string,
  ref: string,
  budget: { remaining: number },
): Promise<string | null> {
  const safePath = await resolveSafeChildPath(baseDir, ref);
  if (!safePath || path.extname(safePath).toLowerCase() !== '.css') return null;
  try {
    const stat = await fs.stat(safePath);
    if (!stat.isFile() || stat.size > SIZE_LIMITS.INLINE_ASSET || stat.size > budget.remaining) {
      return null;
    }
    const css = await fs.readFile(safePath, 'utf-8');
    budget.remaining -= stat.size;
    return css;
  } catch {
    return null;
  }
}

export async function parseHtml(meta: FileMeta): Promise<HtmlPayload> {
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('HTML 文件超过 5 MB 预览上限');
  }
  const rawHtml = await fs.readFile(meta.path, 'utf-8');
  const hasScripts = /<script\b/i.test(rawHtml);
  const hasExternalRefs = /(?:src|href)\s*=\s*["']https?:\/\//i.test(rawHtml);

  const budget = { remaining: SIZE_LIMITS.INLINE_TOTAL };
  let inlinedHtml = rawHtml;

  // 1. 内联同目录/子目录的相对 CSS 样式表（回调替换防止 $& 元字符破坏与 </style 逃逸）
  const linkRegex = /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*\/?>/gi;
  const linkMatches = [...inlinedHtml.matchAll(linkRegex)];
  for (const m of linkMatches) {
    const css = await readLocalCss(meta.dir, m[1], budget);
    if (css !== null) {
      const safeCss = css.replace(/<\/style/gi, '<\\/style');
      inlinedHtml = inlinedHtml.replace(m[0], () => `<style>\n${safeCss}\n</style>`);
    }
  }

  // 2. 内联同目录/子目录的相对图片为 data: URI
  const imgRegex = /(<img\b[^>]*\bsrc=["'])([^"']+)(["'][^>]*>)/gi;
  const imgMatches = [...inlinedHtml.matchAll(imgRegex)];
  const replaced = new Map<string, string>();
  for (const m of imgMatches) {
    const ref = m[2];
    if (replaced.has(ref)) continue;
    const dataUri = await readLocalImageAsDataUri(meta.dir, ref, budget);
    if (dataUri) replaced.set(ref, dataUri);
  }
  if (replaced.size > 0) {
    let remainingExpandChars = SIZE_LIMITS.INLINE_TOTAL * 2;
    inlinedHtml = inlinedHtml.replace(imgRegex, (full, prefix, ref, suffix) => {
      const uri = replaced.get(ref);
      if (!uri) return full;
      const addedChars = uri.length - ref.length;
      if (addedChars > remainingExpandChars) return full;
      remainingExpandChars -= Math.max(0, addedChars);
      return `${prefix}${uri}${suffix}`;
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
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('Markdown 文件超过 5 MB 预览上限');
  }
  const source = await fs.readFile(meta.path, 'utf-8');
  const inlineImages: Record<string, string> = {};
  const budget = { remaining: SIZE_LIMITS.INLINE_TOTAL };

  const refs = new Set<string>();
  for (const m of source.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    refs.add(m[1]);
  }
  for (const m of source.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    refs.add(m[1]);
  }

  for (const ref of refs) {
    const dataUri = await readLocalImageAsDataUri(meta.dir, ref, budget);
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
