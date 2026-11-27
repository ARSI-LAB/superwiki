import { build } from 'esbuild';
import { mkdir, cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(app, '../..');
const dist = path.join(app, 'dist');
const common = { bundle: true, logLevel: 'warning', legalComments: 'none', target: 'es2022' };
const aliases = {
  '@superwiki/core': path.join(root, 'packages/core/src/index.ts'),
  '@superwiki/curator': path.join(root, 'packages/curator/src/index.ts')
};
await mkdir(path.join(dist, 'renderer'), { recursive: true });
await Promise.all([
  build({
    ...common,
    entryPoints: [path.join(app, 'src/main/index.ts')],
    platform: 'node',
    external: ['electron'],
    alias: aliases,
    format: 'esm',
    outfile: path.join(dist, 'main.mjs')
  }),
  build({
    ...common,
    entryPoints: [path.join(root, 'packages/curator/src/run.ts')],
    platform: 'node',
    alias: aliases,
    format: 'esm',
    outfile: path.join(dist, 'curator.mjs')
  }),
  build({
    ...common,
    entryPoints: [path.join(app, 'src/preload/index.ts')],
    platform: 'node',
    external: ['electron'],
    format: 'cjs',
    outfile: path.join(dist, 'preload.cjs')
  }),
  build({
    ...common,
    entryPoints: [path.join(app, 'src/renderer/index.ts')],
    platform: 'browser',
    format: 'iife',
    outfile: path.join(dist, 'renderer/renderer.js')
  }),
  ...['index.html', 'workbench.css'].map((f) =>
    cp(path.join(app, 'src/renderer', f), path.join(dist, 'renderer', f))
  ),
  ...['wiki-template', 'skills/superwiki', 'curator'].map((f) =>
    cp(path.join(root, 'assets', f), path.join(dist, 'assets', f), { recursive: true })
  )
]);
