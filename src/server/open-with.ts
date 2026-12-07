import { execFile, spawn, type SpawnOptions } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  OpenWithAppInfo,
  OpenWithLaunchResult,
  OpenWithListResult,
  OpenWithMode,
} from '../shared/types.js';
import { resolveReadableFile } from './security.js';

const execFileAsync = promisify(execFile);

const CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 64;
const MAX_APPS = 12;

/** 禁止通过「系统默认方式」直接触发执行的可执行/脚本扩展名 */
const EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.msi',
  '.msp',
  '.bat',
  '.cmd',
  '.com',
  '.scr',
  '.pif',
  '.vbs',
  '.vbe',
  '.js',
  '.jse',
  '.wsf',
  '.wsh',
  '.ps1',
  '.psm1',
  '.hta',
  '.reg',
  '.msc',
  '.cpl',
  '.lnk',
  '.appref-ms',
]);

/** 不应出现在「打开方式」候选清单中的系统内部/宿主辅助进程 */
const IGNORED_EXES = new Set([
  'pickerhost.exe',
  'msedgewebview2.exe',
  'wechatappex.exe',
  'rundll32.exe',
  'dllhost.exe',
  'openwith.exe',
  'explorer.exe',
  'cmd.exe',
  'powershell.exe',
  'pwsh.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'conhost.exe',
  'iexplore.exe',
]);

/** 常见文本/代码类后缀（当注册表关联较少时补充常用编辑器如 VS Code / 记事本） */
const TEXT_LIKE_EXTS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.mdx',
  '.json',
  '.jsonc',
  '.jsonl',
  '.ndjson',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.ini',
  '.cfg',
  '.conf',
  '.log',
  '.csv',
  '.tsv',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.less',
  '.svg',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.java',
  '.go',
  '.rs',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.cs',
  '.php',
  '.rb',
  '.sh',
  '.ps1',
  '.bat',
  '.cmd',
  '.sql',
  '.srt',
  '.vtt',
  '.ipynb',
  '',
]);

interface DiscoveredApp {
  id: string;
  name: string;
  exeName: string;
  exePath: string;
  argsTemplate: string[];
  isDefault: boolean;
  iconDataUri?: string;
}

interface RawWinAppEntry {
  name?: string;
  exePath?: string;
  rawCommand?: string;
  isDefault?: boolean;
  iconDataUri?: string;
}

const discoveryCache = new Map<string, { expiresAt: number; apps: DiscoveredApp[] }>();

/**
 * 一次性只读查询指定扩展名在 Windows 注册表中的关联应用（UserChoice / OpenWithProgids / OpenWithList）。
 * 通过环境变量 FP_TARGET_EXT 传参，避免任何脚本拼接转义风险。
 */
const WIN_DISCOVER_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'SilentlyContinue'
$ext = [string]$env:FP_TARGET_EXT
$fallbackJson = [string]$env:FP_FALLBACK_APPS

try { Add-Type -AssemblyName System.Drawing } catch {}

$results = New-Object 'System.Collections.Generic.List[object]'
$seenProgIds = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$seenExes = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$seenExePaths = New-Object 'System.Collections.Generic.HashSet[string]' ([System.StringComparer]::OrdinalIgnoreCase)
$iconCache = @{}

function Get-ExeIconDataUri([string]$exePath) {
  if ([string]::IsNullOrWhiteSpace($exePath)) { return '' }
  $key = $exePath.ToLowerInvariant()
  if ($iconCache.ContainsKey($key)) { return $iconCache[$key] }
  $uri = ''
  $ico = $null; $bmp = $null; $ms = $null
  try {
    $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($exePath)
    if ($ico) {
      $bmp = $ico.ToBitmap()
      $ms = New-Object System.IO.MemoryStream
      $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      $uri = 'data:image/png;base64,' + [Convert]::ToBase64String($ms.ToArray())
    }
  } catch {
    $uri = ''
  } finally {
    if ($ms) { $ms.Dispose() }
    if ($bmp) { $bmp.Dispose() }
    if ($ico) { $ico.Dispose() }
  }
  $iconCache[$key] = $uri
  return $uri
}

