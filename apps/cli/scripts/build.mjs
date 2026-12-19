import { createHash } from 'node:crypto';
import { chmod, cp, mkdir, copyFile, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const cli = fileURLToPath(new URL('../', import.meta.url));
const root = path.resolve(cli, '../..');
const target = process.argv[2] ? path.resolve(process.argv[2]) : cli;
const out = path.join(target, 'dist');
await mkdir(out, { recursive: true });
// Detached workers outlive a desktop rebuild. Keep their prompts paired with
// the running parser even if the distribution directory is replaced.
const prompts = {};
for (const name of ['stage_one_system_v2.md', 'stage_one_input_v2.md', 'personal-experience-manager.md'])
  prompts[name] = await readFile(path.join(root, 'assets/collector', name), 'utf8');
await build({
  absWorkingDir: cli,
  entryPoints: { cli: './src/cli.ts', curator: '@superwiki/curator/worker' },
  conditions: ['superwiki-source', 'module'],
  outdir: out,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  define: { SUPERWIKI_COLLECTOR_PROMPTS: JSON.stringify(prompts) },
  banner: { js: '#!/usr/bin/env node' },
});
await rm(path.join(out, 'assets'), { recursive: true, force: true });
for (const name of [
  'collector',
  'curator',
  'skills/superwiki',
  'wiki-template',
  'project-template',
  'review-skill',
]) {
  await cp(path.join(root, 'assets', name), path.join(out, 'assets', name), { recursive: true });
}
const engine = path.join(out, 'assets/review-skill');
const digest = createHash('sha256');
for (const file of (await readdir(engine, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(engine, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort()) {
  digest
    .update(file + '\0')
    .update(await readFile(path.join(engine, file)))
    .update('\0');
}
await writeFile(path.join(engine, 'version.txt'), digest.digest('hex'));
await chmod(path.join(out, 'cli.js'), 0o755);
// Both the npm package and the desktop CLI ship dist/ alongside their README.
const images = path.join(out, 'assets/readme');
await mkdir(images, { recursive: true });
for (const name of await readdir(path.join(root, 'docs/img'))) {
  if (name.endsWith('.png')) await copyFile(path.join(root, 'docs/img', name), path.join(images, name));
}
const icon = 'apps/desktop/src/main/superwiki-dock.png';
await copyFile(path.join(root, icon), path.join(images, path.basename(icon)));
const readme = await readFile(path.join(root, 'README.md'), 'utf8');
await writeFile(
  path.join(target, 'README.md'),
  readme
    .replaceAll('docs/img/', 'dist/assets/readme/')
    .replaceAll(icon, 'dist/assets/readme/superwiki-dock.png'),
);
if (target !== cli) await copyFile(path.join(cli, 'package.json'), path.join(target, 'package.json'));
