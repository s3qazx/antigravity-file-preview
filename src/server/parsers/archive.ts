import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import JSZip from 'jszip';
import type { ArchiveEntry, ArchivePayload, FileMeta, PreviewKind } from '../../shared/types.js';
import { isSensitivePath, resolveReadableFile } from '../security.js';

const execFileAsync = promisify(execFile);
const MAX_ARCHIVE_ENTRIES = 2000;
const MAX_ENTRY_EXTRACT_BYTES = 20 * 1024 * 1024; // 单条目最大解压 20 MB（防 Zip Bomb）
const MAX_TAR_GZ_INFLATE_BYTES = 60 * 1024 * 1024; // .tar.gz 解压内存上限 60 MB
const MAX_ARCHIVE_CACHE_FILES = 40;

async function readZipEntryWithLimit(
  fileObj: JSZip.JSZipObject,
  maxBytes: number,
): Promise<Buffer> {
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
        reject(new Error(`解压后文件体积超过 ${(maxBytes / (1024 * 1024)).toFixed(0)} MB 安全上限`));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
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

const ZIP_EXTS = new Set(['.zip', '.jar', '.apk', '.whl', '.vsix']);
const TAR_GZ_EXTS = new Set(['.tar', '.tgz', '.gz']);
const EXTERNAL_ARCHIVE_EXTS = new Set(['.7z', '.rar', '.bz2', '.xz', '.zst']);

function getArchiveCacheDir(): string {
  const base =
    process.env.FILE_PREVIEW_DATA_DIR && process.env.FILE_PREVIEW_DATA_DIR.trim()
      ? path.resolve(process.env.FILE_PREVIEW_DATA_DIR)
      : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview', '.data');
  return path.join(base, 'archive-cache');
}

async function pruneArchiveCache(cacheDir: string): Promise<void> {
  try {
    const names = await fs.readdir(cacheDir);
    if (names.length <= MAX_ARCHIVE_CACHE_FILES) return;
    const stats = await Promise.all(
      names.map(async (name) => {
        const full = path.join(cacheDir, name);
        const st = await fs.stat(full).catch(() => null);
        return st ? { full, mtimeMs: st.mtimeMs } : null;
      }),
    );
    const sorted = stats
      .filter((x): x is { full: string; mtimeMs: number } => x !== null)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    const toDelete = sorted.slice(0, Math.max(0, sorted.length - MAX_ARCHIVE_CACHE_FILES));
    await Promise.all(toDelete.map((item) => fs.unlink(item.full).catch(() => {})));
  } catch {
    // 忽略缓存清理异常
  }
}

function normalizeEntryPath(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function validateSafeEntryPath(entryPath: string): string {
  const norm = normalizeEntryPath(entryPath);
  if (!norm) throw new Error('压缩包条目路径不能为空');
  if (norm.startsWith('-') || norm.startsWith('@') || /[*?[\]\r\n\0]/.test(norm)) {
    throw new Error(`出于安全策略，已拦截含危险前缀或通配符的条目路径：${entryPath}`);
  }
  const parts = norm.split('/');
  if (parts.some((p) => p === '..' || p === '' || p.includes('\0'))) {
    throw new Error(`出于安全策略，已拦截非法压缩包路径：${entryPath}`);
  }
  if (isSensitivePath(norm)) {
    throw new Error(`出于安全策略，已拦截压缩包内的敏感文件：${path.basename(norm)}`);
  }
  return norm;
}

function guessEntryKind(ext: string): PreviewKind {
  const lower = ext.toLowerCase();
  if (['.xlsx', '.xls', '.xlsm', '.xlsb', '.ods', '.csv', '.tsv'].includes(lower)) return 'spreadsheet';
  if (['.doc', '.docx', '.rtf', '.wps'].includes(lower)) return 'docx';
  if (['.ppt', '.pptx', '.dps'].includes(lower)) return 'pptx';
  if (lower === '.pdf') return 'pdf';
  if (['.html', '.htm'].includes(lower)) return 'html';
  if (['.md', '.markdown', '.mdx'].includes(lower)) return 'markdown';
  if (['.json', '.jsonc'].includes(lower)) return 'json';
  if (['.jsonl', '.ndjson'].includes(lower)) return 'jsonl';
  if (lower === '.ipynb') return 'ipynb';
  if (lower === '.svg') return 'svg';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico'].includes(lower)) return 'image';
  if (['.mp3', '.wav', '.ogg', '.m4a', '.flac'].includes(lower)) return 'audio';
  if (['.mp4', '.webm'].includes(lower)) return 'video';
  if (ZIP_EXTS.has(lower) || TAR_GZ_EXTS.has(lower) || EXTERNAL_ARCHIVE_EXTS.has(lower)) return 'archive';
  return 'text';
}

function sortEntries(entries: ArchiveEntry[]): ArchiveEntry[] {
  return entries.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.path.localeCompare(b.path, 'zh-CN', { numeric: true });
  });
}

