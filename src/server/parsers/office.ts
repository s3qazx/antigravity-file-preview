import fs from 'node:fs/promises';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import WordExtractor from 'word-extractor';
import type { DocxPayload, FileMeta, PptxPayload, PptxSlide } from '../../shared/types.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractParagraphsFromXml(xml: string): string[] {
  const paragraphs: string[] = [];
  const pMatches = xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? [];
  for (const pXml of pMatches) {
    const tMatches = [...pXml.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)];
    const text = tMatches.map((m) => decodeXmlEntities(m[1])).join('').trim();
    if (text) paragraphs.push(text);
  }
  return paragraphs;
}

function extractTablesFromXml(xml: string): string[][][] {
  const tables: string[][][] = [];
  const tblMatches = xml.match(/<a:tbl\b[\s\S]*?<\/a:tbl>/g) ?? [];
  for (const tblXml of tblMatches) {
    const rows: string[][] = [];
    const trMatches = tblXml.match(/<a:tr\b[\s\S]*?<\/a:tr>/g) ?? [];
    for (const trXml of trMatches) {
      const cells: string[] = [];
      const tcMatches = trXml.match(/<a:tc\b[\s\S]*?<\/a:tc>/g) ?? [];
      for (const tcXml of tcMatches) {
        const cellParagraphs = extractParagraphsFromXml(tcXml);
        cells.push(cellParagraphs.join('\n'));
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push(rows);
  }
  return tables;
}

const RTF_SKIP_DESTINATIONS = new Set([
  'fonttbl',
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'mmathPr',
  'themedata',
  'colorschememapping',
  'datastore',
  'latentstyles',
  'pgdsctbl',
  'header',
  'footer',
  'headerl',
  'headerr',
  'headerf',
  'footerl',
  'footerr',
  'footerf',
  'fldinst',
]);

function codepageToEncoding(cpg: number): string {
  switch (cpg) {
    case 936:
    case 54936:
      return 'gb18030';
    case 950:
      return 'big5';
    case 932:
      return 'shift-jis';
    case 949:
      return 'euc-kr';
    case 65001:
      return 'utf-8';
    case 1252:
    default:
      return 'windows-1252';
  }
}

function decodeRtfToText(raw: string): string {
  let codepage = 936;
  const cpgMatch = /\\ansicpg(\d+)/.exec(raw.slice(0, 2048));
  if (cpgMatch) {
    codepage = Number(cpgMatch[1]);
  }
  const decoder = new TextDecoder(codepageToEncoding(codepage), { fatal: false });

  interface GroupState {
    uc: number;
    skip: boolean;
  }

  const stack: GroupState[] = [{ uc: 1, skip: false }];
  let out = '';
  const hexBytes: number[] = [];

  const flushHex = () => {
    if (hexBytes.length > 0) {
      out += decoder.decode(Uint8Array.from(hexBytes));
      hexBytes.length = 0;
    }
  };

  let i = 0;
  const len = raw.length;
  while (i < len) {
    const ch = raw[i];
    const cur = stack[stack.length - 1];

    if (ch === '{') {
      flushHex();
      stack.push({ uc: cur.uc, skip: cur.skip });
      i++;
      continue;
    }
    if (ch === '}') {
      flushHex();
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }

    if (ch === '\\') {
      i++;
      if (i >= len) break;
      const next = raw[i];

      // 忽略扩展分组 \*
      if (next === '*') {
        flushHex();
        cur.skip = true;
        i++;
        continue;
      }

      // 十六进制转义 \'hh
      if (next === "'") {
        const hex = raw.slice(i + 1, i + 3);
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          if (!cur.skip) hexBytes.push(parseInt(hex, 16));
          i += 3;
          continue;
        }
      }

      flushHex();

      // 转义符号 \\ \{ \} \~ \_ \-
      if (next === '\\' || next === '{' || next === '}') {
        if (!cur.skip) out += next;
        i++;
        continue;
      }
      if (next === '~') {
        if (!cur.skip) out += '\u00A0';
        i++;
        continue;
      }
      if (next === '_') {
        if (!cur.skip) out += '-';
        i++;
        continue;
      }
      if (next === '\r' || next === '\n') {
        if (!cur.skip) out += '\n';
        i++;
        continue;
      }

      // 控制词 \[a-zA-Z]+(-?\d+)?[ ]?
      if (/[a-zA-Z]/.test(next)) {
        let wordStart = i;
        while (i < len && /[a-zA-Z]/.test(raw[i])) i++;
        const word = raw.slice(wordStart, i);

        let numStr = '';
        if (i < len && (raw[i] === '-' || /[0-9]/.test(raw[i]))) {
          const numStart = i;
          if (raw[i] === '-') i++;
          while (i < len && /[0-9]/.test(raw[i])) i++;
          numStr = raw.slice(numStart, i);
        }
        // 控制词后的单个空格是分隔符，不输出
        if (i < len && raw[i] === ' ') i++;

        if (RTF_SKIP_DESTINATIONS.has(word)) {
          cur.skip = true;
          continue;
        }
        if (word === 'uc' && numStr) {
          cur.uc = Math.max(0, Number(numStr));
          continue;
        }
        if (cur.skip) continue;

        if (word === 'u' && numStr) {
          let code = Number(numStr);
          if (code < 0) code += 65536;
          out += String.fromCharCode(code);
          // 跳过紧随其后的 uc 个替代字符
          let skipCount = cur.uc;
          while (skipCount > 0 && i < len) {
            if (raw[i] === '\\' && raw[i + 1] === "'" && /^[0-9a-fA-F]{2}$/.test(raw.slice(i + 2, i + 4))) {
              i += 4;
            } else if (raw[i] === '{' || raw[i] === '}') {
              break;
            } else {
              i++;
            }
            skipCount--;
          }
          continue;
        }
        if (word === 'par' || word === 'line' || word === 'row') {
          out += '\n';
        } else if (word === 'tab' || word === 'cell') {
          out += '\t';
        } else if (word === 'emdash') {
          out += '—';
        } else if (word === 'endash') {
          out += '–';
        } else if (word === 'lquote') {
          out += '‘';
        } else if (word === 'rquote') {
          out += '’';
        } else if (word === 'ldblquote') {
          out += '“';
        } else if (word === 'rdblquote') {
          out += '”';
        }
        continue;
      }

      i++;
      continue;
    }

    flushHex();
    if (!cur.skip) out += ch;
    i++;
  }

  flushHex();
  return out;
}

export async function parseRtf(meta: FileMeta): Promise<DocxPayload> {
  const buf = await fs.readFile(meta.path);
  const raw = buf.toString('latin1');
  const plainText = decodeRtfToText(raw).trim();

  const htmlParts: string[] = [];
  const lines = plainText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (i === 0 && line.length <= 48) {
      htmlParts.push(`<h2>${escapeHtml(line)}</h2>`);
    } else if (/^(第[一二三四五六七八九十百千\d]+[章节部分]|附件\s*\d*)/.test(line) && line.length <= 40) {
      htmlParts.push(`<h3>${escapeHtml(line)}</h3>`);
    } else {
      htmlParts.push(`<p>${escapeHtml(line).replace(/\t/g, '&emsp;&emsp;')}</p>`);
    }
  }

  return {
    kind: 'docx',
    meta,
    html: htmlParts.join('\n') || '<p>（未在 RTF 文档中提取到正文文本）</p>',
    plainTextExcerpt: plainText.slice(0, 4000),
    warnings: [],
  };
}

