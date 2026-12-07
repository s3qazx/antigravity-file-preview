import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** 拦截高风险凭据与私钥文件，避免在预览面板误暴露敏感信息 */
const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.git-credentials',
  '.pgpass',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'authorized_keys',
  'credentials.json',
  'secrets.json',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ppk',
  '.ovpn',
]);

const SENSITIVE_DIR_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube']);

export const SIZE_LIMITS = {
  GENERAL: 50 * 1024 * 1024, // 50 MB
  PDF: 25 * 1024 * 1024, // 25 MB
  MEDIA: 20 * 1024 * 1024, // 20 MB
  TEXT: 5 * 1024 * 1024, // 5 MB
  INLINE_ASSET: 2 * 1024 * 1024, // 单内联资产 2 MB
  INLINE_TOTAL: 10 * 1024 * 1024, // 单页面累计内联上限 10 MB
};

/** 拦截 Windows NTFS 备用数据流 (ADS)，例如 .env::$DATA */
function hasWindowsAds(rawPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const withoutDrive = /^[a-zA-Z]:/.test(rawPath) ? rawPath.slice(2) : rawPath;
  return withoutDrive.includes(':');
}

export function isSensitivePath(filePath: string): boolean {
  if (hasWindowsAds(filePath)) return true;
  const normalized = filePath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length - 1; i++) {
    if (SENSITIVE_DIR_SEGMENTS.has(segments[i].toLowerCase())) return true;
  }

  // Windows 下忽略文件名末尾的点与空格（防止 .env. 绕过）
  const rawBase = path.basename(filePath);
  const base = rawBase.replace(/[. ]+$/, '').toLowerCase();
  const ext = path.extname(base).toLowerCase();
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.')) return true;
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

export async function resolveReadableFile(
  rawPath: string,
  options: { skipSizeLimit?: boolean } = {},
): Promise<{
  resolvedPath: string;
  stat: Stats;
}> {
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) {
    throw new Error('文件路径不能为空');
  }
  if (hasWindowsAds(cleaned)) {
    throw new Error('出于安全策略，已拦截非法 NTFS 数据流路径');
  }
  const resolvedPath = path.resolve(cleaned);
  if (isSensitivePath(resolvedPath)) {
    throw new Error(`出于安全策略，已拦截敏感凭据/私钥文件：${path.basename(resolvedPath)}`);
  }

  let stat: Stats;
  try {
    stat = await fs.stat(resolvedPath);
  } catch {
    throw new Error(`文件不存在或无法访问：${resolvedPath}`);
  }

  if (!stat.isFile()) {
    throw new Error(`目标路径不是文件：${resolvedPath}`);
  }

  // 解析符号链接真实目标并再次执行敏感文件校验；解析失败一律拒绝
  let realPath: string;
  try {
    realPath = await fs.realpath(resolvedPath);
  } catch {
    throw new Error(`无法解析文件真实路径：${path.basename(resolvedPath)}`);
  }
  if (isSensitivePath(realPath)) {
    throw new Error(`出于安全策略，已拦截指向敏感凭据文件的链接：${path.basename(resolvedPath)}`);
  }

  if (!options.skipSizeLimit && stat.size > SIZE_LIMITS.GENERAL) {
    const mb = (stat.size / (1024 * 1024)).toFixed(1);
    throw new Error(`文件体积 ${mb} MB 超过单文件 50 MB 预览上限`);
  }

  return { resolvedPath: realPath, stat };
}

export async function resolveReadableDir(rawPath: string): Promise<string> {
  let cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (/^[a-zA-Z]:$/.test(cleaned)) {
    cleaned = `${cleaned}\\`;
  }
  const resolvedPath = path.resolve(cleaned);
  let stat: Stats;
  try {
    stat = await fs.stat(resolvedPath);
  } catch {
    throw new Error(`目录不存在或无法访问：${resolvedPath}`);
  }
  if (!stat.isDirectory()) {
    return path.dirname(resolvedPath);
  }
  return resolvedPath;
}

/** 校验相对引用资产（含符号链接真实目标）是否严格位于基准目录内，防止目录穿越 */
export async function resolveSafeChildPath(
  baseDir: string,
  relativeRef: string,
): Promise<string | null> {
  const stripped = relativeRef.split(/[?#]/)[0].trim();
  if (!stripped || /^[a-z]+:/i.test(stripped) || stripped.startsWith('//')) {
    return null;
  }
  let decoded = stripped;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    // 保持原始字符串
  }
  if (hasWindowsAds(decoded)) return null;

  const candidate = path.resolve(baseDir, decoded);
  const rel = path.relative(baseDir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  if (isSensitivePath(candidate)) {
    return null;
  }

  try {
    const [realBase, realCandidate] = await Promise.all([
      fs.realpath(baseDir),
      fs.realpath(candidate),
    ]);
    const realRel = path.relative(realBase, realCandidate);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      return null;
    }
    if (isSensitivePath(realCandidate)) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}
