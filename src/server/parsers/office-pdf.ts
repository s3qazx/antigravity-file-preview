import { type ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { promisify } from 'node:util';
import type { FileMeta, PdfPayload } from '../../shared/types.js';
import { SIZE_LIMITS } from '../security.js';

const execFileAsync = promisify(execFile);

const MAX_CACHE_FILES = 60;
const CONVERT_TIMEOUT_MS = 25_000;
const IDLE_SHUTDOWN_MS = 2 * 60 * 1000; // 空闲 2 分钟自动退出释放内存

function getCacheDir(): string {
  const base =
    process.env.FILE_PREVIEW_DATA_DIR && process.env.FILE_PREVIEW_DATA_DIR.trim()
      ? path.resolve(process.env.FILE_PREVIEW_DATA_DIR)
      : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview', '.data');
  return path.join(base, 'pdf-cache');
}

async function pruneCache(cacheDir: string): Promise<void> {
  try {
    const names = await fs.readdir(cacheDir);
    if (names.length <= MAX_CACHE_FILES) return;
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
    const toDelete = sorted.slice(0, Math.max(0, sorted.length - MAX_CACHE_FILES));
    await Promise.all(toDelete.map((item) => fs.unlink(item.full).catch(() => {})));
  } catch {
    // 忽略缓存清理异常
  }
}

/**
 * 常驻 PowerShell COM 守护脚本：
 * 复用同一个热 WPS/Office COM 实例，跳过反复冷启动（从 ~2.5s 降至 ~200-400ms）。
 */
const WORKER_PS_SCRIPT = `
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

$script:wordApp = $null
$script:pptApp = $null
$script:ownedPids = New-Object 'System.Collections.Generic.HashSet[int]'

function Get-OfficePids {
  @(Get-Process -Name 'wps','wpp','winword','powerpnt' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id)
}

function Emit-OwnedPids {
  [Console]::Out.WriteLine((@{ ownedPids = @($script:ownedPids) } | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
}

function Register-NewOfficePids([int[]]$beforePids) {
  $after = Get-OfficePids
  $diff = @($after | Where-Object { $beforePids -notcontains $_ })
  $added = New-Object 'System.Collections.Generic.List[int]'
  if ($diff.Count -gt 0) {
    $filter = ($diff | ForEach-Object { "ProcessId=$_" }) -join ' OR '
    $infos = @(Get-CimInstance Win32_Process -Filter $filter -ErrorAction SilentlyContinue)
    foreach ($info in $infos) {
      $cmd = [string]$info.CommandLine
      if (($cmd -match 'Embedding|Automation') -or ($diff -contains [int]$info.ParentProcessId)) {
        [void]$script:ownedPids.Add([int]$info.ProcessId)
        [void]$added.Add([int]$info.ProcessId)
      }
    }
    if ($added.Count -gt 0) { Emit-OwnedPids }
  }
  return ,$added.ToArray()
}

function Stop-OwnedPids([int[]]$pids, [int]$waitMs = 1000) {
  if (-not $pids -or $pids.Count -eq 0) { return }
  $deadline = [DateTime]::UtcNow.AddMilliseconds($waitMs)
  while ([DateTime]::UtcNow -lt $deadline) {
    $alive = @(Get-Process -Id $pids -ErrorAction SilentlyContinue)
    if ($alive.Count -eq 0) { break }
    Start-Sleep -Milliseconds 100
  }
  foreach ($pidItem in $pids) {
    try { Stop-Process -Id $pidItem -Force -ErrorAction SilentlyContinue } catch {}
    [void]$script:ownedPids.Remove([int]$pidItem)
  }
}

function Get-WordApp {
  if ($script:wordApp) {
    try { $null = $script:wordApp.Name; return $script:wordApp } catch { $script:wordApp = $null }
  }
  foreach ($progId in @('KWPS.Application', 'WPS.Application', 'Word.Application')) {
    $app = $null
    $before = Get-OfficePids
    $newPids = @()
    try {
      $app = New-Object -ComObject $progId
      $newPids = Register-NewOfficePids $before
      $app.Visible = $false
      try { $app.DisplayAlerts = 0 } catch {}
      $app.AutomationSecurity = 3
      if ([int]$app.AutomationSecurity -ne 3) { throw 'MACRO_DISABLE_FAILED' }
      $script:wordApp = $app
      return $app
    } catch {
      if ($app) {
        try { $app.Quit() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
      }
      if ($newPids.Count -gt 0) {
        Stop-OwnedPids $newPids 500
        Emit-OwnedPids
      }
    }
  }
  throw 'NO_WORD_COM'
}

function Get-PptApp {
  if ($script:pptApp) {
    try { $null = $script:pptApp.Name; return $script:pptApp } catch { $script:pptApp = $null }
  }
  foreach ($progId in @('KWPP.Application', 'WPP.Application', 'PowerPoint.Application')) {
    $app = $null
    $before = Get-OfficePids
    $newPids = @()
    try {
      $app = New-Object -ComObject $progId
      $newPids = Register-NewOfficePids $before
      try { $app.DisplayAlerts = 1 } catch {}
      $app.AutomationSecurity = 3
      if ([int]$app.AutomationSecurity -ne 3) { throw 'MACRO_DISABLE_FAILED' }
      $script:pptApp = $app
      return $app
    } catch {
      if ($app) {
        try { $app.Quit() } catch {}
        try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) } catch {}
      }
      if ($newPids.Count -gt 0) {
        Stop-OwnedPids $newPids 500
        Emit-OwnedPids
      }
    }
  }
  throw 'NO_PPT_COM'
}

function Close-AllApps {
  if ($script:wordApp) {
    try { $script:wordApp.Quit() } catch {}
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:wordApp) } catch {}
    $script:wordApp = $null
  }
  if ($script:pptApp) {
    try { $script:pptApp.Quit() } catch {}
    try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($script:pptApp) } catch {}
    $script:pptApp = $null
  }
  try {
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
  } catch {}
  Stop-OwnedPids @($script:ownedPids) 1200
}

Write-Output '{"ready":true}'
[Console]::Out.Flush()

try {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ([string]::IsNullOrWhiteSpace($line)) { continue }
    $req = $line | ConvertFrom-Json
    if ($req.cmd -eq 'quit') { break }
    if ($req.cmd -eq 'warmup') {
      try {
        if ($req.suite -eq 'ppt') { $null = Get-PptApp } else { $null = Get-WordApp }
        Write-Output (@{ id = $req.id; ok = $true } | ConvertTo-Json -Compress)
      } catch {
        Write-Output (@{ id = $req.id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
      }
      [Console]::Out.Flush()
      continue
    }
    try {
      if ($req.suite -eq 'ppt') {
        $app = Get-PptApp
        $pres = $null
        try {
          $pres = $app.Presentations.Open($req.src, $true, $false, $false)
          $pres.SaveAs($req.dst, 32)
        } finally {
          if ($pres) {
            try { $pres.Close() } catch {}
            try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($pres) } catch {}
          }
        }
      } else {
        $app = Get-WordApp
        $doc = $null
        try {
          $doc = $app.Documents.Open($req.src, $false, $true)
          $doc.ExportAsFixedFormat($req.dst, 17)
        } finally {
          if ($doc) {
            try { $doc.Close($false) } catch {}
            try { [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) } catch {}
          }
        }
      }
      Write-Output (@{ id = $req.id; ok = $true } | ConvertTo-Json -Compress)
    } catch {
      Write-Output (@{ id = $req.id; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress)
    }
    [Console]::Out.Flush()
  }
} finally {
  Close-AllApps
}
`;

interface PendingReq {
  resolve: (ok: boolean) => void;
  timer: NodeJS.Timeout;
}

class OfficeComWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private pending = new Map<number, PendingReq>();
  private ownedPids = new Set<number>();
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private cleanupRegistered = false;
  private exiting = false;

  private killOwnedPids(): void {
    for (const pid of this.ownedPids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // 进程已自行退出或无权限时忽略
      }
    }
    this.ownedPids.clear();
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.shutdown();
    }, IDLE_SHUTDOWN_MS);
    this.idleTimer.unref?.();
  }

  private ensureStarted(): Promise<void> {
    if (this.proc && !this.proc.killed && this.readyPromise) {
      this.touchIdle();
      return this.readyPromise;
    }

    if (!this.cleanupRegistered) {
      this.cleanupRegistered = true;
      process.once('exit', () => this.shutdown(true));
      const handleSignal = () => {
        if (this.exiting) return;
        this.exiting = true;
        void this.shutdownAsync(2000).finally(() => process.exit(0));
      };
      process.once('SIGINT', handleSignal);
      process.once('SIGTERM', handleSignal);
    }

    const encoded = Buffer.from(WORKER_PS_SCRIPT, 'utf16le').toString('base64');
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.proc = proc;
    // 持续消费 stderr 避免 64KB 管道缓冲写满导致死锁
    proc.stderr.resume();

    this.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const resolveOnce = () => {
        if (settled) return;
        settled = true;
        clearTimeout(startTimer);
        resolve();
      };
      const rejectOnce = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(startTimer);
        reject(err);
      };

      const startTimer = setTimeout(() => {
        rejectOnce(new Error('Office worker startup timeout'));
        this.shutdown();
      }, 10_000);

      proc.once('error', (err) => {
        if (this.proc === proc) {
          this.proc = null;
          this.readyPromise = null;
        }
        rejectOnce(err);
      });

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        try {
          const msg = JSON.parse(line) as {
            ready?: boolean;
            id?: number;
            ok?: boolean;
            ownedPids?: unknown;
          };
          if (msg.ready) {
            resolveOnce();
            return;
          }
          if (msg.ownedPids !== undefined) {
            const pids = Array.isArray(msg.ownedPids)
              ? msg.ownedPids
              : typeof msg.ownedPids === 'number'
                ? [msg.ownedPids]
                : [];
            this.ownedPids.clear();
            for (const rawPid of pids) {
              if (typeof rawPid === 'number' && Number.isInteger(rawPid) && rawPid > 0) {
                this.ownedPids.add(rawPid);
              }
            }
            return;
          }
          if (typeof msg.id === 'number') {
            const req = this.pending.get(msg.id);
            if (req) {
              clearTimeout(req.timer);
              this.pending.delete(msg.id);
              req.resolve(Boolean(msg.ok));
            }
          }
        } catch {
          // 忽略非 JSON 杂项输出
        }
      });

      proc.once('exit', (code) => {
        rejectOnce(new Error(`Office worker exited before ready (code=${code ?? 'null'})`));
        this.killOwnedPids();
        if (this.proc === proc) {
          for (const req of this.pending.values()) {
            clearTimeout(req.timer);
            req.resolve(false);
          }
          this.pending.clear();
          this.proc = null;
          this.readyPromise = null;
        }
      });
    });

    this.touchIdle();
    return this.readyPromise;
  }

  private sendRequest(payload: Record<string, unknown>, timeoutMs: number): Promise<boolean> {
    const run = async (): Promise<boolean> => {
      try {
        await this.ensureStarted();
        if (!this.proc || this.proc.killed) return false;
        this.touchIdle();

        const id = this.nextId++;
        return await new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            this.pending.delete(id);
            this.shutdown();
            resolve(false);
          }, timeoutMs);
          this.pending.set(id, { resolve, timer });
          this.proc!.stdin.write(`${JSON.stringify({ id, ...payload })}\n`, 'utf-8');
        });
      } catch {
        return false;
      }
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  warmup(suite: 'word' | 'ppt' = 'word'): void {
    if (process.platform !== 'win32') return;
    if (this.proc && !this.proc.killed) return;
    void this.sendRequest({ cmd: 'warmup', suite }, 15_000);
  }

  convert(suite: 'word' | 'ppt', src: string, dst: string): Promise<boolean> {
    return this.sendRequest({ cmd: 'convert', suite, src, dst }, CONVERT_TIMEOUT_MS);
  }

  shutdown(force = false): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const p = this.proc;
    this.proc = null;
    this.readyPromise = null;

    if (force) {
      if (p && !p.killed) {
        try {
          p.kill();
        } catch {}
      }
      this.killOwnedPids();
      return;
    }

    if (p && !p.killed) {
      try {
        p.stdin.write('{"cmd":"quit"}\n');
        p.stdin.end();
      } catch {
        // 忽略写入关闭流错误
      }
      setTimeout(() => {
        if (!p.killed) {
          try {
            p.kill();
          } catch {}
        }
        this.killOwnedPids();
      }, 2500).unref?.();
    } else {
      this.killOwnedPids();
    }
  }

  async shutdownAsync(graceMs = 2000): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const p = this.proc;
    this.proc = null;
    this.readyPromise = null;

    if (!p || p.killed || p.exitCode !== null) {
      this.killOwnedPids();
      return;
    }

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (!p.killed && p.exitCode === null) {
          try {
            p.kill();
          } catch {}
        }
        this.killOwnedPids();
        resolve();
      };
      const timer = setTimeout(finish, graceMs);
      p.once('exit', finish);
      try {
        p.stdin.write('{"cmd":"quit"}\n');
        p.stdin.end();
      } catch {
        finish();
      }
    });
  }
}

