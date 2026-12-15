import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { binding, git, sync, writeJson } from '../../packages/core/dist/index.js';
import {
  collectRecentSessions,
  collectSession,
  consolidateProject,
  draftListing,
  listDrafts,
  localDraftPreview,
  previewForPublish,
  publish,
  readDraft,
  trashDraft,
} from '../../packages/collector/dist/index.js';
import { ledgerPath, readLedger } from '../../packages/collector/dist/personal-catalog.js';
import { saveMaterials } from '../../packages/collector/dist/personal-store.js';
import { memberDefaults, memberPaths } from '../../packages/curator/dist/member-state.js';
import { sharePending } from '../../packages/curator/dist/member-tasks.js';
import { collectorService, jsonl, message, rollout } from './fixtures/collector-service.mjs';
import { installGh } from './fixtures/install-gh.mjs';

const member = 'storefront/members/anna/';
const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
async function draftCommand(project, command, file) {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, 'draft', command, file, '--json'], {
    cwd: project,
  });
  return JSON.parse(stdout);
}
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'superwiki-personal-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const project = join(root, 'client'),
    bare = join(root, 'wiki.git'),
    wiki = join(root, 'seed'),
    bin = join(root, 'bin');
  const repo = 'example/storefront';
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/member-gh.mjs', import.meta.url));
  const model = await collectorService(t);
  const env = {
    ...model.env,
    SUPERWIKI_TEST_REPO: repo,
    SUPERWIKI_PROJECTS_HOME: join(root, 'registry'),
    SUPERWIKI_MEMBER_HOME: join(root, 'assistants'),
    SUPERWIKI_CODEX_TRACE_HOME: join(root, 'trace'),
    GH_STATE: join(root, 'gh.json'),
    GH_BARE: bare,
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_ALLOW_PROTOCOL: 'file',
    PATH: bin + delimiter + process.env.PATH,
  };
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const state = async () => JSON.parse(await readFile(env.GH_STATE, 'utf8'));
  const update = async (patch) => writeJson(env.GH_STATE, { ...(await state()), ...patch });
  await writeJson(env.GH_STATE, { login: 'anna', pulls: {}, labels: ['project:storefront'] });
  await git(root, ['init', '-q', project]);
  await writeJson(join(project, '.superwiki/config.json'), {
    repo,
    memberLogin: 'anna',
    projectId: 'storefront',
  });
  await git(root, ['init', '-q', '--bare', '-b', 'main', bare]);
  await git(root, [
    'config',
    '--file',
    env.GIT_CONFIG_GLOBAL,
    'url.' + bare + '.insteadOf',
    'https://github.com/' + repo + '.git',
  ]);
  await git(root, ['init', '-q', '-b', 'main', wiki]);
  await mkdir(join(wiki, 'storefront'));
  await writeFile(join(wiki, 'format.md'), '# 测试');
  await writeFile(join(wiki, 'storefront/PROJECT.md'), '# 项目');
  await git(wiki, ['add', '.']);
  await git(wiki, [
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.org',
    'commit',
    '-qm',
    'init',
  ]);
  await git(wiki, ['push', '-q', bare, 'main']);
  await sync(project);
  const sessions = join(env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions');
  const session = (thread) => rollout(join(sessions, thread + '.jsonl'), project, thread);
  async function propose(thread, files) {
    model.managerResponses.push({ files });
    return collectSession(await session(thread));
  }
  const submit = async (file) => publish(await previewForPublish(project, file));
  const ledger = async () => readLedger(await ledgerPath(await binding(project)));
  return { project, session, propose, submit, model, bare, state, update, ledger, sessions };
}