function buildPayload(
  meta: FileMeta,
  format: string,
  engine: string,
  rawEntries: ArchiveEntry[],
): ArchivePayload {
  const sorted = sortEntries(rawEntries);
  let totalFiles = 0;
  let totalDirs = 0;
  let totalUncompressedSize = 0;
  for (const e of sorted) {
    if (e.isDirectory) {
      totalDirs++;
    } else {
      totalFiles++;
      totalUncompressedSize += e.size;
    }
  }
  return {
    kind: 'archive',
    meta: { ...meta, kind: 'archive' },
    format,
    engine,
    entries: sorted.slice(0, MAX_ARCHIVE_ENTRIES),
    totalFiles,
    totalDirs,
    totalUncompressedSize,
    truncated: sorted.length > MAX_ARCHIVE_ENTRIES,
  };
}

/** 轻量级纯 JS POSIX/USTAR tar 解析器 */
function parseTarBuffer(buf: Buffer): Array<{ entry: ArchiveEntry; dataStart: number; dataSize: number }> {
  const items: Array<{ entry: ArchiveEntry; dataStart: number; dataSize: number }> = [];
  let offset = 0;
  let paxPath: string | null = null;

  while (offset + 512 <= buf.length) {
    const header = buf.subarray(offset, offset + 512);
    // 全零块表示归档结束
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const nameRaw = header.subarray(0, 100).toString('utf-8').replace(/\0.*$/, '');
    const prefixRaw = header.subarray(345, 500).toString('utf-8').replace(/\0.*$/, '');
    const sizeOctal = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const mtimeOctal = header.subarray(136, 148).toString('ascii').replace(/\0.*$/, '').trim();
    const typeFlag = String.fromCharCode(header[156]);

    const size = /^[0-7]+$/.test(sizeOctal) ? parseInt(sizeOctal, 8) : 0;
    if (!Number.isSafeInteger(size) || size < 0) break;
    const mtimeMs = /^[0-7]+$/.test(mtimeOctal) ? parseInt(mtimeOctal, 8) * 1000 : undefined;
    const dataStart = offset + 512;
    if (dataStart + size > buf.length) break;
    const blocks = Math.ceil(size / 512);
    const nextOffset = dataStart + blocks * 512;
    if (nextOffset <= offset) break;
    offset = nextOffset;

    // 跳过符号链接/硬链接/设备节点等非普通文件条目
    if (typeFlag === '1' || typeFlag === '2' || typeFlag === '3' || typeFlag === '4' || typeFlag === '6') {
      paxPath = null;
      continue;
    }

    // 处理 GNU LongName ('L') 或 PAX ('x') 扩展长文件名
    if (typeFlag === 'L') {
      paxPath = buf.subarray(dataStart, dataStart + size).toString('utf-8').replace(/\0.*$/, '');
      continue;
    }
    if (typeFlag === 'x' || typeFlag === 'g') {
      const paxText = buf.subarray(dataStart, dataStart + size).toString('utf-8');
      const m = / path=([^\n]+)/.exec(paxText);
      if (m) paxPath = m[1];
      continue;
    }

    const fullRaw = paxPath ?? (prefixRaw ? `${prefixRaw}/${nameRaw}` : nameRaw);
    paxPath = null;
    const normPath = normalizeEntryPath(fullRaw);
    if (!normPath) continue;

    const isDirectory = typeFlag === '5' || fullRaw.endsWith('/');
    const baseName = path.posix.basename(normPath);
    const ext = isDirectory ? '' : path.posix.extname(baseName);

    items.push({
      entry: {
        path: normPath,
        name: baseName,
        isDirectory,
        size: isDirectory ? 0 : size,
        mtimeMs,
        kind: isDirectory ? undefined : guessEntryKind(ext),
      },
      dataStart,
      dataSize: size,
    });
  }

  return items;
}

