# Antigravity File Preview Plugin

> 为 Google Antigravity 侧边栏（`aux_pane`）与全屏视图（`global`）提供开箱即用的多格式本地文件预览插件（基于 MCP Apps / SEP-1865）。

## 核心特性

- **零外部运行时依赖**：前后端已打包并压缩为自包含产物（`dist/server.cjs` + `dist/sidecar.mjs` + `dist/app.html`），仅需 Node.js ≥ 20（SQLite 预览需 Node.js ≥ 22.5）即可直接运行，无需用户手动 `npm install`。
- **10 大格式分类开关 + 按需加载**：右上角点击 **`⚙ 格式`** 可按需启用/禁用任意格式分类，关闭分类时不会加载对应解析器也不启动后台预热，兼顾全格式覆盖与轻量资源占用。
- **侧边栏完整体验**：
  - 支持 **对话内一键直达胶囊**（`[文件名](sidecar://file-preview/viewer/?file=<URL编码绝对路径>)`，点击文件名即可直接在侧边栏渲染）
  - 支持 **多文件标签页（Tabs）**（持久化标签栏、轻量缓存秒切）
  - 支持 **可自由拖拽调宽的文件浏览栏**（自动记住宽度与折叠状态，双击分隔线重置）
  - 支持 **快捷键**（`Esc` 关弹窗、`Ctrl+B` 切换目录栏、`←/→` PDF 翻页、`+/-` PDF 缩放）与一键复制路径
  - 支持 **Windows 多盘符一键切换** 与 **快捷目录收藏夹**
  - 支持 **一键附加当前表格/文档片段到对话上下文**（`updateModelContext`）
  - 自动跟随 Antigravity 亮/暗主题与纤细暗色滚动条
- **高保真 Office 原版排版渲染**：
  - Windows 上自动复用本机 **WPS Office / Microsoft Office** 后台常驻热 COM 引擎（空闲 5 分钟自动退出释放）静默转 PDF 并本地缓存，实现 `.doc` / `.docx` / `.rtf` / `.wps` / `.ppt` / `.pptx` / `.dps` 的原版排版渲染。
  - macOS / Linux 上自动尝试 **LibreOffice (`soffice --headless`)**；若未安装任何办公套件，自动优雅降级为纯 JS 内置解析器。

## 支持格式

| 分类 | 扩展名 | 预览能力 |
| :--- | :--- | :--- |
| **电子表格** | `.xlsx` `.xls` `.xlsm` `.xlsb` `.ods` `.csv` `.tsv` | 多 Sheet 切换、冻结表头与行号、搜索筛选、列排序、合并单元格、公式检查栏、大表分页 |
| **办公文档** | `.doc` `.docx` `.rtf` `.wps` `.ppt` `.pptx` `.dps` | 优先本机 WPS/Office/LibreOffice 高保真 PDF 渲染（带缓存），自动降级纯 JS 解析 |
| **PDF** | `.pdf` | 内置主线程 `pdfjs-dist` Canvas 高清渲染（兼容严格 CSP），支持单页/连续滚动与自适应缩放 |
| **网页与文档** | `.html` `.htm` `.md` `.markdown` `.mdx` | 渲染预览 / 源码一键切换；HTML 自动安全内联同目录相对 CSS/图片并在 Shadow DOM 中隔离 |
| **结构化数据** | `.json` `.jsonl` `.ndjson` `.ipynb` | JSON 折叠树、JSONL 分页表格、Jupyter Notebook 代码/Markdown/图表输出 |
| **图片与媒体** | `.png` `.jpg` `.jpeg` `.webp` `.gif` `.svg` `.mp3` `.wav` `.mp4` `.webm` | 透明棋盘底缩放查看、SVG 渲染/源码切换、原生音视频播放 |
| **压缩包归档** | `.zip` `.jar` `.apk` `.whl` `.vsix` `.tar` `.tar.gz` `.tgz` `.gz` `.7z` `.rar` `.xz` `.bz2` `.zst` | 包内文件清单搜索、一键只读解压在线预览包内任意文件（防 Zip Slip / Zip Bomb） |
| **SQLite 数据库** | `.sqlite` `.sqlite3` `.db` | 基于 Node.js 原生 `node:sqlite` 只读切表、分页、筛选与排序（需 Node ≥ 22.5） |
| **电子书与邮件** | `.epub` `.eml` | EPUB 章节排版阅读；EML 邮件头、multipart/base64/quoted-printable 正文与附件清单 |
| **字幕时间轴** | `.srt` `.vtt` | 时间轴可搜索表格（默认关闭，可在「⚙ 格式」一键开启） |
| **通用兜底** | 任意纯文本 / 代码 / 二进制 | 带行号、自动换行切换；未知二进制文件展示十六进制头（Hex Dump） |

## 安装方式

### 方式 1：Antigravity CLI 一键安装（推荐）

```bash
agy plugin install https://github.com/s3qazx/antigravity-file-preview
```

### 方式 2：手动克隆 / 下载即用

将本仓库（或 Release 压缩包）放到 Antigravity 全局插件目录即可自动热发现，无需重启：

- **Windows**: `%USERPROFILE%\.gemini\config\plugins\file-preview\`
- **macOS / Linux**: `~/.gemini/config/plugins/file-preview/`

```bash
git clone https://github.com/s3qazx/antigravity-file-preview.git ~/.gemini/config/plugins/file-preview
```

安装完成后，点击 Antigravity 右侧边栏的 **`+`** → **File Preview** 即可打开，或在对话中直接让 Agent 预览本地文件。

## 安全设计

- **只读文件访问**：不提供任何文件写入、删除或任意命令执行接口；Office COM 转换强制设置 `AutomationSecurity = 3` 禁用宏。
- **敏感凭据与绕过拦截**：默认拦截 `.env`、`.env.*`、`.pem`、`.key`、`.p12`、`id_rsa`、`.ssh`/`.aws`/`.gnupg` 等敏感文件，并校验 `fs.realpath` 符号链接真实目标与 Windows NTFS ADS（`::$DATA`）。
- **压缩包安全护栏**：拦截 Zip Slip 路径穿越、`-`/`@`/通配符参数注入、畸形 TAR 越界/负长度，流式限制单条目解压 ≤ 20 MB 防 Zip Bomb。
- **严格沙箱与 XSS 防护**：Sidecar 下发严格 `Content-Security-Policy` 响应头，前端运行在隔离沙箱中，HTML / Markdown / DOCX / JSON 键名均经严格转义或 `DOMPurify` 清洗并使用 Shadow DOM 隔离样式。

## 本地开发与扩展新格式

```bash
npm install
npm run build        # 构建 dist/app.html 与 dist/server.cjs
node scripts/test-e2e.mjs
npm run deploy       # 部署到本机 ~/.gemini/config/plugins/file-preview
```

新增文件格式只需两步：
1. 在 `src/server/parsers/` 新增解析函数，并在 `src/server/parsers/registry.ts` 注册扩展名；
2. 在 `src/ui/renderers/` 新增渲染组件并在 `src/ui/main.ts` 挂载，重新执行 `npm run build`。

## License

[MIT](./LICENSE)
