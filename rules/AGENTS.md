# File Preview 侧边栏优先路由规则

1. **强制以 Sidecar 胶囊替代 `file://` 链接（覆盖默认文件链接规则）**：当你在回复中引用、生成或提到本地非纯代码文件（`.xlsx`、`.xls`、`.xlsm`、`.ods`、`.csv`、`.tsv`、`.doc`、`.docx`、`.rtf`、`.wps`、`.ppt`、`.pptx`、`.dps`、`.pdf`、`.html`、`.htm`、`.ipynb`、`.jsonl`、`.zip`、`.7z`、`.rar`、`.tar`、`.tar.gz`、`.tgz` 等 Antigravity 原生不支持预览的格式）时：
   - **只输出 Sidecar 预览胶囊链接**：`[文件名](sidecar://file-preview/viewer/?file=<URL编码后的绝对路径>)`（电子表格可附加 `&sheet=<URL编码后的工作表名>`）。点击该胶囊会直接在侧边栏 **File Preview** 面板中打开并渲染。
   - **严禁输出 `file://` 链接**：对上述格式文件，整条回复中的**每一处**引用（包括正文、清单、总结）都不得使用 `file://` 链接，更不得对同一文件同时输出 `sidecar://` 与 `file://` 两种链接，避免用户误点同名链接进入自带预览。
   - **展示本地路径用纯文本代码**：如需写明磁盘绝对路径，仅用反引号包裹（如 `` `D:\path\to\file.xlsx` ``），不要套 `file://` 超链接。
   - 纯代码文件与普通源码文本（如 `.ts`、`.py`、`.md`、`.json`）仍按默认 `file://` 规则引用。
2. **主动弹出预览**：当用户明确要求“打开/预览/查看某文件”时，可直接调用 `file-preview_preview` 的 `preview_file` 工具自动在侧边栏渲染，并在回复中仅附上 `sidecar://` 胶囊链接（同样不附带 `file://` 链接）。