async function findSevenZipBin(): Promise<string | null> {
  const candidates =
    process.platform === 'win32'
      ? [
          '7z',
          'C:\\Program Files\\7-Zip\\7z.exe',
          'C:\\Program Files (x86)\\7-Zip\\7z.exe',
        ]
      : ['7z', '7zz'];

  for (const bin of candidates) {
    if (bin.includes('\\') || bin.includes('/')) {
      try {
        await fs.access(bin);
        return bin;
      } catch {
        continue;
      }
    }
    try {
      await execFileAsync(bin, ['i'], { timeout: 3000, windowsHide: true });
      return bin;
    } catch {
      continue;
    }
  }
  return null;
}

async function listWithSevenZip(bin: string, archivePath: string): Promise<ArchiveEntry[]> {
  const { stdout } = await execFileAsync(bin, ['l', '-slt', '-sccUTF-8', archivePath], {
    timeout: 20_000,
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
  });

  const blocks = stdout.split(/\r?\n\r?\n/);
  const entries: ArchiveEntry[] = [];
  let inList = false;

  for (const block of blocks) {
    if (block.includes('----------')) {
      inList = true;
      const afterDash = block.split('----------').pop() ?? '';
      if (!afterDash.trim()) continue;
    }
    if (!inList) continue;

    const map = new Map<string, string>();
    for (const line of block.split(/\r?\n/)) {
      const idx = line.indexOf(' = ');
      if (idx > 0) {
        map.set(line.slice(0, idx).trim(), line.slice(idx + 3).trim());
      }
    }

    const rawPath = map.get('Path');
    if (!rawPath) continue;
    const normPath = normalizeEntryPath(rawPath);
    if (!normPath) continue;

    const isDirectory = map.get('Folder') === '+' || (map.get('Attributes') ?? '').startsWith('D');
    const size = Number(map.get('Size') ?? 0) || 0;
    const packed = Number(map.get('Packed Size') ?? 0);
    const modStr = map.get('Modified');
    const mtimeMs = modStr ? Date.parse(modStr) || undefined : undefined;
    const baseName = path.posix.basename(normPath);
    const ext = isDirectory ? '' : path.posix.extname(baseName);

    entries.push({
      path: normPath,
      name: baseName,
      isDirectory,
      size: isDirectory ? 0 : size,
      compressedSize: Number.isFinite(packed) ? packed : undefined,
      mtimeMs,
      kind: isDirectory ? undefined : guessEntryKind(ext),
    });
  }

  return entries;
}

async function listWithSystemTar(archivePath: string): Promise<ArchiveEntry[]> {
  const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const { stdout } = await execFileAsync(tarBin, ['-tf', archivePath], {
    timeout: 20_000,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
  });

  const entries: ArchiveEntry[] = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const isDirectory = line.endsWith('/');
    const normPath = normalizeEntryPath(line);
    if (!normPath) continue;
    const baseName = path.posix.basename(normPath);
    const ext = isDirectory ? '' : path.posix.extname(baseName);
    entries.push({
      path: normPath,
      name: baseName,
      isDirectory,
      size: 0,
      kind: isDirectory ? undefined : guessEntryKind(ext),
    });
  }
  return entries;
}

