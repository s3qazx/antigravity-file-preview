import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import * as XLSX from 'xlsx';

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

    // 7. 验证安全拦截（禁止读取 .env）
    const envRes = await client.callTool({
      name: 'app_load_file',
      arguments: { path: path.join(samplesDir, '.env') },
    });
    assert.equal(envRes.isError, true, '.env must be blocked by security policy');

    console.log('ALL E2E CHECKS PASSED!');
  } finally {
    await client.close();
    await fs.rm(path.join(rootDir, '.tmp-test-data'), { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('E2E TEST FAILED:', err);
  process.exit(1);
});
