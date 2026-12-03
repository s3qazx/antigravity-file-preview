import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import type { UpdateApplyResult, UpdateCheckResult } from '../shared/types.js';

const execFileAsync = promisify(execFile);

const TRUSTED_REPO = 's3qazx/antigravity-file-preview';
const TRUSTED_GIT_URL = `https://github.com/${TRUSTED_REPO}.git`;
const REPO_URL = `https://github.com/${TRUSTED_REPO}`;
const REMOTE_MANIFEST_URL = `https://raw.githubusercontent.com/${TRUSTED_REPO}/main/plugin.json`;
const REMOTE_ZIP_URL = `https://codeload.github.com/${TRUSTED_REPO}/zip/refs/heads/main`;

const ALLOWED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
]);

const CHECK_CACHE_TTL_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12_000;
const ZIP_TIMEOUT_MS = 30_000;
const LOCK_STALE_MS = 5 * 60 * 1000;
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_ZIP_DOWNLOAD_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_SINGLE_FILE_BYTES = 10 * 1024 * 1024;

const WINDOWS_RESERVED_NAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** ZIP 覆盖通道严格文件白名单：绝不写入任何未声明路径或多余脚本 */
const REQUIRED_RELEASE_FILES = [
  'plugin.json',
  'mcp_config.json',
  'dist/server.cjs',
  'dist/sidecar.mjs',
  'dist/app.html',
  'sidecars/viewer/sidecar.json',
  'sidecars/viewer/main.mjs',
];

const ALLOWED_EXACT_FILES = new Set([
  'plugin.json',
  'mcp_config.json',
  'README.md',
  'LICENSE',
  'dist/server.cjs',
  'dist/sidecar.mjs',
  'dist/app.html',
]);

const ALLOWED_PREFIXES = ['assets/', 'skills/', 'rules/', 'sidecars/'];

let cachedCheck: { result: UpdateCheckResult; expiresAt: number } | null = null;

/** 使用 BigInt 严格解析 SemVer，避免 Number 精度丢失导致降级绕过 */
export function parseSemver(v: unknown): [bigint, bigint, bigint] | null {
  if (typeof v !== 'string') return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) return null;
  return [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/** 校验 ZIP 内相对路径：拦截遍历、ADS 冒号、Windows 保留设备名及尾随点/空格 */
export function isAllowedReleaseRelPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes('\0') || norm.includes(':')) return false;
  const segments = norm.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false;
    if (/[. ]$/.test(seg)) return false;
    const baseWithoutExt = seg.split('.')[0].toLowerCase();
    if (WINDOWS_RESERVED_NAMES.has(baseWithoutExt)) return false;
  }
  if (ALLOWED_EXACT_FILES.has(norm)) return true;
  return ALLOWED_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

function canonicalRelKey(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/');
  return process.platform === 'win32' || process.platform === 'darwin'
    ? norm.toLowerCase()
    : norm;
}

function getDataDir(): string {
  return process.env.FILE_PREVIEW_DATA_DIR && process.env.FILE_PREVIEW_DATA_DIR.trim()
    ? path.resolve(process.env.FILE_PREVIEW_DATA_DIR)
    : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview', '.data');
}

/** 逐级 lstat 校验目标相对路径在 rootDir 下不存在任何 symlink/junction */
async function assertNoSymlinkUnderRoot(rootDir: string, relPath: string): Promise<string> {
  const segments = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  let cur = rootDir;
  for (const seg of segments) {
    cur = path.join(cur, seg);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) {
        throw new Error(`出于安全策略，已拦截路径中的符号链接：${relPath}`);
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        continue;
      }
      throw err;
    }
  }
  const resolved = path.resolve(rootDir, ...segments);
  const check = path.relative(rootDir, resolved);
  if (check.startsWith('..') || path.isAbsolute(check)) {
    throw new Error(`路径越界：${relPath}`);
  }
  return resolved;
}

async function readManifestChecked(pluginRoot: string): Promise<{ name: string; version: string }> {
  const manifestPath = await assertNoSymlinkUnderRoot(pluginRoot, 'plugin.json');
  const raw = await fs.readFile(manifestPath, 'utf-8');
  const parsed = JSON.parse(raw) as { name?: string; version?: string };
  if (parsed.name !== 'file-preview' || !parseSemver(parsed.version)) {
    throw new Error('本地 plugin.json 校验失败（插件名不匹配或版本号非法）');
  }
  return { name: parsed.name, version: parsed.version!.trim() };
}

