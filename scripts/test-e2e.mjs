import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const samplesDir = path.join(rootDir, 'samples');

async function generateSamples() {
  await fs.mkdir(samplesDir, { recursive: true });

  // 1. 生成多 Sheet + 公式 + 合并单元格的 .xlsx 样本
  const wb = XLSX.utils.book_new();
  const detailRows = [
    ['区域', '产品', '单价', '销量', '小计'],
    ['华东', '旗舰键盘', 599, 120, { f: 'C2*D2', v: 71880, t: 'n' }],
    ['华东', '静音鼠标', 199, 340, { f: 'C3*D3', v: 67660, t: 'n' }],
    ['华南', '4K 显示器', 2499, 45, { f: 'C4*D4', v: 112455, t: 'n' }],
    ['华北', '扩展坞', 329, 210, { f: 'C5*D5', v: 69090, t: 'n' }],
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(detailRows);
  ws1['!merges'] = [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }];
  XLSX.utils.book_append_sheet(wb, ws1, '销售明细');

  const summaryRows = [
    ['指标', '数值', '说明'],
    ['总销售额', 321085, '四项产品合计'],
    ['SKU 数量', 4, '覆盖三大区域'],
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, ws2, '汇总概览');

  XLSX.writeFile(wb, path.join(samplesDir, 'sales-report.xlsx'));

  // 2. 生成 HTML + 同目录相对 CSS 样本
  await fs.writeFile(
    path.join(samplesDir, 'demo.css'),
    `.card { border: 1px solid #0969da; border-radius: 8px; padding: 16px; background: #f6f8fa; }\n.title { color: #0969da; margin-top: 0; }`,
    'utf-8',
  );
  await fs.writeFile(
    path.join(samplesDir, 'demo-page.html'),
    `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>HTML 本地预览示例</title>
  <link rel="stylesheet" href="./demo.css" />
</head>
<body>
  <div class="card">
    <h1 class="title">本地 HTML 预览测试</h1>
    <p>这段文字的卡片样式来自同目录 <code>demo.css</code>，由插件自动安全内联。</p>
    <table border="1" cellpadding="6">
      <tr><th>项目</th><th>状态</th></tr>
      <tr><td>Shadow DOM 样式隔离</td><td>已启用</td></tr>
      <tr><td>XSS 脚本拦截</td><td>已启用</td></tr>
    </table>
  </div>
  <script>window.__shouldNotExecute = true;</script>
</body>
</html>`,
    'utf-8',
  );

  // 3. 生成 Jupyter Notebook 样本
  await fs.writeFile(
    path.join(samplesDir, 'notebook.ipynb'),
    JSON.stringify(
      {
        nbformat: 4,
        nbformat_minor: 5,
        metadata: { kernelspec: { display_name: 'Python 3', name: 'python3' } },
        cells: [
          { cell_type: 'markdown', metadata: {}, source: ['# 数据分析示例\n', '展示 Notebook 预览效果。'] },
          {
            cell_type: 'code',
            execution_count: 1,
            metadata: {},
            source: ['total = 71880 + 67660\n', 'print("华东合计:", total)'],
            outputs: [{ output_type: 'stream', name: 'stdout', text: ['华东合计: 139540\n'] }],
          },
        ],
      },
      null,
      2,
    ),
    'utf-8',
  );

  // 4. 生成 .zip 测试样本（内含文件夹、json 与 markdown）
  const zip = new JSZip();
  zip.file('docs/readme.md', '# ZIP 包内文档\n\n支持直接点开预览！');
  zip.file('data/config.json', JSON.stringify({ ok: true, version: '1.2.0' }, null, 2));
  const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(path.join(samplesDir, 'demo-archive.zip'), zipBuf);

  // 5. 生成 .srt 字幕样本（用于测试默认关闭分类的按需开关与排序）
  await fs.writeFile(
    path.join(samplesDir, 'demo.srt'),
    `1\n00:00:01,000 --> 00:00:04,000\n欢迎使用 Antigravity File Preview\n\n2\n00:00:04,500 --> 00:00:08,000\n支持按分类开关按需加载解析器\n`,
    'utf-8',
  );

  // 6. 生成 multipart + base64 编码的 .eml 邮件样本
  const b64Body = Buffer.from('<p>你好，这是 Base64 编码的 HTML 邮件正文！</p>', 'utf-8').toString('base64');
  await fs.writeFile(
    path.join(samplesDir, 'demo.eml'),
    [
      'From: Alice <alice@example.com>',
      'To: Bob <bob@example.com>',
      'Subject: =?UTF-8?B?5rWL6K+V576k5Lu2?=',
      'Date: Thu, 03 Dec 2026 10:00:00 +0800',
      'Content-Type: multipart/alternative; boundary="bnd123"',
      '',
      '--bnd123',
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: base64',
      '',
      b64Body,
      '--bnd123--',
    ].join('\r\n'),
    'utf-8',
  );

  // 7. 若当前 Node 支持内置 node:sqlite，生成 .sqlite 测试样本
  try {
    const sqlite = await import('node:sqlite');
    if (sqlite?.DatabaseSync) {
      const dbPath = path.join(samplesDir, 'demo.sqlite');
      await fs.rm(dbPath, { force: true });
      const db = new sqlite.DatabaseSync(dbPath);
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price INTEGER);');
      db.exec("INSERT INTO items (name, price) VALUES ('Keyboard', 599), ('Mouse', 199);");
      db.close();
    }
  } catch {
    // 低版本 Node 跳过 sqlite 样本
  }
}