const worker = new OfficeComWorker();

export function warmupOfficeWorker(suite: 'word' | 'ppt' = 'word'): void {
  worker.warmup(suite);
}

async function tryConvertWithLibreOffice(srcPath: string, outDir: string): Promise<string | null> {
  const bins = process.platform === 'darwin'
    ? ['soffice', '/Applications/LibreOffice.app/Contents/MacOS/soffice']
    : ['soffice', 'libreoffice'];
  const baseName = path.basename(srcPath, path.extname(srcPath));
  const expectedPdf = path.join(outDir, `${baseName}.pdf`);

  const profileUri = `file:///${path.join(outDir, 'lo-profile').replace(/\\/g, '/')}`;
  for (const bin of bins) {
    try {
      await execFileAsync(
        bin,
        [`-env:UserInstallation=${profileUri}`, '--headless', '--convert-to', 'pdf', '--outdir', outDir, srcPath],
        { timeout: CONVERT_TIMEOUT_MS, windowsHide: true },
      );
      const st = await fs.stat(expectedPdf);
      if (st.isFile() && st.size > 0) return expectedPdf;
    } catch {
      // 尝试下一个候选命令
    }
  }
  return null;
}

/**
 * 通过常驻热 WPS/Office COM Worker（Windows）或 LibreOffice（跨平台兜底）静默导出高保真 PDF，
 * 命中缓存时直接读取本地 PDF，首次之后单文件转换仅需约 200-400ms。
 */
