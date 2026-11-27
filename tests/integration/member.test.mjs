import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const root = fileURLToPath(new URL('../../', import.meta.url))
const cli = path.join(root, 'apps/cli/dist/cli.js')
test('CLI 与 core 在独立检出中完成入库、离线读取、确认版本检查和重复发布', async t => {
  const work = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-member-test-')))
  t.after(() => rm(work, {recursive:true,force:true}))
  const bare = path.join(work,'wiki.git')
  const bin = path.join(work,'bin')
  await mkdir(bin)
  await copyFile(path.join(root,'tests/integration/fixtures/member-gh.mjs'), path.join(bin,'gh'))
  await chmod(path.join(bin,'gh'),0o755)
  const a = path.join(work,'A'), b = path.join(work,'B')
  const repo = 'example/team-wiki'
  const env = {...process.env, PATH:bin + path.delimiter + process.env.PATH,
    GIT_CONFIG_GLOBAL:path.join(work,'gitconfig'), GIT_CONFIG_NOSYSTEM:'1',
    GH_STATE:path.join(work,'host.json'), GH_BARE:bare, SUPERWIKI_TEST_REPO:repo,
    SUPERWIKI_INSTALL_URL:'https://github.com/'+repo+'/blob/main/INSTALL.md'}
  const cmd = async (cwd, file, args) => (await run(file,args,{cwd,env})).stdout.trim()
  const git = (cwd,...args) => cmd(cwd,'git',args)
  const call = async (cwd,...args) => JSON.parse(await cmd(cwd,process.execPath,[cli,...args,'--json']))
  await git(work,'init','--quiet','--bare','-b','main',bare)
  await git(work,'config','--file',env.GIT_CONFIG_GLOBAL,'url.'+bare+'.insteadOf','https://github.com/'+repo+'.git')
  await writeFile(env.GH_STATE,JSON.stringify({pulls:{},labels:[]}))
  for (const cwd of [a,b]) { await mkdir(cwd); await git(cwd,'init','-q','-b','main') }
  const initialized = await call(a,'init',repo)
  assert.match(initialized.prompt,/example\/team-wiki/)
  assert.equal(initialized.repo,repo)
  const first = await git(bare,'rev-parse','main')
  await call(a,'init',repo)
  assert.equal(await git(bare,'rev-parse','main'),first)
  const [aJoin,bJoin] = await Promise.all([call(a,'join',repo),call(b,'join',repo)])
  assert.equal(aJoin.snapshot.commit,first)
  assert.equal(bJoin.snapshot.commit,first)
  const {publish,projectPrompt} = await import('../../packages/core/dist/index.js')
  assert.equal(await projectPrompt(b),initialized.prompt)
  assert.match(await readFile(aJoin.skillPath,'utf8'),/superwiki sync/)
  assert.equal(await git(a,'check-ignore','.superwiki/drafts/private.md'),'.superwiki/drafts/private.md')
  assert.equal(await git(a,'ls-files','--','.gitignore'),'')
  assert.equal((await call(a,'join',repo)).snapshot.commit,first)
  await assert.rejects(call(a,'join','other/wiki'), /绑定/)
  await rename(bare,bare+'.offline')
  const stale = await call(b,'sync')
  assert.equal(stale.stale,true)
  assert.equal(stale.commit,first)
  assert.ok(await readFile(path.join(stale.root,'index.md'),'utf8'))
  // A cache from an earlier installation has no extra integrity metadata.
  // Offline recovery must reconstruct the entire pinned tree from local Git objects.
  await rm(path.join(stale.root,'domains/index.md'))
  await writeFile(path.join(stale.root,'index.md'),'# damaged\n')
  await symlink(path.join(work,'host.json'),path.join(stale.root,'untracked.md'))
  const repaired = await call(b,'sync')
  assert.equal(repaired.stale,true)
  assert.equal(repaired.commit,first)
  for (const name of ['index.md','domains/index.md']) {
    assert.equal((await readFile(path.join(repaired.root,name),'utf8')).trim(), await git(bare+'.offline','show',first+':wiki/'+name))
  }
  await assert.rejects(access(path.join(repaired.root,'untracked.md')), {code:'ENOENT'})
  await rename(bare+'.offline',bare)
  const body = '# 重启成员任务\n\n## 适用条件\n标准测试目录。\n\n## 验证依据\n检查点连续。\n'
  const draft = path.join(a,'.superwiki/drafts/test-draft.md')
  await writeFile(draft,body)
  const preview = await call(a,'preview',draft)
  assert.equal(preview.body,body)
  await writeFile(draft,body+'修改后\n')
  await assert.rejects(publish(preview),/预览|变更|变化|修改/)
  await writeFile(draft,body)
  const [published,retry] = await Promise.all([call(a,'publish',draft),call(a,'publish',draft)])
  assert.equal(published.number,retry.number)
  const submitted = await git(bare,'rev-parse',published.branch)
  assert.equal(await git(bare,'diff','--name-only',first,submitted),'submissions/test-draft.md')
  assert.equal((await run('git',['show',submitted+':submissions/test-draft.md'],{cwd:bare,env})).stdout,body)
  assert.equal((await call(b,'sync')).commit,first)
  await writeFile(draft,body+'再次修改\n')
  await assert.rejects(call(a,'publish',draft))
  await assert.rejects(call(a,'preview','../outside.md'))
  const maint = path.join(work,'maintainer')
  await git(work,'clone','-q',bare,maint)
  await writeFile(path.join(maint,'wiki/domains/checkpoint.md'),'# 检查点\n')
  await git(maint,'add','wiki/domains/checkpoint.md')
  await git(maint,'-c','user.name=Editor','-c','user.email=editor@example.invalid','commit','-qm','收录已审核知识')
  await git(maint,'push','-q','origin','main')
  const second = await call(b,'sync')
  assert.notEqual(second.commit,first)
  assert.equal(await readFile(path.join(second.root,'domains/checkpoint.md'),'utf8'),'# 检查点\n')
  assert.ok(await readFile(path.join(stale.root,'index.md'),'utf8'))
  const host = JSON.parse(await readFile(env.GH_STATE,'utf8'))
  host.pulls[published.branch].state = 'CLOSED'
  await writeFile(env.GH_STATE, JSON.stringify(host))
  const closed = await call(a,'activity')
  assert.equal(closed.items[0].state,'closed')
  assert.equal(closed.items[0].entryUrl,undefined)
  host.offline = true
  await writeFile(env.GH_STATE, JSON.stringify(host))
  const offlineActivity = await call(a,'activity')
  assert.equal(offlineActivity.stale,true)
  assert.equal(offlineActivity.refreshedAt,closed.refreshedAt)
  assert.equal(offlineActivity.items[0].state,'closed')
  await writeFile(path.join(maint,'superwiki.json'),JSON.stringify({formatVersion:2}))
  await git(maint,'-c','user.name=Editor','-c','user.email=editor@example.invalid','commit','-qam','测试不兼容版本')
  await git(maint,'push','-q','origin','main')
  await assert.rejects(call(b,'sync'),/formatVersion/)
  assert.equal(JSON.parse(await readFile(path.join(b,'.superwiki/state/current.json'),'utf8')).commit,second.commit)
  await rename(bare,bare+'.offline')
  const fresh = path.join(work,'new-member')
  await git(work,'init','--quiet',fresh)
  await assert.rejects(call(fresh,'join',repo))
  await assert.rejects(readFile(path.join(fresh,'.superwiki/config.json')), {code:'ENOENT'})
})