/** 从当前运行上下文严格定位插件根目录（不再模糊回退到其他目录） */
export async function resolvePluginRoot(): Promise<string> {
  let candidate: string;
  if (process.env.FILE_PREVIEW_APP_HTML) {
    candidate = path.resolve(path.dirname(process.env.FILE_PREVIEW_APP_HTML), '..');
  } else {
    candidate = path.resolve(process.cwd());
  }
  await readManifestChecked(candidate);
  return candidate;
}

/**
 * 严格校验当前插件根必须正是 ~/.gemini/config/plugins/file-preview 直接安装目录，
 * 且路径本身非符号链接，防止误覆盖开发仓库或其他插件目录。
 */
export async function isInstalledPluginDir(pluginRoot: string): Promise<boolean> {
  const expectedDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview');
  try {
    const lst = await fs.lstat(pluginRoot);
    if (lst.isSymbolicLink()) return false;
    const [realExpected, realRoot] = await Promise.all([
      fs.realpath(expectedDir),
      fs.realpath(pluginRoot),
    ]);
    return process.platform === 'win32'
      ? realExpected.toLowerCase() === realRoot.toLowerCase()
      : realExpected === realRoot;
  } catch {
    return false;
  }
}

/** 跨进程排他文件锁（覆盖 MCP Server 与 Sidecar 双进程并发更新） */
async function withCrossProcessUpdateLock<T>(fn: () => Promise<T>): Promise<T> {
  const dataDir = getDataDir();
  await fs.mkdir(dataDir, { recursive: true });
  const lockPath = path.join(dataDir, '.updater.lock');

  const acquire = async (): Promise<fs.FileHandle> => {
    try {
      return await fs.open(lockPath, 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      const st = await fs.stat(lockPath).catch(() => null);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) {
        await fs.unlink(lockPath).catch(() => {});
        return await fs.open(lockPath, 'wx');
      }
      throw new Error('已有另一个进程正在执行插件更新，请稍后再试');
    }
  };

  const handle = await acquire();
  try {
    await handle.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf-8');
    return await fn();
  } finally {
    await handle.close().catch(() => {});
    await fs.unlink(lockPath).catch(() => {});
  }
}

/** 受控 HTTPS 下载：限制域名白名单、仅 HTTPS、限制重定向次数与最大字节数 */
async function fetchTrustedBytes(
  startUrl: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<Buffer> {
  let currentUrl = startUrl;
  for (let redirects = 0; redirects <= 4; redirects++) {
    const u = new URL(currentUrl);
    if (u.protocol !== 'https:' || !ALLOWED_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase())) {
      throw new Error(`出于安全策略，已拦截非白名单更新地址：${u.hostname}`);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'antigravity-file-preview-updater/1.2',
          'Cache-Control': 'no-cache',
        },
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) throw new Error('远端重定向缺少 Location 头');
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }

      if (!resp.ok) {
        throw new Error(`请求远端更新失败（HTTP ${resp.status}）`);
      }

      const contentLen = Number(resp.headers.get('content-length') || 0);
      if (contentLen > maxBytes) {
        throw new Error(`远端文件体积超出 ${(maxBytes / (1024 * 1024)).toFixed(1)} MB 安全上限`);
      }

      const reader = resp.body?.getReader();
      if (!reader) {
        const ab = await resp.arrayBuffer();
        if (ab.byteLength > maxBytes) throw new Error('远端响应体积超出安全上限');
        return Buffer.from(ab);
      }

      const chunks: Buffer[] = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`远端响应体积超出 ${(maxBytes / (1024 * 1024)).toFixed(1)} MB 安全上限`);
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('远端更新重定向次数过多');
}

async function detectChannel(pluginRoot: string): Promise<'git' | 'zip' | 'dev_readonly'> {
  const installed = await isInstalledPluginDir(pluginRoot);
  if (!installed) return 'dev_readonly';
  const hasGit = await fs
    .lstat(path.join(pluginRoot, '.git'))
    .then((s) => s.isDirectory() && !s.isSymbolicLink())
    .catch(() => false);
  return hasGit ? 'git' : 'zip';
}