export async function tryConvertOfficeToPdf(
  meta: FileMeta,
  suite: 'word' | 'ppt',
): Promise<PdfPayload | null> {
  const cacheDir = getCacheDir();
  await fs.mkdir(cacheDir, { recursive: true });

  const key = crypto
    .createHash('sha256')
    .update(`${meta.path}::${meta.mtimeMs}::${meta.size}`)
    .digest('hex')
    .slice(0, 24);
  const cachedPdfPath = path.join(cacheDir, `${key}.pdf`);

  try {
    const st = await fs.stat(cachedPdfPath);
    if (st.isFile() && st.size > 0) {
      const buf = await fs.readFile(cachedPdfPath);
      return {
        kind: 'pdf',
        meta: { ...meta, kind: 'pdf' },
        base64: buf.toString('base64'),
      };
    }
  } catch {
    // 未命中缓存
  }

  const tmpPdfPath = path.join(cacheDir, `${key}.${process.pid}.${Date.now()}.tmp.pdf`);
  let producedPath: string | null = null;
  try {
    if (process.platform === 'win32') {
      const ok = await worker.convert(suite, meta.path, tmpPdfPath);
      if (ok) producedPath = tmpPdfPath;
    }

    if (!producedPath) {
      const loTmpDir = path.join(cacheDir, `lo-${process.pid}-${Date.now()}`);
      await fs.mkdir(loTmpDir, { recursive: true });
      try {
        const loPdf = await tryConvertWithLibreOffice(meta.path, loTmpDir);
        if (loPdf) {
          await fs.copyFile(loPdf, tmpPdfPath);
          producedPath = tmpPdfPath;
        }
      } finally {
        await fs.rm(loTmpDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    if (!producedPath) {
      await fs.unlink(tmpPdfPath).catch(() => {});
      return null;
    }

    const st = await fs.stat(producedPath);
    if (!st.isFile() || st.size === 0 || st.size > SIZE_LIMITS.PDF) {
      await fs.unlink(producedPath).catch(() => {});
      return null;
    }

    await fs.rename(producedPath, cachedPdfPath).catch(async () => {
      await fs.copyFile(producedPath!, cachedPdfPath);
      await fs.unlink(producedPath!).catch(() => {});
    });
    void pruneCache(cacheDir);

    const buf = await fs.readFile(cachedPdfPath);
    return {
      kind: 'pdf',
      meta: { ...meta, kind: 'pdf' },
      base64: buf.toString('base64'),
    };
  } catch {
    await fs.unlink(tmpPdfPath).catch(() => {});
    return null;
  }
}