function Get-RegDefault([string]$keyPath) {
  if (-not (Test-Path -LiteralPath $keyPath)) { return $null }
  try { return [string](Get-Item -LiteralPath $keyPath).GetValue('') } catch { return $null }
}

function Get-RegValue([string]$keyPath, [string]$valName) {
  if (-not (Test-Path -LiteralPath $keyPath)) { return $null }
  try { return [string](Get-Item -LiteralPath $keyPath).GetValue($valName) } catch { return $null }
}

function Extract-ExeFromCommand([string]$cmd) {
  if ([string]::IsNullOrWhiteSpace($cmd)) { return $null }
  $expanded = [Environment]::ExpandEnvironmentVariables($cmd.Trim())
  if ($expanded.StartsWith('"')) {
    $end = $expanded.IndexOf('"', 1)
    if ($end -gt 1) { return $expanded.Substring(1, $end - 1) }
  }
  $idx = $expanded.IndexOf('.exe', [System.StringComparison]::OrdinalIgnoreCase)
  if ($idx -gt 0) {
    return $expanded.Substring(0, $idx + 4).Trim('"')
  }
  return ($expanded -split '\\s+')[0].Trim('"')
}

function Resolve-DisplayName([string]$exePath, [string[]]$candidates) {
  foreach ($c in $candidates) {
    if (-not [string]::IsNullOrWhiteSpace($c)) {
      $t = $c.Trim()
      if (-not $t.StartsWith('@') -and $t.Length -le 80) {
        return $t
      }
    }
  }
  try {
    $vi = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath)
    foreach ($v in @($vi.FileDescription, $vi.ProductName)) {
      if (-not [string]::IsNullOrWhiteSpace($v)) {
        $t = $v.Trim()
        if ($t.Length -le 80) { return $t }
      }
    }
  } catch {}
  return [System.IO.Path]::GetFileNameWithoutExtension($exePath)
}

function Add-ProgId([string]$progId, [bool]$isDefault) {
  if ([string]::IsNullOrWhiteSpace($progId)) { return }
  $pidTrim = $progId.Trim()
  if (-not $seenProgIds.Add($pidTrim)) { return }
  $cmd = Get-RegDefault "Registry::HKEY_CLASSES_ROOT\\$pidTrim\\shell\\open\\command"
  if ([string]::IsNullOrWhiteSpace($cmd)) { return }
  $exe = Extract-ExeFromCommand $cmd
  if ([string]::IsNullOrWhiteSpace($exe) -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return }

  $friendly = Get-RegValue "Registry::HKEY_CLASSES_ROOT\\$pidTrim\\shell\\open" 'FriendlyAppName'
  $appName = Get-RegValue "Registry::HKEY_CLASSES_ROOT\\$pidTrim\\Application" 'ApplicationName'
  $name = Resolve-DisplayName $exe @($friendly, $appName)
  [void]$seenExePaths.Add($exe)
  $results.Add(@{
    name = [string]$name
    exePath = [string]$exe
    rawCommand = [string][Environment]::ExpandEnvironmentVariables($cmd.Trim())
    isDefault = [bool]$isDefault
    iconDataUri = [string](Get-ExeIconDataUri $exe)
  })
}