export async function parseDoc(meta: FileMeta): Promise<DocxPayload> {
  const extractor = new WordExtractor();
  const doc = await extractor.extract(meta.path);
  const body = (doc.getBody() || '').trim();
  const headers = (doc.getHeaders({ includeFooters: false }) || '').trim();
  const footers = (doc.getFooters() || '').trim();
  const footnotes = (doc.getFootnotes() || '').trim();

  const htmlParts: string[] = [];
  if (headers) {
    htmlParts.push(`<div style="color:#8c959f;font-size:12px;border-bottom:1px solid #d0d7de;padding-bottom:6px;margin-bottom:14px;">${escapeHtml(headers).replace(/\r?\n/g, '<br/>')}</div>`);
  }

  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    // 首行较短文本按主标题渲染，其余按正文段落渲染
    if (i === 0 && line.length <= 48) {
      htmlParts.push(`<h2>${escapeHtml(line)}</h2>`);
    } else if (/^(第[一二三四五六七八九十百千\d]+[章节部分]|附件\s*\d*)/.test(line) && line.length <= 40) {
      htmlParts.push(`<h3>${escapeHtml(line)}</h3>`);
    } else {
      htmlParts.push(`<p>${escapeHtml(line)}</p>`);
    }
  }

  if (footnotes) {
    htmlParts.push(`<hr/><section><h4>脚注</h4><p>${escapeHtml(footnotes).replace(/\r?\n/g, '<br/>')}</p></section>`);
  }
  if (footers) {
    htmlParts.push(`<div style="color:#8c959f;font-size:12px;border-top:1px solid #d0d7de;padding-top:6px;margin-top:16px;">${escapeHtml(footers).replace(/\r?\n/g, '<br/>')}</div>`);
  }

  return {
    kind: 'docx',
    meta,
    html: htmlParts.join('\n') || '<p>（未在文档中提取到正文文本）</p>',
    plainTextExcerpt: body.slice(0, 4000),
    warnings: ['旧版 Word (.doc) 二进制文档以纯文本结构化排版模式预览（复杂表格/图片可能被简化）。'],
  };
}

