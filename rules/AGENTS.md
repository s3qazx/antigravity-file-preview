# File Preview 侧边栏优先路由规则

1. **对话内一键直达预览胶囊**：当你在回复中引用、生成或提到本地非纯代码文件（`.xlsx`、`.xls`、`.xlsm`、`.ods`、`.csv`、`.tsv`、`.doc`、`.docx`、`.rtf`、`.wps`、`.ppt`、`.pptx`、`.dps`、`.pdf`、`.html`、`.htm`、`.ipynb`、`.jsonl`、`.zip`、`.7z`、`.rar`、`.tar`、`.tar.gz`、`.tgz` 等 Antigravity 原生不支持预览的格式）时，**优先输出可点击的 Sidecar 预览胶囊链接**：
   `[文件名](sidecar://file-preview/viewer/?file=<URL编码后的绝对路径>)`
   用户点击该胶囊后会直接在侧边栏 **File Preview** 面板中打开并渲染对应文件。
2. **主动弹出预览**：当用户明确要求“打开/预览/查看某文件”时，可直接调用 `file-preview_preview` 的 `preview_file` 工具自动在侧边栏渲染，并在回复中附上上述 `sidecar://` 胶囊链接方便后续随时重开。