async function runTests() {
  await generateSamples();

  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(rootDir, 'dist', 'server.cjs')],
    env: {
      ...process.env,
      FILE_PREVIEW_DATA_DIR: path.join(rootDir, '.tmp-test-data'),
      FILE_PREVIEW_APP_HTML: path.join(rootDir, 'dist', 'app.html'),
    },
  });

  const client = new Client({ name: 'e2e-tester', version: '1.0.0' });
  await client.connect(transport);

  try {
    // 1. 验证 UI Resource
    const resources = await client.listResources();
    const uiRes = resources.resources.find((r) => r.uri === 'ui://file-preview/app.html');
    assert.ok(uiRes, 'UI resource must be registered');
    assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://file-preview/app.html' });
    const htmlContent = readRes.contents[0]?.text ?? '';
    assert.ok(htmlContent.includes('<!doctype html>') && htmlContent.length > 50_000, 'Bundled app.html must be non-empty');

    // 2. 验证 Tools 与 Entrypoints 元数据
    const tools = await client.listTools();
    const previewTool = tools.tools.find((t) => t.name === 'preview_file');
    assert.ok(previewTool, 'preview_file tool must exist');
    const meta = previewTool._meta;
    assert.ok(meta, 'preview_file must declare _meta');
    assert.equal(meta.ui?.resourceUri, 'ui://file-preview/app.html');
    const entrypoints = meta['com.google.antigravity/ui']?.entrypoints;
    assert.equal(entrypoints?.length, 1, 'global entrypoint must be present (aux_pane is served by sidecar)');

    // 3. 验证空参数调用（模拟侧边栏 + 菜单打开）
    const emptyRes = await client.callTool({ name: 'preview_file', arguments: {} });
    assert.equal(emptyRes.isError, undefined);
    assert.equal(emptyRes.structuredContent?.mode, 'browser');

    // 4. 验证 XLSX 加载、多 Sheet、公式、过滤与排序
    const xlsxPath = path.join(samplesDir, 'sales-report.xlsx');
    const xlsxRes = await client.callTool({
      name: 'app_load_file',
      arguments: { path: xlsxPath, search: '华东', sortCol: 2, sortDir: 'asc' },
    });
    assert.equal(xlsxRes.isError, undefined);
    const xlsxPayload = xlsxRes.structuredContent?.payload;
    assert.equal(xlsxPayload?.kind, 'spreadsheet');
    assert.equal(xlsxPayload?.sheets?.length, 2);
    assert.equal(xlsxPayload?.filteredRows, 2);
    const firstRow = xlsxPayload?.rows?.[0];
    assert.equal(firstRow?.[1]?.v, '静音鼠标');
    assert.equal(firstRow?.[4]?.f, '=C3*D3');

    // 5. 验证 HTML 加载与本地 CSS 内联
    const htmlPath = path.join(samplesDir, 'demo-page.html');
    const htmlRes = await client.callTool({ name: 'app_load_file', arguments: { path: htmlPath } });
    const htmlPayload = htmlRes.structuredContent?.payload;
    assert.equal(htmlPayload?.kind, 'html');
    assert.equal(htmlPayload?.hasScripts, true);
    assert.ok(String(htmlPayload?.inlinedHtml).includes('<style>'), 'Local demo.css must be inlined');

    // 6. 验证 Notebook 加载
    const nbPath = path.join(samplesDir, 'notebook.ipynb');
    const nbRes = await client.callTool({ name: 'app_load_file', arguments: { path: nbPath } });
    const nbPayload = nbRes.structuredContent?.payload;
    assert.equal(nbPayload?.kind, 'ipynb');
    assert.equal(nbPayload?.cells?.length, 2);

    // 7. 验证 ZIP 压缩包列表与包内文件安全提取预览
    const zipPath = path.join(samplesDir, 'demo-archive.zip');
    const zipRes = await client.callTool({ name: 'app_load_file', arguments: { path: zipPath } });
    const zipPayload = zipRes.structuredContent?.payload;
    assert.equal(zipPayload?.kind, 'archive');
    assert.equal(zipPayload?.totalFiles, 2);

    const innerRes = await client.callTool({
      name: 'app_load_archive_entry',
      arguments: { archivePath: zipPath, entryPath: 'data/config.json' },
    });
    assert.equal(innerRes.isError, undefined);
    assert.equal(innerRes.structuredContent?.payload?.kind, 'json');
    assert.equal(innerRes.structuredContent?.payload?.parsed?.version, '1.2.0');

    // 防 Zip Slip 与参数注入校验
    const slipRes = await client.callTool({
      name: 'app_load_archive_entry',
      arguments: { archivePath: zipPath, entryPath: '../secret.txt' },
    });
    assert.equal(slipRes.isError, true, 'Zip Slip path must be blocked');

    const argInjRes = await client.callTool({
      name: 'app_load_archive_entry',
      arguments: { archivePath: zipPath, entryPath: '--checkpoint-action=exec=id' },
    });
    assert.equal(argInjRes.isError, true, 'Leading-dash entryPath must be blocked');

    // 8. 验证分类开关拦截、按需开启与字幕排序（subtitle 默认关闭）
    const srtPath = path.join(samplesDir, 'demo.srt');
    const srtBlocked = await client.callTool({ name: 'app_load_file', arguments: { path: srtPath } });
    assert.equal(srtBlocked.isError, true);
    assert.equal(srtBlocked.structuredContent?.disabledCategoryId, 'subtitle');

    const toggleRes = await client.callTool({
      name: 'app_set_category',
      arguments: { categoryId: 'subtitle', enabled: true },
    });
    assert.equal(toggleRes.isError, undefined);

    const srtOk = await client.callTool({
      name: 'app_load_file',
      arguments: { path: srtPath, sortCol: 0, sortDir: 'desc' },
    });
    assert.equal(srtOk.isError, undefined);
    assert.equal(srtOk.structuredContent?.payload?.kind, 'spreadsheet');
    assert.equal(srtOk.structuredContent?.payload?.totalRows, 2);
    assert.equal(srtOk.structuredContent?.payload?.rows?.[0]?.[0]?.v, '2');

    // 9. 验证 multipart/base64 EML 邮件解析
    const emlPath = path.join(samplesDir, 'demo.eml');
    const emlRes = await client.callTool({ name: 'app_load_file', arguments: { path: emlPath } });
    assert.equal(emlRes.isError, undefined);
    assert.ok(String(emlRes.structuredContent?.payload?.html).includes('Base64 编码的 HTML 邮件正文'));

    // 10. 验证 SQLite 只读查表（Node 22.5+）
    const dbPath = path.join(samplesDir, 'demo.sqlite');
    const hasDb = await fs.access(dbPath).then(() => true).catch(() => false);
    if (hasDb) {
      const dbRes = await client.callTool({ name: 'app_load_file', arguments: { path: dbPath } });
      assert.equal(dbRes.isError, undefined);
      assert.equal(dbRes.structuredContent?.payload?.kind, 'spreadsheet');
      assert.equal(dbRes.structuredContent?.payload?.activeSheet, 'items');
      assert.equal(dbRes.structuredContent?.payload?.totalRows, 2);
    }

    // 11. 验证安全拦截（禁止读取 .env 及 Windows NTFS ADS）
    const envRes = await client.callTool({
      name: 'app_load_file',
      arguments: { path: path.join(samplesDir, '.env') },
    });
    assert.equal(envRes.isError, true, '.env must be blocked by security policy');

    if (process.platform === 'win32') {
      const adsRes = await client.callTool({
        name: 'app_load_file',
        arguments: { path: `${path.join(samplesDir, '.env')}::$DATA` },
      });
      assert.equal(adsRes.isError, true, 'Windows ADS path must be blocked');
    }

    // 12. 验证开发目录写盘更新保护（禁止在源码工作区执行 app_apply_update）
    const devUpdRes = await client.callTool({ name: 'app_apply_update', arguments: {} });
    assert.equal(devUpdRes.isError, true, 'app_apply_update must refuse dev repo directory');
    assert.ok(String(devUpdRes.structuredContent?.error).includes('开发源码目录'));

    // 12.5 验证「打开方式」应用发现与安全护栏
    const openAppsRes = await client.callTool({
      name: 'app_list_open_apps',
      arguments: { path: htmlPath },
    });
    assert.equal(openAppsRes.isError, undefined, 'app_list_open_apps should succeed for demo-page.html');
    assert.equal(openAppsRes.structuredContent?.fileName, 'demo-page.html');
    assert.ok(Array.isArray(openAppsRes.structuredContent?.apps));
    if (process.platform === 'win32') {
      assert.equal(openAppsRes.structuredContent?.supportsPicker, true);
      assert.ok(
        openAppsRes.structuredContent.apps.length >= 1,
        'Windows should discover at least 1 app for .html',
      );
      const exeNames = openAppsRes.structuredContent.apps.map((a) => a.exeName.toLowerCase());
      assert.equal(
        new Set(exeNames).size,
        exeNames.length,
        'Discovered app list must not contain duplicate executables',
      );
      assert.ok(
        openAppsRes.structuredContent.apps.some(
          (a) => typeof a.iconDataUri === 'string' && a.iconDataUri.startsWith('data:image/png;base64,'),
        ),
        'Windows should extract real PNG app icons for discovered executables',
      );
    }

    const openEnvRes = await client.callTool({
      name: 'app_list_open_apps',
      arguments: { path: path.join(samplesDir, '.env') },
    });
    assert.equal(openEnvRes.isError, true, 'app_list_open_apps must block .env');

    const forgedAppRes = await client.callTool({
      name: 'app_open_with',
      arguments: { path: htmlPath, mode: 'app', appId: 'app_forged_deadbeef' },
    });
    assert.equal(forgedAppRes.isError, true, 'app_open_with must reject unknown appId');

    const tmpBatPath = path.join(rootDir, '.tmp-test-data', 'probe.bat');
    await fs.mkdir(path.dirname(tmpBatPath), { recursive: true });
    await fs.writeFile(tmpBatPath, '@echo off\r\n', 'utf-8');
    const batListRes = await client.callTool({
      name: 'app_list_open_apps',
      arguments: { path: tmpBatPath },
    });
    assert.equal(batListRes.isError, undefined);
    assert.ok(
      typeof batListRes.structuredContent?.defaultBlockedReason === 'string' &&
        batListRes.structuredContent.defaultBlockedReason.length > 0,
      'Executable extension must report defaultBlockedReason',
    );
    const batDefaultRes = await client.callTool({
      name: 'app_open_with',
      arguments: { path: tmpBatPath, mode: 'default' },
    });
    assert.equal(batDefaultRes.isError, true, 'app_open_with default mode must block .bat execution');

    // 13. Windows 回归门禁：Office/WPS COM 预热后宿主机强退，必须零孤儿进程残留
    if (process.platform === 'win32') {
      await verifyWindowsOfficeComZeroLeak();
    }

    console.log('ALL E2E CHECKS PASSED!');
  } finally {
    await client.close();
    await fs.rm(path.join(rootDir, '.tmp-test-data'), { recursive: true, force: true });
  }
}