export async function parseArchive(meta: FileMeta): Promise<ArchivePayload> {
  const lowerName = meta.name.toLowerCase();

  // 1. ZIP 家族（纯 JS jszip）
  if (ZIP_EXTS.has(meta.ext)) {
    const buf = await fs.readFile(meta.path);
    const zip = await JSZip.loadAsync(buf);
    const entries: ArchiveEntry[] = [];
    for (const [rawPath, fileObj] of Object.entries(zip.files)) {
      const normPath = normalizeEntryPath(rawPath);
      if (!normPath) continue;
      const baseName = path.posix.basename(normPath);
      const ext = fileObj.dir ? '' : path.posix.extname(baseName);
      const internalData = (fileObj as unknown as { _data?: { uncompressedSize?: number; compressedSize?: number } })._data;
      entries.push({
        path: normPath,
        name: baseName,
        isDirectory: fileObj.dir,
        size: fileObj.dir ? 0 : internalData?.uncompressedSize ?? 0,
        compressedSize: internalData?.compressedSize,
        mtimeMs: fileObj.date ? fileObj.date.getTime() : undefined,
        kind: fileObj.dir ? undefined : guessEntryKind(ext),
      });
    }
    return buildPayload(meta, meta.ext.slice(1).toUpperCase(), 'jszip', entries);
  }

  // 2. TAR / TAR.GZ / TGZ / 单文件 GZ（纯 JS zlib + USTAR，带解压体积上限防 Zip Bomb）
  if (TAR_GZ_EXTS.has(meta.ext)) {
    const rawBuf = await fs.readFile(meta.path);
    const isTarGz = lowerName.endsWith('.tar.gz') || meta.ext === '.tgz';
    if (meta.ext === '.tar' || isTarGz) {
      const tarBuf = isTarGz
        ? zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_TAR_GZ_INFLATE_BYTES })
        : rawBuf;
      const parsed = parseTarBuffer(tarBuf);
      return buildPayload(
        meta,
        isTarGz ? 'TAR.GZ' : 'TAR',
        'node:zlib + ustar',
        parsed.map((p) => p.entry),
      );
    }
    // 普通单文件 .gz
    const innerName = meta.name.replace(/\.gz$/i, '') || 'content';
    const inflated = zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_ENTRY_EXTRACT_BYTES });
    const ext = path.extname(innerName);
    return buildPayload(meta, 'GZIP', 'node:zlib', [
      {
        path: innerName,
        name: innerName,
        isDirectory: false,
        size: inflated.length,
        compressedSize: meta.size,
        mtimeMs: meta.mtimeMs,
        kind: guessEntryKind(ext),
      },
    ]);
  }

  // 3. 7Z / RAR / TAR.XZ / TAR.BZ2 / TAR.ZST（优先本机 7z，其次系统 bsdtar）
  const sevenZip = await findSevenZipBin();
  if (sevenZip) {
    const entries = await listWithSevenZip(sevenZip, meta.path);
    return buildPayload(meta, meta.ext.slice(1).toUpperCase(), '7-Zip', entries);
  }

  try {
    const entries = await listWithSystemTar(meta.path);
    return buildPayload(meta, meta.ext.slice(1).toUpperCase(), 'bsdtar', entries);
  } catch {
    throw new Error(
      `暂无法解析 ${meta.ext} 压缩包：未检测到 7-Zip (7z) 或支持的系统 tar 工具。`,
    );
  }
}

/**
 * 将压缩包内单个文件只读提取到隔离缓存目录，返回可交给 parseFileByPath 渲染的临时文件路径。
 */