function Add-ExeName([string]$exeName) {
  if ([string]::IsNullOrWhiteSpace($exeName)) { return }
  $clean = $exeName.Trim()
  if (-not $clean.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) { return }
  if (-not $seenExes.Add($clean)) { return }

  $appRoot = "Registry::HKEY_CLASSES_ROOT\\Applications\\$clean"
  if (Test-Path -LiteralPath $appRoot) {
    $noOpen = (Get-Item -LiteralPath $appRoot).GetValue('NoOpenWith')
    if ($null -ne $noOpen) { return }
  }

  $cmd = Get-RegDefault "$appRoot\\shell\\open\\command"
  $exe = $null
  if (-not [string]::IsNullOrWhiteSpace($cmd)) {
    $exe = Extract-ExeFromCommand $cmd
  }
  if ([string]::IsNullOrWhiteSpace($exe) -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) {
    foreach ($regRoot in @('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths', 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths')) {
      $cand = Get-RegDefault "$regRoot\\$clean"
      if (-not [string]::IsNullOrWhiteSpace($cand)) {
        $cand = [Environment]::ExpandEnvironmentVariables($cand.Trim('"'))
        if (Test-Path -LiteralPath $cand -PathType Leaf) {
          $exe = $cand
          $cmd = '"' + $exe + '" "%1"'
          break
        }
      }
    }
  }
  if ([string]::IsNullOrWhiteSpace($exe) -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { return }

  $friendly = Get-RegValue $appRoot 'FriendlyAppName'
  $name = Resolve-DisplayName $exe @($friendly)
  [void]$seenExePaths.Add($exe)
  $results.Add(@{
    name = [string]$name
    exePath = [string]$exe
    rawCommand = [string][Environment]::ExpandEnvironmentVariables($cmd.Trim())
    isDefault = $false
    iconDataUri = [string](Get-ExeIconDataUri $exe)
  })
}

if (-not [string]::IsNullOrWhiteSpace($ext)) {
  $userChoice = Get-RegValue "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\$ext\\UserChoice" 'ProgId'
  if (-not [string]::IsNullOrWhiteSpace($userChoice)) {
    Add-ProgId $userChoice $true
  }

  $defaultProg = Get-RegDefault "Registry::HKEY_CLASSES_ROOT\\$ext"
  if (-not [string]::IsNullOrWhiteSpace($defaultProg)) {
    Add-ProgId $defaultProg ([string]::IsNullOrWhiteSpace($userChoice))
  }

  foreach ($progKey in @(
    "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\$ext\\OpenWithProgids",
    "Registry::HKEY_CLASSES_ROOT\\$ext\\OpenWithProgids"
  )) {
    if (Test-Path -LiteralPath $progKey) {
      foreach ($vn in (Get-Item -LiteralPath $progKey).GetValueNames()) {
        if (-not [string]::IsNullOrWhiteSpace($vn)) {
          Add-ProgId $vn $false
        }
      }
    }
  }

  $hkcuList = "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\$ext\\OpenWithList"
  if (Test-Path -LiteralPath $hkcuList) {
    $item = Get-Item -LiteralPath $hkcuList
    foreach ($vn in $item.GetValueNames()) {
      if ($vn -eq 'MRUList') { continue }
      $val = [string]$item.GetValue($vn)
      if ($val -and $val.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) {
        Add-ExeName $val
      }
    }
  }

  $hkcrList = "Registry::HKEY_CLASSES_ROOT\\$ext\\OpenWithList"
  if (Test-Path -LiteralPath $hkcrList) {
    foreach ($sub in (Get-ChildItem -LiteralPath $hkcrList)) {
      if ($sub.PSChildName -and $sub.PSChildName.EndsWith('.exe', [System.StringComparison]::OrdinalIgnoreCase)) {
        Add-ExeName $sub.PSChildName
      }
    }
  }
}

if (-not [string]::IsNullOrWhiteSpace($fallbackJson)) {
  try {
    $fallbacks = ConvertFrom-Json -InputObject $fallbackJson
    foreach ($fb in @($fallbacks)) {
      $fbExe = [string]$fb.exePath
      if ([string]::IsNullOrWhiteSpace($fbExe)) { continue }
      if ($seenExePaths.Contains($fbExe)) { continue }
      if (-not (Test-Path -LiteralPath $fbExe -PathType Leaf)) { continue }
      [void]$seenExePaths.Add($fbExe)
      $results.Add(@{
        name = [string]$fb.name
        exePath = $fbExe
        rawCommand = '"' + $fbExe + '" "%1"'
        isDefault = $false
        iconDataUri = [string](Get-ExeIconDataUri $fbExe)
      })
    }
  } catch {}
}

if ($results.Count -eq 0) {
  [Console]::Out.WriteLine('[]')
} else {
  $json = ConvertTo-Json -InputObject $results.ToArray() -Compress -Depth 3
  [Console]::Out.WriteLine($json)
}
`;

const WIN_DISCOVER_ENCODED = Buffer.from(WIN_DISCOVER_SCRIPT, 'utf16le').toString('base64');
const WIN_DEFAULT_OPEN_ENCODED = Buffer.from(
  '[void][System.Diagnostics.Process]::Start((New-Object System.Diagnostics.ProcessStartInfo -Property @{ FileName = $env:FP_TARGET_FILE; UseShellExecute = $true }))',
  'utf16le',
).toString('base64');

/** 将 Windows 命令行参数串安全切分为 argv 数组（不经过任何 shell） */
function splitWindowsCommandArgs(rawTail: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let hasToken = false;

  for (let i = 0; i < rawTail.length; i++) {
    const ch = rawTail[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      hasToken = true;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) {
    args.push(current);
  }
  return args;
}

/** 从 Windows shell\open\command 解析可执行文件与模板参数 */
function parseWindowsCommandTemplate(
  rawCommand: string,
  fallbackExePath: string,
): { exePath: string; argsTemplate: string[] } {
  const trimmed = rawCommand.trim();
  let exePath = fallbackExePath;
  let tail = '';

  if (trimmed.startsWith('"')) {
    const endIdx = trimmed.indexOf('"', 1);
    if (endIdx > 1) {
      exePath = trimmed.slice(1, endIdx);
      tail = trimmed.slice(endIdx + 1).trim();
    }
  } else {
    const lower = trimmed.toLowerCase();
    const exeIdx = lower.indexOf('.exe');
    if (exeIdx > 0) {
      exePath = trimmed.slice(0, exeIdx + 4).replace(/^"|"$/g, '');
      tail = trimmed.slice(exeIdx + 4).trim();
    }
  }

  const rawArgs = splitWindowsCommandArgs(tail);
  // 过滤多余占位符（如 SumatraPDF 的 %2 %3 %4 或 %*）
  const filteredArgs = rawArgs.filter((arg) => !/^%[2-9*]$/.test(arg));
  const hasPrimaryPlaceholder = filteredArgs.some((arg) => /%[1LV]/i.test(arg));
  const argsTemplate = hasPrimaryPlaceholder ? filteredArgs : [...filteredArgs, '%1'];

  return { exePath, argsTemplate };
}

function buildAppId(exePath: string, argsTemplate: string[]): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${exePath.toLowerCase()}\0${argsTemplate.join('\0').toLowerCase()}`)
    .digest('hex')
    .slice(0, 12);
  return `app_${hash}`;
}

