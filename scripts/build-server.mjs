import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

await Promise.all([
  build({
    entryPoints: [path.join(rootDir, 'src', 'server', 'index.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile: path.join(rootDir, 'dist', 'server.cjs'),
    sourcemap: false,
    minify: false,
    logLevel: 'info',
  }),
  build({
    entryPoints: [path.join(rootDir, 'src', 'server', 'sidecar-entry.ts')],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    outfile: path.join(rootDir, 'dist', 'sidecar.mjs'),
    external: ['sidecar_sdk'],
    banner: {
      js: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);`,
    },
    sourcemap: false,
    minify: false,
    logLevel: 'info',
  }),
]);
