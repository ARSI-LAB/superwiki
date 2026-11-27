import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const cli=fileURLToPath(new URL('../../apps/cli/dist/cli.js',import.meta.url))
test('未安装全局 CLI 也可显示使用说明和稳定的 JSON 错误',()=>{
  const help=spawnSync(process.execPath,[cli,'--help'],{encoding:'utf8'})
  assert.equal(help.status,0,help.stderr)
  assert.match(help.stdout,/superwiki curator run/)
  for(const cmd of [['publish'],['nonesuch'],['sync','unexpected'],['curator','status','--once']]){
    const error=spawnSync(process.execPath,[cli,...cmd,'--json'],{encoding:'utf8'})
    assert.equal(error.status,1)
    assert.ok(JSON.parse(error.stderr).error)
    assert.equal(error.stdout,'')
  }
})