function makeFallbackEditorCandidates(ext: string): Array<{ name: string; exePath: string }> {
  if (process.platform !== 'win32') return [];
  const candidates: Array<{ name: string; exePath: string }> = [];
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA || '';
  const systemRoot = process.env.SystemRoot || 'C:\\Windows';

  if (TEXT_LIKE_EXTS.has(ext)) {
    if (localAppData) {
      candidates.push({
        name: 'Visual Studio Code',
        exePath: path.join(localAppData, 'Programs', 'Microsoft VS Code', 'Code.exe'),
      });
    }
    candidates.push({
      name: 'Visual Studio Code',
      exePath: path.join(programFiles, 'Microsoft VS Code', 'Code.exe'),
    });
    candidates.push({
      name: 'Notepad++',
      exePath: path.join(programFiles, 'Notepad++', 'notepad++.exe'),
    });
    candidates.push({
      name: '记事本',
      exePath: path.join(systemRoot, 'System32', 'notepad.exe'),
    });
  }

  if (['.html', '.htm', '.svg', '.pdf', '.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    candidates.push({
      name: 'Google Chrome',
      exePath: path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    });
    candidates.push({
      name: 'Microsoft Edge',
      exePath: path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    });
  }

  return candidates;
}

async function discoverWindowsAppsForExt(ext: string): Promise<DiscoveredApp[]> {
  const cacheKey = ext.toLowerCase();
  const cached = discoveryCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.apps;
  }

  const fallbackCandidates = makeFallbackEditorCandidates(cacheKey);
  let rawEntries: RawWinAppEntry[] = [];
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_DISCOVER_ENCODED],
      {
        env: {
          ...process.env,
          FP_TARGET_EXT: cacheKey,
          FP_FALLBACK_APPS: JSON.stringify(fallbackCandidates),
        },
        timeout: 6_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
      },
    );
    const trimmed = stdout.trim();
    if (trimmed) {
      const parsed = JSON.parse(trimmed) as RawWinAppEntry | RawWinAppEntry[];
      rawEntries = Array.isArray(parsed) ? parsed : [parsed];
    }
  } catch {
    rawEntries = [];
  }

  const deduped: DiscoveredApp[] = [];
  const seenExePaths = new Set<string>();

  const pushApp = (
    name: string,
    exePath: string,
    argsTemplate: string[],
    isDefault: boolean,
    iconDataUri?: string,
  ): void => {
    const exeName = path.basename(exePath);
    if (IGNORED_EXES.has(exeName.toLowerCase())) return;
    if (!fs.existsSync(exePath)) return;

    const validIcon =
      iconDataUri && iconDataUri.startsWith('data:image/png;base64,') ? iconDataUri : undefined;

    const exeKey = exePath.toLowerCase();
    if (seenExePaths.has(exeKey)) {
      const existing = deduped.find((item) => item.exePath.toLowerCase() === exeKey);
      if (existing) {
        if (isDefault) existing.isDefault = true;
        if (!existing.iconDataUri && validIcon) existing.iconDataUri = validIcon;
      }
      return;
    }
    seenExePaths.add(exeKey);

    deduped.push({
      id: buildAppId(exePath, argsTemplate),
      name: name.trim() || path.basename(exePath, path.extname(exePath)),
      exeName,
      exePath,
      argsTemplate,
      isDefault,
      iconDataUri: validIcon,
    });
  };

  for (const entry of rawEntries) {
    if (!entry?.exePath || !entry?.rawCommand) continue;
    const { exePath, argsTemplate } = parseWindowsCommandTemplate(entry.rawCommand, entry.exePath);
    pushApp(entry.name || '', exePath, argsTemplate, Boolean(entry.isDefault), entry.iconDataUri);
  }

  // 若 PowerShell 异常返回空，兜底保留本地常用编辑器（无图标但可用）
  for (const cand of fallbackCandidates) {
    if (deduped.length >= MAX_APPS) break;
    if (seenExePaths.has(cand.exePath.toLowerCase())) continue;
    pushApp(cand.name, cand.exePath, ['%1'], false);
  }

  // 默认应用排最前，其余保持注册表优先顺序
  deduped.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  const finalApps = deduped.slice(0, MAX_APPS);

  if (discoveryCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = discoveryCache.keys().next().value;
    if (firstKey !== undefined) discoveryCache.delete(firstKey);
  }
  discoveryCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, apps: finalApps });
  return finalApps;
}