export async function extractArchiveEntryToCache(
  archiveRawPath: string,
  entryRawPath: string,
): Promise<{ extractedPath: string; entryPath: string; archivePath: string }> {
  const { resolvedPath: archivePath, stat } = await resolveReadableFile(archiveRawPath);
  const entryPath = validateSafeEntryPath(entryRawPath);
  const ext = path.extname(archivePath).toLowerCase();
  const lowerName = path.basename(archivePath).toLowerCase();

  const cacheDir = getArchiveCacheDir();
  await fs.mkdir(cacheDir, { recursive: true });

  const hash = crypto
    .createHash('sha256')
    .update(`${archivePath}::${stat.mtimeMs}::${stat.size}::${entryPath}`)
    .digest('hex')
    .slice(0, 20);
  const safeBase = path.posix.basename(entryPath).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'entry';
  const extractedPath = path.join(cacheDir, `${hash}_${safeBase}`);

  try {
    const cachedStat = await fs.stat(extractedPath);
    if (cachedStat.isFile()) {
      return { extractedPath, entryPath, archivePath };
    }
  } catch {
    // 未命中缓存
  }

  let dataBuf: Buffer | null = null;

  if (ZIP_EXTS.has(ext)) {
    const buf = await fs.readFile(archivePath);
    const zip = await JSZip.loadAsync(buf);
    const target = Object.entries(zip.files).find(
      ([k, f]) => !f.dir && normalizeEntryPath(k) === entryPath,
    )?.[1];
    if (!target) throw new Error(`压缩包内未找到条目：${entryPath}`);
    dataBuf = await readZipEntryWithLimit(target, MAX_ENTRY_EXTRACT_BYTES);
  } else if (TAR_GZ_EXTS.has(ext)) {
    const rawBuf = await fs.readFile(archivePath);
    const isTarGz = lowerName.endsWith('.tar.gz') || ext === '.tgz';
    if (ext === '.tar' || isTarGz) {
      const tarBuf = isTarGz
        ? zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_TAR_GZ_INFLATE_BYTES })
        : rawBuf;
      const items = parseTarBuffer(tarBuf);
      const hit = items.find((i) => !i.entry.isDirectory && i.entry.path === entryPath);
      if (!hit) throw new Error(`归档内未找到条目：${entryPath}`);
      if (hit.dataSize > MAX_ENTRY_EXTRACT_BYTES) {
        throw new Error('压缩包内单文件超过 20 MB 预览上限');
      }
      dataBuf = tarBuf.subarray(hit.dataStart, hit.dataStart + hit.dataSize);
    } else {
      const expectedInner = validateSafeEntryPath(path.basename(archivePath).replace(/\.gz$/i, '') || 'content');
      if (entryPath !== expectedInner) {
        throw new Error(`GZIP 归档仅包含唯一条目：${expectedInner}`);
      }
      dataBuf = zlib.gunzipSync(rawBuf, { maxOutputLength: MAX_ENTRY_EXTRACT_BYTES });
    }
  } else {
    const sevenZip = await findSevenZipBin();
    if (sevenZip) {
      const { stdout } = await execFileAsync(sevenZip, ['e', '-so', '--', archivePath, entryPath], {
        encoding: 'buffer',
        timeout: 20_000,
        maxBuffer: MAX_ENTRY_EXTRACT_BYTES + 1024 * 1024,
        windowsHide: true,
      });
      dataBuf = stdout;
    } else {
      const tarBin = process.platform === 'win32' ? 'tar.exe' : 'tar';
      const { stdout } = await execFileAsync(tarBin, ['-xOf', archivePath, '--', entryPath], {
        encoding: 'buffer',
        timeout: 20_000,
        maxBuffer: MAX_ENTRY_EXTRACT_BYTES + 1024 * 1024,
        windowsHide: true,
      });
      dataBuf = stdout;
    }
  }

  if (!dataBuf) throw new Error(`无法提取压缩包条目：${entryPath}`);
  if (dataBuf.length > MAX_ENTRY_EXTRACT_BYTES) {
    throw new Error(`解压后文件体积 ${(dataBuf.length / (1024 * 1024)).toFixed(1)} MB 超过 20 MB 安全上限`);
  }

  const tmpPath = `${extractedPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, dataBuf);
  try {
    await fs.rename(tmpPath, extractedPath);
  } catch {
    await fs.copyFile(tmpPath, extractedPath);
    await fs.unlink(tmpPath).catch(() => {});
  }
  void pruneArchiveCache(cacheDir);
  return { extractedPath, entryPath, archivePath };
}