export async function checkForUpdates(force = false): Promise<UpdateCheckResult> {
  if (!force && cachedCheck && Date.now() < cachedCheck.expiresAt) {
    return cachedCheck.result;
  }

  const pluginRoot = await resolvePluginRoot();
  const { version: currentVersion } = await readManifestChecked(pluginRoot);
  const channel = await detectChannel(pluginRoot);

  const manifestBuf = await fetchTrustedBytes(
    REMOTE_MANIFEST_URL,
    MAX_MANIFEST_BYTES,
    FETCH_TIMEOUT_MS,
  );
  const remoteManifest = JSON.parse(manifestBuf.toString('utf-8')) as {
    name?: string;
    version?: string;
  };
  if (remoteManifest.name !== 'file-preview' || !parseSemver(remoteManifest.version)) {
    throw new Error('远端 plugin.json 校验失败（名称或版本号格式非法）');
  }

  const latestVersion = remoteManifest.version!.trim();
  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
  const result: UpdateCheckResult = {
    currentVersion,
    latestVersion,
    hasUpdate,
    channel,
    canAutoUpdate: hasUpdate && channel !== 'dev_readonly',
    reason:
      channel === 'dev_readonly'
        ? '当前运行在开发源码目录，已禁用自动写盘覆盖（请用 git pull / npm run deploy 更新）'
        : undefined,
    repoUrl: REPO_URL,
    checkedAt: Date.now(),
  };

  cachedCheck = { result, expiresAt: Date.now() + CHECK_CACHE_TTL_MS };
  return result;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: 25_000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout.trim();
}

async function applyGitFastForward(
  pluginRoot: string,
  previousVersion: string,
  expectedVersion?: string,
): Promise<string> {
  // 1. 校验 Git worktree 与 gitdir 均严格属于当前插件安装目录
  const [topLevel, gitDir, realRoot] = await Promise.all([
    runGit(pluginRoot, ['rev-parse', '--show-toplevel']).then((p) => fs.realpath(p)),
    runGit(pluginRoot, ['rev-parse', '--absolute-git-dir']).then((p) => fs.realpath(p)),
    fs.realpath(pluginRoot),
  ]);
  const sameRoot =
    process.platform === 'win32'
      ? topLevel.toLowerCase() === realRoot.toLowerCase()
      : topLevel === realRoot;
  const gitRel = path.relative(realRoot, gitDir);
  if (!sameRoot || gitRel.startsWith('..') || path.isAbsolute(gitRel)) {
    throw new Error('Git 工作树或 .git 目录不在当前插件安装根目录内，已拒绝更新');
  }

  // 2. 分支与全量工作区干净度门禁（显式含所有未跟踪文件）
  const branch = await runGit(pluginRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch !== 'main') {
    throw new Error(`当前位于分支 ${branch}，仅允许在 main 分支执行快进更新`);
  }
  const status = await runGit(pluginRoot, [
    'status',
    '--porcelain=v1',
    '--untracked-files=all',
    '--ignore-submodules=none',
  ]);
  if (status.length > 0) {
    throw new Error('插件目录存在未提交或未跟踪的本地修改，已拒绝覆盖（请先清理后再更新）');
  }

  // 3. 从硬编码可信 HTTPS 仓库 URL 拉取（不信任本地 origin 配置，禁非 HTTPS 与重定向），写入专用 ref 并固定 OID
  const tempRef = 'refs/file-preview-updater/target';
  await runGit(pluginRoot, [
    '-c', 'protocol.allow=never',
    '-c', 'protocol.https.allow=always',
    '-c', 'http.followRedirects=false',
    'fetch',
    '--no-tags',
    TRUSTED_GIT_URL,
    `+refs/heads/main:${tempRef}`,
  ]);

  try {
    const targetOid = await runGit(pluginRoot, ['rev-parse', '--verify', `${tempRef}^{commit}`]);
    if (!/^[0-9a-f]{40}$/i.test(targetOid)) {
      throw new Error('未能解析合法的远端提交 OID');
    }

    const remoteManifestRaw = await runGit(pluginRoot, ['show', `${targetOid}:plugin.json`]);
    const remoteManifest = JSON.parse(remoteManifestRaw) as { name?: string; version?: string };
    if (remoteManifest.name !== 'file-preview' || !parseSemver(remoteManifest.version)) {
      throw new Error('远端 Git 提交的 plugin.json 校验失败');
    }
    const newVersion = remoteManifest.version!.trim();
    if (compareSemver(newVersion, previousVersion) <= 0) {
      throw new Error(`远端版本 v${newVersion} 不高于当前版本 v${previousVersion}，已阻止降级`);
    }
    if (expectedVersion && newVersion !== expectedVersion) {
      throw new Error(`远端版本已更新为 v${newVersion}（与确认的 v${expectedVersion} 不一致），请重新检查更新`);
    }

    // 确认本地 HEAD 是 targetOid 的祖先（无分叉）
    try {
      await runGit(pluginRoot, ['merge-base', '--is-ancestor', 'HEAD', targetOid]);
    } catch {
      throw new Error('本地提交与远端 main 存在分叉，无法安全快进更新');
    }

    await runGit(pluginRoot, ['merge', '--ff-only', targetOid]);
    return newVersion;
  } finally {
    await runGit(pluginRoot, ['update-ref', '-d', tempRef]).catch(() => {});
  }
}

