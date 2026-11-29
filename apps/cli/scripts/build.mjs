import { chmod, cp, mkdir, copyFile, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const cli = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(cli, '../..');
const target = process.argv[2] ? path.resolve(process.argv[2]) : cli;
const out = path.join(target, 'dist');
await mkdir(out, { recursive: true });
await build({
  entryPoints: { cli: path.join(cli, 'src/cli.ts'), curator: path.join(root, 'packages/curator/src/run.ts') },
  alias: {
    '@superwiki/core': path.join(root, 'packages/core/src/index.ts'),
    '@superwiki/curator': path.join(root, 'packages/curator/src/index.ts'),
  },
  outdir: out,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  banner: { js: '#!/usr/bin/env node' },
});
await rm(path.join(out, 'assets'), { recursive: true, force: true });
for (const name of ['curator', 'skills/superwiki', 'wiki-template']) {
  await cp(path.join(root, 'assets', name), path.join(out, 'assets', name), { recursive: true });
}
await chmod(path.join(out, 'cli.js'), 0o755);
await copyFile(path.join(root, 'README.md'), path.join(target, 'README.md'));
if (target !== cli) await copyFile(path.join(cli, 'package.json'), path.join(target, 'package.json'));
