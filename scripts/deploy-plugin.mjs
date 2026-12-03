import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'file-preview');

const PLUGIN_ITEMS = [
  'plugin.json',
  'mcp_config.json',
  'README.md',
  'LICENSE',
  'assets',
  'skills',
  'rules',
  'sidecars',
  path.join('dist', 'server.cjs'),
  path.join('dist', 'sidecar.mjs'),
  path.join('dist', 'app.html'),
];

async function copyRecursive(src, dest) {
  const stat = await fs.stat(src);
  if (stat.isDirectory()) {
    await fs.mkdir(dest, { recursive: true });
    const entries = await fs.readdir(src);
    for (const entry of entries) {
      await copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest);
  }
}

await fs.mkdir(targetDir, { recursive: true });
for (const item of PLUGIN_ITEMS) {
  await copyRecursive(path.join(rootDir, item), path.join(targetDir, item));
}

console.log(`Deployed file-preview plugin to: ${targetDir}`);