async function discoverAppsForExt(ext: string): Promise<DiscoveredApp[]> {
  if (process.platform === 'win32') {
    return discoverWindowsAppsForExt(ext);
  }
  return [];
}

function getRevealLabel(): string {
  if (process.platform === 'win32') return '在资源管理器中显示';
  if (process.platform === 'darwin') return '在 Finder 中显示';
  return '在文件管理器中显示';
}

function getDefaultBlockedReason(ext: string): string | undefined {
  if (EXECUTABLE_EXTENSIONS.has(ext.toLowerCase())) {
    return '可执行或脚本文件不支持默认直接运行，请选择具体编辑器打开';
  }
  return undefined;
}

/** 列出指定本地文件可用的本机应用列表与系统打开能力 */
export async function listOpenWithApps(rawPath: string): Promise<OpenWithListResult> {
  const { resolvedPath } = await resolveReadableFile(rawPath, { skipSizeLimit: true });
  const ext = path.extname(resolvedPath).toLowerCase();
  const discovered = await discoverAppsForExt(ext);

  const apps: OpenWithAppInfo[] = discovered.map((item) => ({
    id: item.id,
    name: item.name,
    exeName: item.exeName,
    isDefault: item.isDefault || undefined,
    iconDataUri: item.iconDataUri,
  }));

  const defaultApp = discovered.find((item) => item.isDefault);
  return {
    filePath: resolvedPath,
    fileName: path.basename(resolvedPath),
    ext,
    defaultAppName: defaultApp?.name,
    defaultAppIcon: defaultApp?.iconDataUri,
    apps,
    supportsPicker: process.platform === 'win32',
    revealLabel: getRevealLabel(),
    defaultBlockedReason: getDefaultBlockedReason(ext),
  };
}

