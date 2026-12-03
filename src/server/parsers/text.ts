import fs from 'node:fs/promises';
import type { BinaryPayload, FileMeta, TextPayload } from '../../shared/types.js';

const MAX_TEXT_READ_BYTES = 1024 * 1024; // 1 MB 文本截断预览

function isLikelyBinary(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  let suspicious = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = buf[i];
    if (b === 0) return true;
    if (b < 7 || (b > 13 && b < 32)) suspicious++;
  }
  return sampleLen > 0 && suspicious / sampleLen > 0.2;
}

function formatHexDump(buf: Buffer, maxBytes = 512): string {
  const len = Math.min(buf.length, maxBytes);
  const lines: string[] = [];
  for (let offset = 0; offset < len; offset += 16) {
    const hexParts: string[] = [];
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      if (offset + i < len) {
        const b = buf[offset + i];
        hexParts.push(b.toString(16).padStart(2, '0'));
        ascii += b >= 32 && b <= 126 ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
      }
    }
    const addr = offset.toString(16).padStart(8, '0');
    lines.push(`${addr}  ${hexParts.slice(0, 8).join(' ')}  ${hexParts.slice(8).join(' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}

export async function parseTextOrBinary(meta: FileMeta): Promise<TextPayload | BinaryPayload> {
  const fh = await fs.open(meta.path, 'r');
  try {
    const readSize = Math.min(meta.size, MAX_TEXT_READ_BYTES);
    const buf = Buffer.alloc(readSize);
    const { bytesRead } = await fh.read(buf, 0, readSize, 0);
    const slice = buf.subarray(0, bytesRead);

    if (isLikelyBinary(slice)) {
      return {
        kind: 'binary',
        meta: { ...meta, kind: 'binary' },
        hexPreview: formatHexDump(slice),
        message: '暂未针对该二进制格式注册专用渲染器，已显示前 512 字节十六进制头信息。',
      };
    }

    const content = slice.toString('utf-8');
    const lineCount = content === '' ? 0 : content.split(/\r?\n/).length;
    return {
      kind: 'text',
      meta: { ...meta, kind: 'text' },
      content,
      truncated: meta.size > MAX_TEXT_READ_BYTES,
      lineCount,
      language: meta.ext.replace(/^\./, '') || 'text',
    };
  } finally {
    await fh.close();
  }
}