test('仓库名大小写变化不会改变同一份成员经验的预览版本', async (t) => {
  const { project, propose } = await setup(t);
  const draft = await propose('origin', { 'lesson.md': '# 经验记录\n来源：Codex 会话 `origin`。' });
  const preview = await previewForPublish(project, draft.draftPath);
  const file = join(project, '.superwiki/config.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  await writeJson(file, { ...config, repo: config.repo.toUpperCase() });
  assert.equal((await localDraftPreview(project, draft.draftPath)).hash, preview.hash);
});

test('撤回立即作废预览，整合失败、空改动或新短名均不能恢复分享，显式恢复后才能重新采集', async (t) => {
  const { project, propose, model, session, state, ledger } = await setup(t);
  const draft = await propose('private', { 'lesson.md': '# 第一版\n来源：Codex 会话 `private`。' });
  const preview = await previewForPublish(project, draft.draftPath);
  model.managerResponses.push(503);
  await assert.rejects(consolidateProject(project, 'private', true), /503/);
  await assert.rejects(publish(preview), /撤回/);
  const source = Object.values((await ledger()).runs)[0].candidate;
  // Simulate an extraction that started before the withdrawal acquired the ledger lock.
  assert.equal(await saveMaterials(await binding(project), [{ ...source, slug: 'late-result' }]), null);
  assert.equal(Object.keys((await ledger()).runs).length, 1);
  assert.deepEqual(await listDrafts(project), []);
  model.managerResponses.push({ files: {} });
  await consolidateProject(project, 'private', true);
  await assert.rejects(previewForPublish(project, draft.draftPath), /撤回/);
  const file = await session('private');
  await appendFile(file, jsonl([message('user', '另一条新经验')]));
  assert.equal((await collectSession(file)).status, 'skipped');
  assert.equal(model.requests.length, 1);
  await assert.rejects(propose('public', { 'another.md': '# 引用\n来源：Codex 会话 `private`。' }), /撤回/);
  assert.deepEqual((await state()).pulls, {});
  model.managerResponses.push({ files: {} });
  await consolidateProject(project, 'private', false);
  await collectSession(file);
  assert.equal(model.requests.length, 3);
});

test('单个坏线程只拦截关联稿件，其他项目的异常历史不影响本项目', async (t) => {
  const { project, propose, model, session, sessions } = await setup(t);
  const old = await propose('bad', { 'stale.md': '# 待核对\nbad' });
  await appendFile(join(sessions, 'bad.jsonl'), '{broken-jsonl\n');
  await session('ok');
  await writeFile(
    join(sessions, 'foreign.jsonl'),
    jsonl([
      {
        type: 'session_meta',
        payload: { id: 'foreign', cwd: join(sessions, 'gone'), history_base: {} },
      },
    ]),
  );
  const run = () => collectRecentSessions(project, '1970-01-01');
  const batch = await run();
  assert.equal(batch.failures.length, 1);
  assert.match(batch.failures[0], /JSONL/);
  assert.equal(batch.canShare, true);
  assert.deepEqual([...batch.blocked], [old.changeSets[0].id]);
  assert.deepEqual(
    batch.sessions.map((s) => s.threadId),
    ['ok'],
  );
  assert.equal(model.requests.length, 2);
  await session('bad');
  assert.deepEqual((await run()).failures, []);
  assert.equal(model.requests.length, 2);
});

test('无 origin 时根据本项目的明确会话来源撤回和恢复，多仓同线程拒绝猜测', async (t) => {
  const { project, model, sessions, state, ledger, bare } = await setup(t);
  const url = (name) => 'https://github.com/example/' + name + '.git';
  for (const name of ['personal', 'upstream']) await git(project, ['remote', 'add', name, url(name)]);
  const collect = async (id, name) => {
    const file = join(sessions, id + '.jsonl');
    await mkdir(sessions, { recursive: true });
    await writeFile(
      file,
      jsonl([
        { type: 'session_meta', payload: { id, cwd: project, git: { repository_url: url(name) } } },
        message('user', '测试记录'),
      ]),
    );
    model.managerResponses.push({ files: { [id + '-' + name + '.md']: '# 来源\n' + id } });
    return collectSession(file);
  };
  const first = await collect('one', 'personal');
  const second = await collect('two', 'upstream');
  model.managerResponses.push({ files: { 'one-personal.md': null } });
  await consolidateProject(project, 'one', true);
  assert.deepEqual(
    (await listDrafts(project)).map((d) => d.id),
    [second.changeSets[0].id],
  );
  const p = await memberPaths(project);
  await writeJson(p.config, {
    ...memberDefaults,
    login: 'anna',
    enabled: true,
    autoShare: true,
    sensitiveCheck: false,
  });
  assert.equal((await sharePending(p, new AbortController().signal, async () => {})).shared.PR, 1);
  const branches = Object.keys((await state()).pulls);
  assert.equal(branches.length, 1);
  assert.equal(await git(bare, ['diff', '--name-only', 'main', branches[0]]), member + 'two-upstream.md');
  model.managerResponses.push({ files: { 'one-personal.md': '# 来源\none' } });
  await consolidateProject(project, 'one', false);
  assert.equal((await listDrafts(project))[0].file, first.draftPath);
  await collect('both', 'personal');
  await collect('both', 'upstream');
  const original = await ledger();
  await assert.rejects(consolidateProject(project, 'both', true), /多个代码项目/);
  assert.deepEqual(await ledger(), original);
  await git(project, ['remote', 'remove', 'personal']);
  await assert.rejects(consolidateProject(project, 'one', true), /没有该会话来源/);
  assert.deepEqual(await ledger(), original);
});

test('开放投稿提前合并或关闭，本地新稿与旧回执分离，已拒绝的改稿须成员先复核', async (t) => {
  const { project, propose, submit, state, update, bare, ledger } = await setup(t);
  for (const status of ['MERGED', 'CLOSED']) {
    const file = status.toLowerCase() + '.md';
    const initial = await propose(status, { [file]: '# 原始\n' + status });
    const first = await submit(initial.draftPath);
    const edit = await propose(status + '2', { [file]: '# 修订\n' + status + '2' });
    const { pulls } = await state();
    const row = pulls[first.branch];
    row.state = status;
    row.headRefOid = await git(bare, ['rev-parse', first.branch]);
    if (status === 'MERGED') await git(bare, ['update-ref', 'refs/heads/main', row.headRefOid]);
    await update({ pulls });
    const requested = status === 'MERGED' ? edit.draftPath : edit.changeSets[0].id;
    const next = await draftCommand(project, 'preview', requested);
    assert.notEqual(next.id, first.id);
    assert.equal(next.changes[0].before, status === 'MERGED' ? '# 原始\n' + status : null);
    assert.equal((await listDrafts(project))[0].id, next.id);
    assert.equal((await ledger()).groups[first.id].published.number, first.number);
    if (status === 'CLOSED') assert.equal(next.memberEdit, true);
    const receipt = await draftCommand(project, 'publish', requested);
    assert.equal(receipt.id, next.id);
    assert.equal((await draftCommand(project, 'publish', requested)).number, receipt.number);
    assert.equal((await draftCommand(project, 'publish', initial.draftPath)).number, first.number);
    assert.notEqual(receipt.branch, first.branch);
    assert.equal(await git(bare, ['show', receipt.branch + ':' + member + file]), '# 修订\n' + status + '2');
  }
});

test('PR 已创建但回执查询中断，核对成员、分支和真实提交后才能续改已合入版本', async (t) => {
  const { project, propose, submit, state, update, bare, ledger } = await setup(t);
  const first = await propose('before', { 'note.md': '# 初稿\nbefore' });
  await update({ failPrView: true });
  await assert.rejects(submit(first.draftPath), /无法获取 PR 详情/);
  const { pulls } = await state(),
    [branch] = Object.keys(pulls);
  const row = pulls[branch];
  row.state = 'MERGED';
  row.headRefOid = await git(bare, ['rev-parse', branch]);
  await git(bare, ['update-ref', 'refs/heads/main', row.headRefOid]);
  await git(bare, ['update-ref', '-d', 'refs/heads/' + branch]);
  await sync(project);
  const revise = () => propose('after', { 'note.md': '# 续改\nafter' });
  row.author.login = 'other';
  await update({ failPrView: false, pulls });
  await assert.rejects(revise(), /无法确认中断投稿/);
  row.author.login = 'anna';
  row.headRefOid = await git(bare, ['rev-parse', 'main^']);
  await update({ pulls });
  await assert.rejects(revise(), /文件差异与预览不一致/);
  assert.ok((await ledger()).groups[first.changeSets[0].id].intent);
  row.headRefOid = await git(bare, ['rev-parse', 'main']);
  await update({ pulls });
  const next = await revise();
  const receipt = await submit(next.draftPath);
  assert.equal(receipt.number, 2);
  assert.equal((await submit(next.draftPath)).number, receipt.number);
  assert.equal(await git(bare, ['show', 'main:' + member + 'note.md']), '# 初稿\nbefore');
  assert.equal(await git(bare, ['show', receipt.branch + ':' + member + 'note.md']), '# 续改\nafter');
  assert.equal((await ledger()).groups[first.changeSets[0].id].published.number, 1);
  assert.deepEqual(await listDrafts(project), []);
});

test('个人投稿改投其他目标或来源变化后，不更新其分支或另开 PR', async (t) => {
  const { project, propose, submit, state, update, bare } = await setup(t);
  const first = await propose('one', { 'note.md': '# 初稿\none' });
  const receipt = await submit(first.draftPath);
  const branch = receipt.branch;
  const head = () => git(bare, ['rev-parse', branch]);
  const original = await head();
  const before = await state();
  const changed = (fields) => ({ ...before, pulls: { [branch]: { ...before.pulls[branch], ...fields } } });
  const amend = () => propose('two', { 'note.md': '# 第二版\ntwo' });
  await git(bare, ['update-ref', 'refs/heads/release', 'main']);
  await update(changed({ baseRefName: 'release' }));
  await assert.rejects(amend(), /无法核对/);
  await update(before);
  const edit = await amend();
  const preview = await previewForPublish(project, edit.draftPath);
  for (const fields of [
    { baseRefName: 'release' },
    { headRepositoryOwner: { login: 'other' } },
    { isCrossRepository: true },
    { author: { login: 'other' } },
  ]) {
    // Simulate a change after the collector's last read, before core pushes.
    await update(before);
    await assert.rejects(
      publish(preview, undefined, () => writeFileSync(process.env.GH_STATE, JSON.stringify(changed(fields)))),
      /无法核对/,
    );
    assert.equal(await head(), original);
    assert.equal(Object.keys((await state()).pulls).length, 1);
  }
  await update(before);
  assert.equal((await publish(preview)).number, receipt.number);
  assert.notEqual(await head(), original);
  assert.equal(await git(bare, ['show', branch + ':' + member + 'note.md']), '# 第二版\ntwo');
});

test('建 PR 中断后续改，再次中断仍可重试同一分支，不覆盖第三方的提交', async (t) => {
  const { propose, submit, state, update, bare, ledger } = await setup(t);
  const first = await propose('initial', { 'topic.md': '# 第一版\ninitial' });
  await update({ failNextCreate: true });
  await assert.rejects(submit(first.draftPath), /无法创建/);
  const branch = (await git(bare, ['branch', '--format=%(refname:short)', '--list', 'submissions/*'])).trim();
  const expected = await git(bare, ['rev-parse', branch]);
  const oldIntent = (await ledger()).groups[first.changeSets[0].id].intent;
  await git(bare, ['update-ref', 'refs/heads/' + branch, 'main']);
  const revise = () => propose('new', { 'topic.md': '# 第二版\nnew' });
  await assert.rejects(revise(), /中断投稿的分支/);
  assert.equal(await git(bare, ['rev-parse', branch]), await git(bare, ['rev-parse', 'main']));
  assert.deepEqual((await ledger()).groups[first.changeSets[0].id].intent, oldIntent);
  await git(bare, ['update-ref', 'refs/heads/' + branch, expected]);
  const next = await revise();
  await update({ failNextCreate: true });
  await assert.rejects(submit(next.draftPath), /无法创建/);
  const posted = await submit(next.draftPath);
  assert.equal(posted.branch, branch);
  assert.equal((await submit(next.draftPath)).number, posted.number);
  assert.deepEqual(Object.keys((await state()).pulls), [branch]);
  assert.equal(await git(bare, ['show', branch + ':' + member + 'topic.md']), '# 第二版\nnew');
});

test('同时续改两条开放投稿时，分别沿用各自回执和文件范围', async (t) => {
  const { propose, submit, state, bare, project } = await setup(t);
  const expected = new Map();
  for (const id of ['first', 'second']) {
    const draft = await propose(id, { [id + '.md']: '# 原始\n' + id });
    expected.set(id + '.md', await submit(draft.draftPath));
  }
  const { changeSets } = await propose('revision', {
    'first.md': '# 第一条\nrevision',
    'second.md': '# 第二条\nrevision',
  });
  assert.equal(changeSets.length, 2);
  for (const { id, files } of changeSets) {
    assert.equal(files.length, 1);
    const receipt = await submit(id);
    assert.equal(receipt.number, expected.get(files[0]).number);
    assert.equal(await git(bare, ['diff', '--name-only', 'main', receipt.branch]), member + files[0]);
    assert.match(await git(bare, ['show', receipt.branch + ':' + member + files[0]]), /revision/);
  }
  assert.equal(Object.keys((await state()).pulls).length, 2);
  assert.deepEqual(await listDrafts(project), []);
});

test('受管中文稿可安全移除，删除后同名重建的普通草稿可以再次读取', async (t) => {
  const { project, propose } = await setup(t);
  const previous = await propose('old', { 'draft.md': '# 旧版\nold' });
  const revised = await propose('new', { 'draft.md': '# 新版\nnew' });
  assert.notEqual(previous.draftPath, revised.draftPath);
  await trashDraft(project, revised.draftPath, '# 新版\nnew', rm);
  assert.deepEqual(await listDrafts(project), []);
  assert.equal(await readFile(previous.draftPath, 'utf8'), '# 旧版\nold');
  for (const name of ['使用经验.md', 'check.md']) {
    const draft = await propose(name === 'check.md' ? 'check' : 'unicode', {
      [name]: '# 第一版\ncheck unicode',
    });
    const file = draft.draftPath;
    assert.deepEqual((await draftListing(project)).warnings, []);
    const { body } = await readDraft(project, file);
    await assert.rejects(trashDraft(project, file, '其他内容', rm), /已变化/);
    await trashDraft(project, file, body, rm);
    assert.deepEqual(await listDrafts(project), []);
    if (name === 'check.md') {
      await writeFile(file, '# 才写的新稿');
      assert.equal((await readDraft(project, file)).body, '# 才写的新稿');
      assert.equal((await listDrafts(project))[0].title, '才写的新稿');
    }
  }
});
