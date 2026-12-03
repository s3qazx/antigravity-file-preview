import type { Stats } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

/** 拦截高风险凭据与私钥文件，避免在预览面板误暴露敏感信息 */
const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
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
]);

export const SIZE_LIMITS = {
  GENERAL: 50 * 1024 * 1024, // 50 MB
  PDF: 25 * 1024 * 1024, // 25 MB
  MEDIA: 20 * 1024 * 1024, // 20 MB
  TEXT: 5 * 1024 * 1024, // 5 MB
  INLINE_ASSET: 2 * 1024 * 1024, // 2 MB
};

export function isSensitivePath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  const ext = path.extname(base).toLowerCase();
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env.')) return true;
  if (SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

export async function resolveReadableFile(rawPath: string): Promise<{
  resolvedPath: string;
  stat: Stats;
}> {
  const cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!cleaned) {
    throw new Error('文件路径不能为空');
  }
  const resolvedPath = path.resolve(cleaned);
  if (isSensitivePath(resolvedPath)) {
    throw new Error(`出于安全策略，已拦截敏感凭据/私钥文件：${path.basename(resolvedPath)}`);
  }

  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch {
    throw new Error(`文件不存在或无法访问：${resolvedPath}`);
  }

  if (!stat.isFile()) {
    throw new Error(`目标路径不是文件：${resolvedPath}`);
  }
  if (stat.size > SIZE_LIMITS.GENERAL) {
    const mb = (stat.size / (1024 * 1024)).toFixed(1);
    throw new Error(`文件体积 ${mb} MB 超过单文件 50 MB 预览上限`);
  }

  return { resolvedPath, stat };
}

export async function resolveReadableDir(rawPath: string): Promise<string> {
  let cleaned = rawPath.trim().replace(/^["']|["']$/g, '');
  if (/^[a-zA-Z]:$/.test(cleaned)) {
    cleaned = `${cleaned}\\`;
  }
  const resolvedPath = path.resolve(cleaned);
  let stat;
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

/** 校验相对引用资产是否位于基准目录内，防止目录穿越 */
export function resolveSafeChildPath(baseDir: string, relativeRef: string): string | null {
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
  const candidate = path.resolve(baseDir, decoded);
  const rel = path.relative(baseDir, candidate);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  if (isSensitivePath(candidate)) {
    return null;
  }
  return candidate;
}
