# File Preview 侧边栏优先路由规则

当用户要求打开、查看或预览本地非纯代码文件——尤其是 Antigravity 原生不支持预览的格式（`.xlsx`、`.xls`、`.xlsm`、`.ods`、`.csv`、`.tsv`、`.doc`、`.docx`、`.rtf`、`.wps`、`.ppt`、`.pptx`、`.dps`、`.pdf`、`.html`、`.htm`、`.ipynb`、`.jsonl` 等）——优先调用 `file-preview_preview` 服务器的 `preview_file` 工具，直接在侧边栏 **File Preview** 面板中渲染，而不是仅输出一个普通 `file://` 链接。
