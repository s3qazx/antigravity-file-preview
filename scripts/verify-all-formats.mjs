import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';

const execFileAsync = promisify(execFile);
const repoRoot = 'd:\\Antigravity_Project\\Project\\antigravity-plugin';
const tmpRoot = path.join(os.tmpdir(), `fp-matrix-${Date.now()}`);
const dataDir = path.join(tmpRoot, 'plugin-data');
const filesDir = path.join(tmpRoot, 'files');

function buildUstarTar(entries) {
  const blocks = [];
  for (const { name, content } of entries) {
    const data = Buffer.from(content, 'utf-8');
    const header = Buffer.alloc(512, 0);
    header.write(name, 0, Math.min(name.length, 100), 'utf-8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += header[i];
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
    blocks.push(header);
    if (data.length > 0) {
      const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
      data.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

async function createMinimalDocx(outPath) {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello DOCX 中文排版测试</w:t></w:r></w:p></w:body></w:document>`,
  );
  await fs.writeFile(outPath, await zip.generateAsync({ type: 'nodebuffer' }));
}

async function createMinimalPptx(outPath) {
  const zip = new JSZip();
  zip.file(
    'ppt/slides/slide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>季度总结 PPT 标题</a:t></a:r></a:p><a:p><a:r><a:t>核心指标增长 32%</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  );
  zip.file(
    'ppt/notesSlides/notesSlide1.xml',
    `<?xml version="1.0" encoding="UTF-8"?><p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>演讲者备注内容</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>`,
  );
  await fs.writeFile(outPath, await zip.generateAsync({ type: 'nodebuffer' }));
}

async function createMinimalEpub(outPath) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  );
  zip.file(
    'OEBPS/content.opf',
    `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>测试电子书</dc:title></metadata><manifest><item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="ch1"/></spine></package>`,
  );
  zip.file(
    'OEBPS/ch1.xhtml',
    `<html><body><h2>第一章</h2><p>这是 EPUB 电子书正文测试。</p></body></html>`,
  );
  await fs.writeFile(outPath, await zip.generateAsync({ type: 'nodebuffer' }));
}

async function generateAllSamples() {
  await fs.mkdir(filesDir, { recursive: true });

  // 1. Spreadsheets
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['名称', '数量', '单价'],
    ['键盘', 10, 599],
    ['鼠标', 25, 199],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  XLSX.writeFile(wb, path.join(filesDir, 'test.xlsx'));
  XLSX.writeFile(wb, path.join(filesDir, 'test.xls'), { bookType: 'biff8' });
  await fs.writeFile(path.join(filesDir, 'test.csv'), '\uFEFF名称,数值\n苹果,12\n香蕉,30\n', 'utf-8');
  await fs.writeFile(path.join(filesDir, 'test.tsv'), 'Key\tValue\nAlpha\t100\nBeta\t200\n', 'utf-8');

  // 2. Office
  await createMinimalDocx(path.join(filesDir, 'test.docx'));
  await createMinimalPptx(path.join(filesDir, 'test.pptx'));
  await fs.writeFile(
    path.join(filesDir, 'test.rtf'),
    `{\\rtf1\\ansi\\ansicpg936\\deff0{\\fonttbl{\\f0 SimSun;}}\\f0\\fs24 \\'b2\\'e2\\'ca\\'d4RTF\\'ce\\'c4\\'b5\\'b5\\par Hello RTF!}`,
    'latin1',
  );

  // 3. PDF
  const minimalPdf = `%PDF-1.4\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] >>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer<< /Size 4 /Root 1 0 R >>\nstartxref\n184\n%%EOF\n`;
  await fs.writeFile(path.join(filesDir, 'test.pdf'), minimalPdf, 'ascii');

  // 4. Web & Markdown + 1x1 PNG
  const png1x1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  await fs.writeFile(path.join(filesDir, 'pixel.png'), png1x1);
  await fs.writeFile(path.join(filesDir, 'style.css'), 'h1 { color: #0969da; }', 'utf-8');
  await fs.writeFile(
    path.join(filesDir, 'test.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="./style.css"></head><body><h1>HTML OK</h1><img src="./pixel.png"></body></html>',
    'utf-8',
  );
  await fs.writeFile(
    path.join(filesDir, 'test.md'),
    '# Markdown OK\n\n![pixel](./pixel.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n',
    'utf-8',
  );

  // 5. Data
  await fs.writeFile(
    path.join(filesDir, 'test.json'),
    JSON.stringify({ normal: 123, '<img src=x onerror=alert(1)>': 'escaped' }, null, 2),
    'utf-8',
  );
  await fs.writeFile(
    path.join(filesDir, 'test.jsonl'),
    '{"id":1,"name":"A"}\n{"id":2,"name":"B"}\n',
    'utf-8',
  );
  await fs.writeFile(
    path.join(filesDir, 'test.ipynb'),
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: { kernelspec: { display_name: 'Python 3' } },
      cells: [{ cell_type: 'code', execution_count: 1, source: ['print(42)'], outputs: [{ output_type: 'stream', text: ['42\n'] }] }],
    }),
    'utf-8',
  );

  // 6. Media
  await fs.writeFile(
    path.join(filesDir, 'test.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="12" fill="#0969da"/></svg>',
    'utf-8',
  );
  const wavHeader = Buffer.alloc(44, 0);
  wavHeader.write('RIFF', 0);
  wavHeader.writeUInt32LE(36, 4);
  wavHeader.write('WAVEfmt ', 8);
  wavHeader.writeUInt32LE(16, 16);
  wavHeader.writeUInt16LE(1, 20);
  wavHeader.writeUInt16LE(1, 22);
  wavHeader.writeUInt32LE(8000, 24);
  wavHeader.writeUInt32LE(8000, 28);
  wavHeader.writeUInt16LE(1, 32);
  wavHeader.writeUInt16LE(8, 34);
  wavHeader.write('data', 36);
  await fs.writeFile(path.join(filesDir, 'test.wav'), wavHeader);
  await fs.writeFile(path.join(filesDir, 'test.mp4'), Buffer.from('00000018667479706d703432', 'hex'));

  // 7. Archives
  const zip = new JSZip();
  zip.file('inside/hello.txt', 'hello from zip');
  await fs.writeFile(path.join(filesDir, 'test.zip'), await zip.generateAsync({ type: 'nodebuffer' }));
  const tarBuf = buildUstarTar([{ name: 'folder/note.txt', content: 'hello from tar' }]);
  await fs.writeFile(path.join(filesDir, 'test.tar'), tarBuf);
  await fs.writeFile(path.join(filesDir, 'test.tar.gz'), zlib.gzipSync(tarBuf));
  await fs.writeFile(path.join(filesDir, 'single.txt.gz'), zlib.gzipSync(Buffer.from('hello from gz', 'utf-8')));

  const sevenZipExe = 'C:\\Program Files\\7-Zip\\7z.exe';
  const has7z = await fs.access(sevenZipExe).then(() => true).catch(() => false);
  if (has7z) {
    await execFileAsync(sevenZipExe, ['a', path.join(filesDir, 'test.7z'), path.join(filesDir, 'test.csv')], {
      windowsHide: true,
    });
  }

  // 8. SQLite
  const sqlite = await import('node:sqlite');
  const db = new sqlite.DatabaseSync(path.join(filesDir, 'test.sqlite'));
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO users VALUES (1, 'Alice'), (2, 'Bob');");
  db.close();

  // 9. EPUB & EML
  await createMinimalEpub(path.join(filesDir, 'test.epub'));
  const b64Html = Buffer.from('<p>邮件正文测试</p>', 'utf-8').toString('base64');
  await fs.writeFile(
    path.join(filesDir, 'test.eml'),
    `From: a@test.com\r\nTo: b@test.com\r\nSubject: Test EML\r\nContent-Type: multipart/alternative; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64Html}\r\n--b1--\r\n`,
    'utf-8',
  );

  // 10. Subtitles
  await fs.writeFile(path.join(filesDir, 'test.srt'), '1\n00:00:01,000 --> 00:00:03,000\n第一行字幕\n', 'utf-8');
  await fs.writeFile(path.join(filesDir, 'test.vtt'), 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nWebVTT 字幕\n', 'utf-8');

  // 11. Text & Binary fallback
  await fs.writeFile(path.join(filesDir, 'test.yaml'), 'name: file-preview\nversion: 1.2.0\n', 'utf-8');
  await fs.writeFile(path.join(filesDir, 'test.bin'), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01, 0x02, 0x03]));
}

async function run() {
  await generateAllSamples();
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(repoRoot, 'dist', 'server.cjs')],
    env: {
      ...process.env,
      FILE_PREVIEW_DATA_DIR: dataDir,
      FILE_PREVIEW_APP_HTML: path.join(repoRoot, 'dist', 'app.html'),
    },
  });
  const client = new Client({ name: 'format-matrix-tester', version: '1.0.0' });
  await client.connect(transport);

  // 开启 subtitle 分类以便全量测试
  await client.callTool({ name: 'app_set_category', arguments: { categoryId: 'subtitle', enabled: true } });

  const cases = [
    { label: '.xlsx', file: path.join(filesDir, 'test.xlsx'), expectKind: 'spreadsheet' },
    { label: '.xls', file: path.join(filesDir, 'test.xls'), expectKind: 'spreadsheet' },
    { label: '.csv', file: path.join(filesDir, 'test.csv'), expectKind: 'spreadsheet' },
    { label: '.tsv', file: path.join(filesDir, 'test.tsv'), expectKind: 'spreadsheet' },
    { label: '.docx', file: path.join(filesDir, 'test.docx'), expectKind: ['pdf', 'docx'] },
    { label: '.doc (real)', file: 'D:\\Download\\大连理工大学实习教学工作实施细则.doc', expectKind: ['pdf', 'docx'], optional: true },
    { label: '.rtf', file: path.join(filesDir, 'test.rtf'), expectKind: ['pdf', 'docx'] },
    { label: '.pptx', file: path.join(filesDir, 'test.pptx'), expectKind: ['pdf', 'pptx'] },
    { label: '.pdf', file: path.join(filesDir, 'test.pdf'), expectKind: 'pdf' },
    { label: '.html', file: path.join(filesDir, 'test.html'), expectKind: 'html' },
    { label: '.md', file: path.join(filesDir, 'test.md'), expectKind: 'markdown' },
    { label: '.json', file: path.join(filesDir, 'test.json'), expectKind: 'json' },
    { label: '.jsonl', file: path.join(filesDir, 'test.jsonl'), expectKind: 'jsonl' },
    { label: '.ipynb', file: path.join(filesDir, 'test.ipynb'), expectKind: 'ipynb' },
    { label: '.png', file: path.join(filesDir, 'pixel.png'), expectKind: 'image' },
    { label: '.svg', file: path.join(filesDir, 'test.svg'), expectKind: 'svg' },
    { label: '.wav', file: path.join(filesDir, 'test.wav'), expectKind: 'audio' },
    { label: '.mp4', file: path.join(filesDir, 'test.mp4'), expectKind: 'video' },
    { label: '.zip', file: path.join(filesDir, 'test.zip'), expectKind: 'archive', extractEntry: 'inside/hello.txt' },
    { label: '.tar', file: path.join(filesDir, 'test.tar'), expectKind: 'archive', extractEntry: 'folder/note.txt' },
    { label: '.tar.gz', file: path.join(filesDir, 'test.tar.gz'), expectKind: 'archive', extractEntry: 'folder/note.txt' },
    { label: '.gz', file: path.join(filesDir, 'single.txt.gz'), expectKind: 'archive', extractEntry: 'single.txt' },
    { label: '.7z', file: path.join(filesDir, 'test.7z'), expectKind: 'archive', extractEntry: 'test.csv', optional: true },
    { label: '.sqlite', file: path.join(filesDir, 'test.sqlite'), expectKind: 'spreadsheet' },
    { label: '.epub', file: path.join(filesDir, 'test.epub'), expectKind: 'docx' },
    { label: '.eml', file: path.join(filesDir, 'test.eml'), expectKind: 'docx' },
    { label: '.srt', file: path.join(filesDir, 'test.srt'), expectKind: 'spreadsheet' },
    { label: '.vtt', file: path.join(filesDir, 'test.vtt'), expectKind: 'spreadsheet' },
    { label: '.yaml (text)', file: path.join(filesDir, 'test.yaml'), expectKind: 'text' },
    { label: '.bin (hex)', file: path.join(filesDir, 'test.bin'), expectKind: 'binary' },
  ];

  const results = [];
  let failed = 0;

  try {
    for (const c of cases) {
      const exists = await fs.access(c.file).then(() => true).catch(() => false);
      if (!exists) {
        if (c.optional) {
          results.push({ format: c.label, status: 'SKIP', detail: 'sample missing' });
          continue;
        }
      }
      const t0 = Date.now();
      const res = await client.callTool({ name: 'app_load_file', arguments: { path: c.file } });
      const ms = Date.now() - t0;
      const payload = res.structuredContent?.payload;
      const expected = Array.isArray(c.expectKind) ? c.expectKind : [c.expectKind];
      let ok = !res.isError && payload && expected.includes(payload.kind);
      let detail = ok ? `kind=${payload.kind} (${ms}ms)` : `ERR: ${res.structuredContent?.error || 'unexpected kind ' + payload?.kind}`;

      if (ok && c.extractEntry) {
        const inner = await client.callTool({
          name: 'app_load_archive_entry',
          arguments: { archivePath: c.file, entryPath: c.extractEntry },
        });
        if (inner.isError || !inner.structuredContent?.payload) {
          ok = false;
          detail += ` | EXTRACT_ERR: ${inner.structuredContent?.error}`;
        } else {
          detail += ` + entry(${inner.structuredContent.payload.kind}) OK`;
        }
      }

      if (!ok) failed++;
      results.push({ format: c.label, status: ok ? 'PASS' : 'FAIL', detail });
    }
  } finally {
    await client.close();
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }

  for (const r of results) {
    console.log(`${r.status.padEnd(4)} | ${r.format.padEnd(14)} | ${r.detail}`);
  }
  console.log(`\nSUMMARY: ${results.filter((r) => r.status === 'PASS').length}/${results.length} PASSED, ${failed} FAILED`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
