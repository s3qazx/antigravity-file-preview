---
name: file-preview
description: >-
  Open and preview local files in the Antigravity side pane (xlsx, xls, xlsm,
  ods, csv, tsv, doc, docx, rtf, wps, ppt, pptx, dps, pdf, html, markdown,
  json, jsonl, ipynb, images, audio, video, and text). Use whenever the user
  asks to preview, view, or inspect an Excel spreadsheet, Word document,
  PowerPoint deck, PDF, HTML page, or other file in the side pane.
---

# File Preview

Use the `preview_file` MCP tool from `file-preview_preview` to open files directly in the Antigravity side pane.

## When to use

- User asks to preview or open an `.xlsx`, `.xls`, `.csv`, `.tsv`, `.doc`, `.docx`, `.rtf`, `.wps`, `.ppt`, `.pptx`, `.pdf`, `.html`, `.md`, `.json`, `.jsonl`, `.ipynb`, or media file in the side pane.
- User asks to open the File Preview panel (call `preview_file` with `{}` or `directory`).

## Usage

- Preview a specific file:
  - Call `preview_file` with `path` (absolute path) and optional `sheet` (for spreadsheets).
  - Calling `preview_file` again updates the already-open side pane tab.
- Open the browser panel without a specific file:
  - Call `preview_file` with `{}` or `directory`.