async function readZipEntryBounded(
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
        reject(new Error('更新包内单文件体积超出安全上限'));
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

async function readManagedManifest(dataDir: string): Promise<string[] | null> {
  try {
    const raw = await fs.readFile(path.join(dataDir, 'managed-files.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { files?: unknown };
    if (!Array.isArray(parsed.files)) return null;
    return parsed.files.filter(
      (f): f is string => typeof f === 'string' && isAllowedReleaseRelPath(f),
    );
  } catch {
    return null;
  }
}

async function writeManagedManifest(dataDir: string, files: string[]): Promise<void> {
  await fs.mkdir(dataDir, { recursive: true });
  await fs.writeFile(
    path.join(dataDir, 'managed-files.json'),
    JSON.stringify({ updatedAt: Date.now(), files }, null, 2),
    'utf-8',
  );
}

async function applyZipUpdate(
  pluginRoot: string,
  previousVersion: string,
  expectedVersion?: string,
): Promise<string> {
  const zipBuf = await fetchTrustedBytes(
    REMOTE_ZIP_URL,
    MAX_ZIP_DOWNLOAD_BYTES,
    ZIP_TIMEOUT_MS,
  );
  const zip = await JSZip.loadAsync(zipBuf);

  const allNames = Object.keys(zip.files);
  const firstSlash = allNames[0]?.indexOf('/') ?? -1;
  const rootPrefix = firstSlash > 0 ? allNames[0].slice(0, firstSlash + 1) : '';

  const stagedFiles = new Map<string, { rel: string; buf: Buffer }>();
  let totalUncompressed = 0;

  for (const [rawName, fileObj] of Object.entries(zip.files)) {
    if (fileObj.dir) continue;
    const rel =
      rootPrefix && rawName.startsWith(rootPrefix)
        ? rawName.slice(rootPrefix.length)
        : rawName;
    if (!isAllowedReleaseRelPath(rel)) continue;

    // 拒绝符号链接条目（Unix mode 0120000）
    const unixMode = (fileObj as unknown as { unixPermissions?: number }).unixPermissions;
    if (typeof unixMode === 'number' && (unixMode & 0o170000) === 0o120000) {
      throw new Error(`更新包包含非法符号链接条目：${rel}`);
    }

    const key = canonicalRelKey(rel);
    if (stagedFiles.has(key)) {
      throw new Error(`更新包存在大小写冲突文件路径：${rel}`);
    }

    const content = await readZipEntryBounded(fileObj, MAX_SINGLE_FILE_BYTES);
    totalUncompressed += content.length;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error('更新包总解压体积超出 25 MB 安全上限');
    }
    stagedFiles.set(key, { rel, buf: content });
  }

  // 1. 校验核心交付文件完整性
  for (const reqFile of REQUIRED_RELEASE_FILES) {
    const item = stagedFiles.get(canonicalRelKey(reqFile));
    if (!item || item.buf.length === 0) {
      throw new Error(`更新包缺少必要文件：${reqFile}`);
    }
  }

  // 2. 校验包内 plugin.json 版本严格高于本地且与用户确认版本一致
  const remoteManifest = JSON.parse(
    stagedFiles.get(canonicalRelKey('plugin.json'))!.buf.toString('utf-8'),
  ) as { name?: string; version?: string };
  if (remoteManifest.name !== 'file-preview' || !parseSemver(remoteManifest.version)) {
    throw new Error('更新包内 plugin.json 校验失败');
  }
  const newVersion = remoteManifest.version!.trim();
  if (compareSemver(newVersion, previousVersion) <= 0) {
    throw new Error(`更新包版本 v${newVersion} 不高于当前版本 v${previousVersion}，已阻止降级`);
  }
  if (expectedVersion && newVersion !== expectedVersion) {
    throw new Error(`远端版本已变更为 v${newVersion}（与确认的 v${expectedVersion} 不一致），请重新检查更新`);
  }

  // 3. 计算需覆盖与需撤销的受管文件集合，并逐级 lstat 校验无符号链接
  const dataDir = getDataDir();
  const prevManaged = (await readManagedManifest(dataDir)) ?? Array.from(ALLOWED_EXACT_FILES);
  const backupTargets = new Map<string, string>(); // canonicalKey -> rel

  for (const { rel } of stagedFiles.values()) {
    const dest = await assertNoSymlinkUnderRoot(pluginRoot, rel);
    const exists = await fs.lstat(dest).then((s) => s.isFile()).catch(() => false);
    if (exists) backupTargets.set(canonicalRelKey(rel), rel);
  }
  const obsoleteRels: string[] = [];
  for (const oldRel of prevManaged) {
    const key = canonicalRelKey(oldRel);
    if (!stagedFiles.has(key)) {
      const dest = await assertNoSymlinkUnderRoot(pluginRoot, oldRel);
      const exists = await fs.lstat(dest).then((s) => s.isFile()).catch(() => false);
      if (exists) {
        backupTargets.set(key, oldRel);
        obsoleteRels.push(oldRel);
      }
    }
  }

  // 4. 在独立备份根下通过 mkdtemp 创建本次唯一备份目录
  const backupsRoot = path.join(dataDir, 'updater-backups');
  await fs.mkdir(backupsRoot, { recursive: true });
  const backupsRootLstat = await fs.lstat(backupsRoot);
  if (backupsRootLstat.isSymbolicLink()) {
    throw new Error('备份根目录为符号链接，已拒绝执行更新');
  }
  const backupDir = await fs.mkdtemp(path.join(backupsRoot, 'bak-'));

  for (const rel of backupTargets.values()) {
    const src = await assertNoSymlinkUnderRoot(pluginRoot, rel);
    const dst = await assertNoSymlinkUnderRoot(backupDir, rel);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.copyFile(src, dst);
  }

  // 5. 事务性原子替换：遇文件占用不降级为非原子覆盖；任何异常逆序回滚并核验完整性
  const touchedKeys: string[] = [];
  const tempFilesToClean: string[] = [];

  try {
    for (const [key, { rel, buf }] of stagedFiles.entries()) {
      const dest = await assertNoSymlinkUnderRoot(pluginRoot, rel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      const tmpDest = `${dest}.${process.pid}.${Date.now()}.upd.tmp`;
      tempFilesToClean.push(tmpDest);
      const fh = await fs.open(tmpDest, 'wx');
      try {
        await fh.writeFile(buf);
      } finally {
        await fh.close();
      }
      touchedKeys.push(key);
      await fs.rename(tmpDest, dest);
    }

    // 清理旧受管清单中已撤销的文件
    for (const oldRel of obsoleteRels) {
      const dest = await assertNoSymlinkUnderRoot(pluginRoot, oldRel);
      touchedKeys.push(canonicalRelKey(oldRel));
      await fs.unlink(dest);
    }
  } catch (err) {
    // 清理任何残留临时文件
    for (const tmp of tempFilesToClean) {
      await fs.unlink(tmp).catch(() => {});
    }

    // 逆序恢复所有已触碰文件，并记录未能恢复的路径（绝不吞掉回滚失败）
    const rollbackErrors: string[] = [];
    const uniqueTouched = Array.from(new Set(touchedKeys)).reverse();
    for (const key of uniqueTouched) {
      const origRel = backupTargets.get(key);
      if (origRel) {
        try {
          const bak = await assertNoSymlinkUnderRoot(backupDir, origRel);
          const dst = await assertNoSymlinkUnderRoot(pluginRoot, origRel);
          await fs.mkdir(path.dirname(dst), { recursive: true });
          await fs.copyFile(bak, dst);
        } catch (rbErr) {
          rollbackErrors.push(`${origRel}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
        }
      } else {
        const added = stagedFiles.get(key);
        if (added) {
          try {
            const dst = await assertNoSymlinkUnderRoot(pluginRoot, added.rel);
            await fs.unlink(dst);
          } catch (rbErr) {
            if ((rbErr as NodeJS.ErrnoException)?.code !== 'ENOENT') {
              rollbackErrors.push(`${added.rel}: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
            }
          }
        }
      }
    }

    const cause = err instanceof Error ? err.message : String(err);
    if (rollbackErrors.length > 0) {
      throw new Error(
        `更新失败且回滚不完整（备份保留在 ${backupDir}）：${cause}；回滚失败项：${rollbackErrors.join('; ')}`,
      );
    }
    throw new Error(`覆盖更新失败（已完整回滚至 v${previousVersion}）：${cause}`);
  }

  // 6. 持久化新受管文件清单，仅清理上一次登记的备份目录
  await writeManagedManifest(
    dataDir,
    Array.from(stagedFiles.values()).map((x) => x.rel),
  );

  const lastBackupRecordPath = path.join(backupsRoot, 'last-backup.json');
  try {
    const prevRaw = await fs.readFile(lastBackupRecordPath, 'utf-8');
    const prev = JSON.parse(prevRaw) as { name?: string };
    if (prev.name && /^bak-[A-Za-z0-9_-]+$/.test(prev.name)) {
      const prevPath = path.join(backupsRoot, prev.name);
      if (prevPath !== backupDir) {
        const st = await fs.lstat(prevPath).catch(() => null);
        if (st && st.isDirectory() && !st.isSymbolicLink()) {
          await fs.rm(prevPath, { recursive: true, force: true }).catch(() => {});
        }
      }
    }
  } catch {
    // 首次无历史备份记录
  }
  await fs
    .writeFile(lastBackupRecordPath, JSON.stringify({ name: path.basename(backupDir), at: Date.now() }), 'utf-8')
    .catch(() => {});

  return newVersion;
}

/** 严格校验本机 loopback 地址与端口后才携带 CSRF token 调用 RefreshMcpServers */
function resolveSafeLoopbackLsUrl(): string | null {
  const rawAddr = (process.env.ANTIGRAVITY_LS_ADDRESS || '127.0.0.1:5387').trim();
  const m = /^(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/i.exec(rawAddr);
  if (!m) return null;
  const host = m[1].toLowerCase() === 'localhost' ? '127.0.0.1' : m[1];
  const port = Number(m[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return `http://${host}:${port}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`;
}

async function tryRefreshMcpServer(): Promise<boolean> {
  const token = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!token) return false;
  const rpcUrl = resolveSafeLoopbackLsUrl();
  if (!rpcUrl) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(rpcUrl, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-codeium-csrf-token': token,
      },
      body: JSON.stringify({ serverName: 'file-preview_preview' }),
    });
    return resp.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function applyPluginUpdate(expectedVersion?: string): Promise<UpdateApplyResult> {
  return withCrossProcessUpdateLock(async () => {
    const pluginRoot = await resolvePluginRoot();
    const channel = await detectChannel(pluginRoot);
    if (channel === 'dev_readonly') {
      throw new Error('当前运行在开发源码目录，已禁止自动覆盖（请使用 git pull / npm run deploy）');
    }

    const { version: previousVersion } = await readManifestChecked(pluginRoot);
    const newVersion =
      channel === 'git'
        ? await applyGitFastForward(pluginRoot, previousVersion, expectedVersion)
        : await applyZipUpdate(pluginRoot, previousVersion, expectedVersion);

    cachedCheck = null;
    const restartedMcp = await tryRefreshMcpServer();

    return {
      ok: true,
      channel,
      previousVersion,
      newVersion,
      restartedMcp,
      message: `已从 v${previousVersion} 成功升级至 v${newVersion}（${channel === 'git' ? 'Git 快进' : 'ZIP 安全覆盖'}）。请在插件页开关一次 File Preview 以重载新版界面与后端。`,
    };
  });
}