export async function parseDocx(meta: FileMeta): Promise<DocxPayload> {
  const buffer = await fs.readFile(meta.path);
  const [htmlRes, rawRes] = await Promise.all([
    mammoth.convertToHtml({ buffer }),
    mammoth.extractRawText({ buffer }),
  ]);

  return {
    kind: 'docx',
    meta,
    html: htmlRes.value,
    plainTextExcerpt: rawRes.value.slice(0, 4000),
    warnings: htmlRes.messages.map((m) => m.message).slice(0, 10),
  };
}

export async function parsePptx(meta: FileMeta): Promise<PptxPayload> {
  const buffer = await fs.readFile(meta.path);
  const zip = await JSZip.loadAsync(buffer);

  const slideFiles = Object.keys(zip.files)
    .map((name) => {
      const match = /^ppt\/slides\/slide(\d+)\.xml$/i.exec(name);
      return match ? { name, index: Number(match[1]) } : null;
    })
    .filter((item): item is { name: string; index: number } => item !== null)
    .sort((a, b) => a.index - b.index);

  const slides: PptxSlide[] = [];
  for (const slideFile of slideFiles) {
    const slideXml = await zip.files[slideFile.name].async('text');
    const tables = extractTablesFromXml(slideXml);
    // 剔除表格后再提取正文段落，避免表格文字重复出现
    const xmlWithoutTables = slideXml.replace(/<a:tbl\b[\s\S]*?<\/a:tbl>/g, '');
    const allParagraphs = extractParagraphsFromXml(xmlWithoutTables);
    const title = allParagraphs[0] || `Slide ${slideFile.index}`;
    const paragraphs = allParagraphs.slice(1);

    let notes = '';
    const notesPath = `ppt/notesSlides/notesSlide${slideFile.index}.xml`;
    if (zip.files[notesPath]) {
      const notesXml = await zip.files[notesPath].async('text');
      notes = extractParagraphsFromXml(notesXml).join('\n');
    }

    slides.push({
      index: slideFile.index,
      title,
      paragraphs,
      tables,
      notes,
    });
  }

  return {
    kind: 'pptx',
    meta,
    slides,
  };
}
