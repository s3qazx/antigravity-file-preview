import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import type {
  DocxPayload,
  FileMeta,
  LoadFileOptions,
  SheetSummary,
  SpreadsheetCell,
  SpreadsheetPayload,
} from '../../shared/types.js';
import { SIZE_LIMITS } from '../security.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function quoteSqlIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * 使用 Node.js 22.5+/24 原生内置的 node:sqlite 只读浏览 SQLite 数据库，
 * 复用电子表格多 Sheet（数据表）+ 分页 + 筛选 + 排序渲染器。
 */
export async function parseSqlite(
  meta: FileMeta,
  options: LoadFileOptions,
): Promise<SpreadsheetPayload> {
  // 动态导入内置 node:sqlite，保持对旧 Node 版本的优雅降级
  const sqliteMod = (await import('node:sqlite').catch(() => null)) as {
    DatabaseSync?: new (
      location: string,
      opts?: { readOnly?: boolean; open?: boolean },
    ) => {
      prepare(sql: string): {
        all(...params: unknown[]): Array<Record<string, unknown>>;
        get(...params: unknown[]): Record<string, unknown> | undefined;
      };
      close(): void;
    };
  } | null;

  if (!sqliteMod?.DatabaseSync) {
    throw new Error('当前 Node.js 版本不支持内置 node:sqlite 模块（需要 Node 22.5+）');
  }

  const db = new sqliteMod.DatabaseSync(meta.path, { readOnly: true });
  try {
    const tableRows = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all();

    const sheets: SheetSummary[] = [];
    for (const tr of tableRows) {
      const tName = String(tr.name);
      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteSqlIdent(tName)}`)
        .get();
      const cols = db.prepare(`PRAGMA table_info(${quoteSqlIdent(tName)})`).all();
      sheets.push({
        name: tName,
        rowCount: Number(countRow?.cnt ?? 0) + 1,
        colCount: cols.length,
      });
    }

    const pageSize = Math.min(Math.max(options.pageSize ?? 200, 20), 500);
    const requestedPage = Math.max(options.page ?? 1, 1);
    const search = (options.search ?? '').trim();
    const sortCol = typeof options.sortCol === 'number' ? options.sortCol : null;
    const sortDir = options.sortDir === 'asc' || options.sortDir === 'desc' ? options.sortDir : null;

    if (sheets.length === 0) {
      return {
        kind: 'spreadsheet',
        meta,
        sheets: [],
        activeSheet: '',
        headers: [],
        rows: [],
        merges: [],
        page: 1,
        pageSize,
        totalRows: 0,
        filteredRows: 0,
        totalCols: 0,
        search,
        sortCol: null,
        sortDir: null,
      };
    }

    const activeSheet =
      options.sheet && sheets.some((s) => s.name === options.sheet)
        ? options.sheet
        : sheets[0].name;

    const colInfos = db.prepare(`PRAGMA table_info(${quoteSqlIdent(activeSheet)})`).all();
    const headers = colInfos.map((c) => String(c.name));
    const totalRows = Math.max(
      0,
      (sheets.find((s) => s.name === activeSheet)?.rowCount ?? 1) - 1,
    );

    const whereParts: string[] = [];
    const params: unknown[] = [];
    if (search && headers.length > 0) {
      const escapedSearch = search.replace(/[\\%_]/g, (ch) => `\\${ch}`);
      const likeExpr = headers
        .map((h) => `CAST(${quoteSqlIdent(h)} AS TEXT) LIKE ? ESCAPE '\\'`)
        .join(' OR ');
      whereParts.push(`(${likeExpr})`);
      const pattern = `%${escapedSearch}%`;
      for (let i = 0; i < headers.length; i++) params.push(pattern);
    }
    const whereClause = whereParts.length > 0 ? ` WHERE ${whereParts.join(' AND ')}` : '';

    let filteredRows = totalRows;
    if (whereClause) {
      const cntRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${quoteSqlIdent(activeSheet)}${whereClause}`)
        .get(...params);
      filteredRows = Number(cntRow?.cnt ?? 0);
    }

    const totalPages = Math.max(1, Math.ceil(filteredRows / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    let orderClause = '';
    if (sortCol !== null && sortDir && sortCol >= 0 && sortCol < headers.length) {
      orderClause = ` ORDER BY ${quoteSqlIdent(headers[sortCol])} ${sortDir === 'desc' ? 'DESC' : 'ASC'}`;
    }

    const dataRows = db
      .prepare(
        `SELECT * FROM ${quoteSqlIdent(activeSheet)}${whereClause}${orderClause} LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset);

    const rows: SpreadsheetCell[][] = dataRows.map((record) =>
      headers.map((h) => {
        const val = record[h];
        if (val === null || val === undefined) return { v: 'NULL' };
        if (val instanceof Uint8Array) return { v: `[BLOB ${val.byteLength} B]` };
        return { v: String(val), t: typeof val === 'number' ? 'n' : 's' };
      }),
    );

    return {
      kind: 'spreadsheet',
      meta,
      sheets,
      activeSheet,
      headers,
      rows,
      merges: [],
      page,
      pageSize,
      totalRows,
      filteredRows,
      totalCols: headers.length,
      search,
      sortCol,
      sortDir,
    };
  } finally {
    db.close();
  }
}

async function readZipTextWithLimit(
  fileObj: JSZip.JSZipObject,
  maxBytes: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const stream = fileObj.nodeStream('nodebuffer');
    stream.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        stream.pause();
        reject(new Error('EPUB 章节解压体积超出安全上限'));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks).toString('utf-8'));
      }
    });
    stream.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

/** 复用 JSZip 流式限流解析 EPUB 电子书章节并排版渲染 */
export async function parseEpub(meta: FileMeta): Promise<DocxPayload> {
  const buf = await fs.readFile(meta.path);
  const zip = await JSZip.loadAsync(buf);

  let remainingBytes = 6 * 1024 * 1024; // 整本 EPUB 解压上限 6 MB
  let opfPath = '';
  const containerFile = zip.files['META-INF/container.xml'];
  if (containerFile) {
    const xml = await readZipTextWithLimit(containerFile, Math.min(256 * 1024, remainingBytes));
    remainingBytes -= Buffer.byteLength(xml, 'utf-8');
    const m = /full-path=["']([^"']+)["']/i.exec(xml);
    if (m) opfPath = m[1];
  }

  let title = meta.name;
  const chapterPaths: string[] = [];

  if (opfPath && zip.files[opfPath] && remainingBytes > 0) {
    const opfXml = await readZipTextWithLimit(zip.files[opfPath], Math.min(1024 * 1024, remainingBytes));
    remainingBytes -= Buffer.byteLength(opfXml, 'utf-8');
    const opfDir = path.posix.dirname(opfPath);
    const titleMatch = /<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i.exec(opfXml);
    if (titleMatch) title = titleMatch[1].trim();

    const manifest = new Map<string, string>();
    for (const m of opfXml.matchAll(/<item\b[^>]*id=["']([^"']+)["'][^>]*href=["']([^"']+)["'][^>]*>/gi)) {
      manifest.set(m[1], m[2]);
    }
    for (const m of opfXml.matchAll(/<item\b[^>]*href=["']([^"']+)["'][^>]*id=["']([^"']+)["'][^>]*>/gi)) {
      if (!manifest.has(m[2])) manifest.set(m[2], m[1]);
    }

    for (const m of opfXml.matchAll(/<itemref\b[^>]*idref=["']([^"']+)["'][^>]*>/gi)) {
      const href = manifest.get(m[1]);
      if (href) {
        const joined = opfDir === '.' ? href : path.posix.normalize(`${opfDir}/${href}`);
        chapterPaths.push(joined);
      }
    }
  }

  if (chapterPaths.length === 0) {
    for (const name of Object.keys(zip.files).sort()) {
      if (/\.(xhtml|html|htm)$/i.test(name)) chapterPaths.push(name);
    }
  }

  const maxChapters = 30;
  const sections: string[] = [`<h1>${escapeHtml(title)}</h1>`];
  const plainParts: string[] = [title];

  for (const chPath of chapterPaths.slice(0, maxChapters)) {
    if (remainingBytes <= 0) break;
    const f = zip.files[chPath];
    if (!f || f.dir) continue;
    let html: string;
    try {
      html = await readZipTextWithLimit(f, Math.min(1024 * 1024, remainingBytes));
    } catch {
      break;
    }
    remainingBytes -= Buffer.byteLength(html, 'utf-8');
    const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html);
    const inner = bodyMatch ? bodyMatch[1] : html;
    sections.push(`<section style="margin:18px 0;padding-top:12px;border-top:1px solid #d0d7de;">${inner}</section>`);
    plainParts.push(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
  }

  const warnings: string[] = [];
  if (chapterPaths.length > maxChapters) {
    warnings.push(`电子书共 ${chapterPaths.length} 章，当前展示前 ${maxChapters} 章。`);
  }

  return {
    kind: 'docx',
    meta,
    html: sections.join('\n'),
    plainTextExcerpt: plainParts.join('\n\n').slice(0, 4000),
    warnings,
  };
}

function decodeMimeHeader(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([BQ])\?([^?]+)\?=/gi,
    (_, charset: string, enc: string, payload: string) => {
      try {
        const buf =
          enc.toUpperCase() === 'B'
            ? Buffer.from(payload, 'base64')
            : Buffer.from(
                payload
                  .replace(/_/g, ' ')
                  .replace(/=([0-9A-Fa-f]{2})/g, (__, h) => String.fromCharCode(parseInt(h, 16))),
                'latin1',
              );
        return new TextDecoder(charset.toLowerCase(), { fatal: false }).decode(buf);
      } catch {
        return payload;
      }
    },
  );
}

function decodeTransferBody(rawBody: string, encoding: string, charset: string): string {
  const enc = encoding.trim().toLowerCase();
  const cs = charset.trim().toLowerCase() || 'utf-8';
  let buf: Buffer;
  if (enc === 'base64') {
    buf = Buffer.from(rawBody.replace(/\s+/g, ''), 'base64');
  } else if (enc === 'quoted-printable') {
    const cleaned = rawBody.replace(/=\r?\n/g, '');
    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (cleaned[i] === '=' && /^[0-9a-fA-F]{2}$/.test(cleaned.slice(i + 1, i + 3))) {
        bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        bytes.push(cleaned.charCodeAt(i) & 0xff);
      }
    }
    buf = Buffer.from(bytes);
  } else {
    buf = Buffer.from(rawBody, 'latin1');
  }
  try {
    return new TextDecoder(cs, { fatal: false }).decode(buf);
  } catch {
    return buf.toString('utf-8');
  }
}

function parseMimeHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = decodeMimeHeader(line.slice(idx + 1).trim());
      if (!headers.has(k)) headers.set(k, v);
    }
  }
  return headers;
}

function extractEmlBody(
  headers: Map<string, string>,
  body: string,
  depth = 0,
  budget = { remainingParts: 50 },
): { html?: string; text?: string; attachments: string[]; truncated?: boolean } {
  if (depth > 8 || budget.remainingParts <= 0) {
    return { attachments: [], truncated: true };
  }
  budget.remainingParts--;

  const ct = headers.get('content-type') || 'text/plain; charset=utf-8';
  const cte = headers.get('content-transfer-encoding') || '';
  const cd = headers.get('content-disposition') || '';
  const charsetMatch = /charset=["']?([^;"'\s]+)/i.exec(ct);
  const charset = charsetMatch ? charsetMatch[1] : 'utf-8';

  const boundaryMatch = /boundary=["']?([^;"'\r\n]+)/i.exec(ct);
  if (/^multipart\//i.test(ct) && boundaryMatch) {
    const boundary = boundaryMatch[1].trim();
    const parts = body.split(`--${boundary}`);
    let html: string | undefined;
    let text: string | undefined;
    let truncated = false;
    const attachments: string[] = [];

    for (const part of parts.slice(1)) {
      if (part.startsWith('--')) break;
      if (budget.remainingParts <= 0) {
        truncated = true;
        break;
      }
      const trimmed = part.replace(/^\r?\n/, '');
      const splitIdx = trimmed.search(/\r?\n\r?\n/);
      if (splitIdx < 0) continue;
      const pHeaders = parseMimeHeaders(trimmed.slice(0, splitIdx));
      const pBody = trimmed.slice(splitIdx).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
      const sub = extractEmlBody(pHeaders, pBody, depth + 1, budget);
      if (sub.html && !html) html = sub.html;
      if (sub.text && !text) text = sub.text;
      if (sub.truncated) truncated = true;
      attachments.push(...sub.attachments);
    }
    return { html, text, attachments, truncated };
  }

  const filenameMatch = /filename=["']?([^;"'\r\n]+)/i.exec(cd) || /name=["']?([^;"'\r\n]+)/i.exec(ct);
  if (/attachment/i.test(cd) && filenameMatch) {
    return { attachments: [decodeMimeHeader(filenameMatch[1].trim())] };
  }

  const decoded = decodeTransferBody(body, cte, charset);
  if (/text\/html/i.test(ct)) return { html: decoded, attachments: [] };
  return { text: decoded, attachments: [] };
}

/** 零依赖解析 RFC822 .eml 邮件文件（支持 multipart + base64 / quoted-printable 解码） */
export async function parseEml(meta: FileMeta): Promise<DocxPayload> {
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('EML 文件超过 5 MB 预览上限');
  }
  const raw = await fs.readFile(meta.path, 'latin1');
  const splitIdx = raw.search(/\r?\n\r?\n/);
  const headerBlock = splitIdx >= 0 ? raw.slice(0, splitIdx) : raw;
  const bodyBlock = splitIdx >= 0 ? raw.slice(splitIdx).replace(/^\r?\n\r?\n/, '') : '';

  const headers = parseMimeHeaders(headerBlock);
  const subject = headers.get('subject') || '(无主题)';
  const from = headers.get('from') || '-';
  const to = headers.get('to') || '-';
  const date = headers.get('date') || '-';

  const extracted = extractEmlBody(headers, bodyBlock);
  const attHtml =
    extracted.attachments.length > 0
      ? `<div><strong>附件（${extracted.attachments.length}）：</strong>${escapeHtml(extracted.attachments.join('、'))}</div>`
      : '';

  const metaHtml = `
    <div style="padding:12px 14px;border:1px solid #d0d7de;border-radius:8px;margin-bottom:16px;font-size:13px;">
      <h2 style="margin:0 0 8px 0;">${escapeHtml(subject)}</h2>
      <div><strong>发件人：</strong>${escapeHtml(from)}</div>
      <div><strong>收件人：</strong>${escapeHtml(to)}</div>
      <div><strong>日期：</strong>${escapeHtml(date)}</div>
      ${attHtml}
    </div>
  `;

  const bodyHtml = extracted.html
    ? extracted.html
    : `<pre style="white-space:pre-wrap;font-family:inherit;">${escapeHtml(extracted.text ?? '')}</pre>`;
  const plainBody = extracted.text ?? (extracted.html ? extracted.html.replace(/<[^>]+>/g, ' ') : '');

  return {
    kind: 'docx',
    meta,
    html: `${metaHtml}\n${bodyHtml}`,
    plainTextExcerpt: `Subject: ${subject}\nFrom: ${from}\nTo: ${to}\n\n${plainBody.slice(0, 3000)}`,
    warnings: [],
  };
}

/** 解析 .srt / .vtt 字幕为可搜索时间轴表格 */
export async function parseSubtitle(
  meta: FileMeta,
  options: LoadFileOptions,
): Promise<SpreadsheetPayload> {
  if (meta.size > SIZE_LIMITS.TEXT) {
    throw new Error('字幕文件超过 5 MB 预览上限');
  }
  const raw = (await fs.readFile(meta.path, 'utf-8')).replace(/^\uFEFF/, '');
  const blocks = raw.split(/\r?\n\r?\n+/);
  const allRows: SpreadsheetCell[][] = [];
  let seq = 1;

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0 || lines[0].startsWith('WEBVTT')) continue;

    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;

    const [startRaw, endRaw] = lines[timeIdx].split('-->').map((s) => s.trim().split(/\s+/)[0] || '');
    const text = lines.slice(timeIdx + 1).join('\n');
    allRows.push([{ v: String(seq++), t: 'n' }, { v: startRaw }, { v: endRaw }, { v: text }]);
  }

  const search = (options.search ?? '').trim();
  let working = search
    ? allRows.filter((r) => r.some((c) => c.v.toLowerCase().includes(search.toLowerCase())))
    : allRows;

  const sortCol = typeof options.sortCol === 'number' ? options.sortCol : null;
  const sortDir = options.sortDir === 'asc' || options.sortDir === 'desc' ? options.sortDir : null;
  if (sortCol !== null && sortDir && sortCol >= 0 && sortCol < 4) {
    const factor = sortDir === 'asc' ? 1 : -1;
    working = [...working].sort((a, b) => {
      const av = a[sortCol]?.v ?? '';
      const bv = b[sortCol]?.v ?? '';
      if (sortCol === 0) return (Number(av) - Number(bv)) * factor;
      return av.localeCompare(bv, 'zh-CN', { numeric: true }) * factor;
    });
  }

  const pageSize = Math.min(Math.max(options.pageSize ?? 200, 20), 500);
  const totalPages = Math.max(1, Math.ceil(working.length / pageSize));
  const page = Math.min(Math.max(options.page ?? 1, 1), totalPages);
  const start = (page - 1) * pageSize;

  return {
    kind: 'spreadsheet',
    meta,
    sheets: [{ name: '字幕时间轴', rowCount: allRows.length + 1, colCount: 4 }],
    activeSheet: '字幕时间轴',
    headers: ['序号', '开始时间', '结束时间', '字幕内容'],
    rows: working.slice(start, start + pageSize),
    merges: [],
    page,
    pageSize,
    totalRows: allRows.length,
    filteredRows: working.length,
    totalCols: 4,
    search,
    sortCol,
    sortDir,
  };
}