function spawnDetached(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
      ...options,
    });
    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

function buildLaunchArgs(argsTemplate: string[], filePath: string): string[] {
  let replaced = false;
  const out = argsTemplate.map((token) => {
    if (/%[1LV]/i.test(token)) {
      replaced = true;
      return token.replace(/%[1LV]/gi, filePath);
    }
    return token;
  });
  if (!replaced) {
    out.push(filePath);
  }
  return out;
}

/** 安全调用系统默认应用、系统「打开方式」弹窗、资源管理器或指定已发现应用打开文件 */
export async function openFileWithApp(
  rawPath: string,
  mode: OpenWithMode,
  appId?: string,
): Promise<OpenWithLaunchResult> {
  const { resolvedPath } = await resolveReadableFile(rawPath, { skipSizeLimit: true });
  if (/[\0\r\n]/.test(resolvedPath)) {
    throw new Error('文件路径包含非法控制字符');
  }
  const ext = path.extname(resolvedPath).toLowerCase();

  if (mode === 'reveal') {
    if (process.platform === 'win32') {
      if (resolvedPath.includes('"')) {
        throw new Error('文件路径包含非法引号字符');
      }
      await spawnDetached('explorer.exe', [`/select,"${resolvedPath}"`], {
        windowsVerbatimArguments: true,
      });
    } else if (process.platform === 'darwin') {
      await spawnDetached('open', ['-R', resolvedPath]);
    } else {
      await spawnDetached('xdg-open', [path.dirname(resolvedPath)]);
    }
    return {
      ok: true,
      mode,
      appName: getRevealLabel(),
      filePath: resolvedPath,
    };
  }

  if (mode === 'picker') {
    if (process.platform !== 'win32') {
      throw new Error('当前操作系统暂不支持系统「打开方式」弹窗');
    }
    if (resolvedPath.includes('"')) {
      throw new Error('文件路径包含非法引号字符');
    }
    // OpenAs_RunDLL 要求原始路径不带外层引号，配合 windowsVerbatimArguments 可完美处理空格与中文路径
    await spawnDetached('rundll32.exe', ['shell32.dll,OpenAs_RunDLL', resolvedPath], {
      windowsVerbatimArguments: true,
    });
    return {
      ok: true,
      mode,
      appName: '系统打开方式',
      filePath: resolvedPath,
    };
  }

  if (mode === 'default') {
    const blockedReason = getDefaultBlockedReason(ext);
    if (blockedReason) {
      throw new Error(blockedReason);
    }
    if (process.platform === 'win32') {
      // 通过环境变量传入路径并走 Win32 ShellExecuteEx，兼容 UWP/商店应用且无任何引号转义问题
      await execFileAsync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', WIN_DEFAULT_OPEN_ENCODED],
        {
          env: { ...process.env, FP_TARGET_FILE: resolvedPath },
          windowsHide: true,
          timeout: 10_000,
        },
      );
    } else if (process.platform === 'darwin') {
      await spawnDetached('open', [resolvedPath]);
    } else {
      await spawnDetached('xdg-open', [resolvedPath]);
    }
    return {
      ok: true,
      mode,
      appName: '系统默认应用',
      filePath: resolvedPath,
    };
  }

  if (mode === 'app') {
    if (!appId || typeof appId !== 'string') {
      throw new Error('缺少目标应用 ID');
    }
    const discovered = await discoverAppsForExt(ext);
    const target = discovered.find((item) => item.id === appId);
    if (!target) {
      throw new Error('未找到指定的应用，请重新展开「打开方式」菜单后重试');
    }
    const launchArgs = buildLaunchArgs(target.argsTemplate, resolvedPath);
    await spawnDetached(target.exePath, launchArgs, { windowsHide: false });
    return {
      ok: true,
      mode,
      appName: target.name,
      filePath: resolvedPath,
    };
  }

  throw new Error(`不支持的打开模式：${String(mode)}`);
}
