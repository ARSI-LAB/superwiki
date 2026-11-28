import { chmod, cp, mkdir, copyFile, rm } from 'node:fs/promises'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
const cli = fileURLToPath(new URL('../', import.meta.url))
const root = path.resolve(cli, '../..')
const out = path.join(cli,'dist')
await mkdir(out,{recursive:true})
await build({
  entryPoints: {cli:path.join(cli,'src/cli.ts'), curator:path.join(root,'packages/curator/dist/run.js')},
  outdir:out, platform:'node', target:'node24', format:'esm', bundle:true,
  banner:{js:'#!/usr/bin/env node'}
})
await rm(path.join(out,'assets'), {recursive:true, force:true})
for (const name of ['curator','skills/superwiki','wiki-template']) {
  await cp(path.join(root,'assets',name), path.join(out,'assets',name), {recursive:true})
}
await chmod(path.join(out,'cli.js'),0o755)
await copyFile(path.join(root,'README.md'),path.join(cli,'README.md'))