async function listWindowsOfficeComPids() {
  const ps =
    "Get-CimInstance Win32_Process -Filter \"Name='wps.exe' OR Name='wpp.exe' OR Name='winword.exe' OR Name='powerpnt.exe'\" " +
    "| Where-Object { $_.CommandLine -match 'Embedding|Automation' } " +
    '| Select-Object -ExpandProperty ProcessId';
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', ps],
    { timeout: 10_000, windowsHide: true },
  );
  return stdout
    .split(/\r?\n/)
    .map((line) => Number.parseInt(line.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

async function verifyWindowsOfficeComZeroLeak() {
  const before = new Set(await listWindowsOfficeComPids());
  const entry = path.join(rootDir, 'src', 'server', 'parsers', 'office-pdf.ts');
  const script = `
    const esbuild = require('esbuild');
    const out = esbuild.buildSync({
      entryPoints: [${JSON.stringify(entry)}],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
    });
    const mod = { exports: {} };
    new Function('exports', 'require', 'module', '__filename', '__dirname', out.outputFiles[0].text)(
      mod.exports,
      require,
      mod,
      __filename,
      __dirname,
    );
    mod.exports.warmupOfficeWorker('word');
    setTimeout(() => process.exit(0), 3500);
  `;

  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script], {
      cwd: rootDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.once('error', reject);
    child.once('exit', () => resolve());
  });

  await new Promise((r) => setTimeout(r, 1500));
  const after = await listWindowsOfficeComPids();
  const leaked = after.filter((pid) => !before.has(pid));
  assert.deepEqual(
    leaked,
    [],
    `Windows Office/WPS COM processes leaked after abrupt Node exit: ${leaked.join(', ')}`,
  );
}

runTests().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
