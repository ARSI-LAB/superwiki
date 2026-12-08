import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  collectSession,
  listDrafts,
  readDraft,
  trashDraft,
  consolidateProject,
  collectRecentSessions,
  previewForPublish,
  publish,
} from '../../packages/collector/dist/index.js';
import { sync, git } from '../../packages/core/dist/index.js';
import { collectorService, rollout, message } from './fixtures/collector-service.mjs';

const exec = promisify(execFile);
test('工作区按来源增量整理、分批分享，撤回时保留另一个来源', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-manager-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await exec('git', ['init', '-q'], { cwd: project });
  const state = path.join(project, '.superwiki'),
    inbox = path.join(state, 'projects/example/wiki/storefront/members', 'anna', 'inbox'),
    other = path.join(state, 'projects/example/wiki/storefront/members', 'bob', 'inbox');
  await mkdir(inbox, { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(
    path.join(state, 'config.json'),
    JSON.stringify({ projectId: 'storefront', repo: 'example/wiki', memberLogin: 'anna' }),
  );
  await writeFile(path.join(other, 'hidden.md'), 'other-member-private');
  const m = await collectorService(t);
  Object.assign(process.env, m.env);
  const a = await rollout(path.join(project, 'a.jsonl'), project, 'a'),
    b = await rollout(path.join(project, 'b.jsonl'), project, 'b');
  const first = await collectSession(a),
    second = await collectSession(b);
  assert.notEqual(first.changeSets[0].id, second.changeSets[0].id);
  assert.equal((await listDrafts(project)).length, 2);
  assert.ok(!JSON.stringify(m.managerRequests).includes('other-member-private'));
  await appendFile(b, JSON.stringify(message('user', '继续验证')) + '\n');
  const before = m.managerRequests.length;
  await collectSession(b);
  assert.equal(m.managerRequests.length, before);
  await appendFile(b, JSON.stringify(message('user', '追加独立条件')) + '\n');
  m.responses.push({ rollout_slug: 'second', rollout_summary: '# 两个环境\nB 在项目环境验证成功。' });
  m.managerResponses.push((input) => ({
    files: {
      [input.documents.find((d) => d.name.includes('-a.')).name]: '# 两个来源\nA 观察和 B 独立观察。',
    },
    reason: '合入已有主题',
  }));
  const touch = await collectSession(b);
  assert.equal(touch.changeSets[0].id, first.changeSets[0].id);
  m.managerResponses.push((input) => {
    assert.match(input.diff, /撤回 a/);
    assert.deepEqual(
      input.sources.map((s) => s.name),
      ['b.md'],
    );
    return { files: { 'experience-a.md': '# 仍有依据\nB 独立观察。' } };
  });
  await consolidateProject(project, 'a', true);
  assert.equal((await listDrafts(project)).length, 2);
  const n = m.requests.length;
  await consolidateProject(project, 'a', false);
  assert.equal(m.requests.length, n);
  const oldTrace = process.env.SUPERWIKI_CODEX_TRACE_HOME;
  process.env.SUPERWIKI_CODEX_TRACE_HOME = path.join(project, 'trace');
  t.after(() => {
    if (oldTrace) process.env.SUPERWIKI_CODEX_TRACE_HOME = oldTrace;
    else delete process.env.SUPERWIKI_CODEX_TRACE_HOME;
  });
  const dir = path.join(process.env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions');
  for (const id of ['batch1', 'batch2'])
    await rollout(path.join(dir, 'rollout-' + id + '.jsonl'), project, id);
  const beforeBatch = m.managerRequests.length;
  const batch = await collectRecentSessions(project, '1970-01-01');
  assert.equal(batch.length, 2);
  assert.equal(m.managerRequests.length, beforeBatch + 1);
  assert.equal(batch[0].changeSets[0].id, batch[1].changeSets[0].id);
  assert.equal(batch[0].changeSets[0].files.length, 2);
});

test('同一 Wiki 切换项目时隔离同一会话的材料和改稿，放弃组合改稿保留成员原件', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-project-scope-'));
  t.after(() => rm(project, { recursive: true, force: true, maxRetries: 5 }));
  await exec('git', ['init', '-q'], { cwd: project });
  const state = path.join(project, '.superwiki');
  await mkdir(state);
  const bind = (projectId) =>
    writeFile(
      path.join(state, 'config.json'),
      JSON.stringify({ projectId, repo: 'example/wiki', memberLogin: 'anna' }),
    );
  const inbox = path.join(state, 'projects/example/wiki/storefront/members/anna/inbox');
  await mkdir(inbox, { recursive: true });
  const originals = { 'install.md': '# 安装\n启动前检查目录。', 'fault.md': '# 排障\n先查权限。' };
  for (const [name, body] of Object.entries(originals)) await writeFile(path.join(inbox, name), body);
  const service = await collectorService(t);
  Object.assign(process.env, service.env);
  const file = await rollout(path.join(project, 'same.jsonl'), project, 'same-thread');
  await bind('storefront');
  service.managerResponses.push((input) => ({
    files: Object.fromEntries(input.documents.map((d) => [d.name, d.text + '\n检查执行用户。'])),
  }));
  const first = (await collectSession(file)).changeSets[0];
  assert.equal(first.files.length, 2);
  const previous = await readDraft(project, first.id);
  assert.match(previous.body, /执行用户/);
  assert.match(previous.body, /storefront\/members\/anna/);
  await bind('backoffice');
  assert.deepEqual(await listDrafts(project), []);
  const second = await collectSession(file);
  assert.equal(service.requests.length, 2);
  assert.deepEqual(service.managerRequests.at(-1).body.documents, []);
  assert.match(second.draftPath, /backoffice[\\/]members[\\/]anna[\\/]inbox/);
  assert.notEqual(second.changeSets[0].id, first.id);
  await bind('storefront');
  assert.deepEqual(
    (await listDrafts(project)).map((d) => d.id),
    [first.id],
  );
  const keepOriginals = () => assert.fail('放弃组合改稿应当保留原件');
  await assert.rejects(trashDraft(project, first.id, '过期正文', keepOriginals), /已变化/);
  await trashDraft(project, first.id, previous.body, keepOriginals);
  assert.ok(!(await listDrafts(project)).some((d) => d.id === first.id));
  for (const [name, body] of Object.entries(originals))
    assert.equal(await readFile(path.join(inbox, name), 'utf8'), body);
  await bind('backoffice');
  assert.deepEqual(
    (await listDrafts(project)).map((d) => d.id),
    [second.changeSets[0].id],
  );
});

test('手动采集与后台共享一次提取，空提取保留旧来源，无差异和无效引用可分别恢复', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-retry-'));
  t.after(() => rm(project, { recursive: true, force: true, maxRetries: 5 }));
  await exec('git', ['init', '-q'], { cwd: project });
  const state = path.join(project, '.superwiki');
  await mkdir(state);
  await writeFile(
    path.join(state, 'config.json'),
    JSON.stringify({ projectId: 'storefront', repo: 'example/wiki', memberLogin: 'anna' }),
  );
  const service = await collectorService(t);
  const env = { ...service.env, SUPERWIKI_CODEX_TRACE_HOME: path.join(project, 'trace') };
  const original = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of Object.entries(original))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  });
  const file = await rollout(
    path.join(env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions', 'rollout-check.jsonl'),
    project,
    'retry-thread',
  );
  await Promise.all([collectSession(file), collectRecentSessions(project, '1970-01-01')]);
  assert.equal(service.requests.length, 1);
  assert.equal(service.managerRequests.length, 1);
  assert.equal((await listDrafts(project)).length, 1);
  const add = (note) => appendFile(file, JSON.stringify(message('user', note)) + '\n');
  await add('这次没有新结论');
  service.responses.push({ rollout_summary: '', rollout_slug: '' });
  assert.equal((await collectSession(file)).status, 'empty');
  assert.equal(service.managerRequests.length, 1);
  await add('新证据表明此处只覆盖了环境 A');
  service.responses.push({ rollout_summary: '# 验证边界\n本次只覆盖 A。', rollout_slug: 'scope-a' });
  service.managerResponses.push({ files: { 'invalid.md': '# 错误来源\nCodex 会话 `another-thread`。' } });
  await assert.rejects(collectSession(file), /不存在的会话/);
  const attempts = service.requests.length;
  service.managerResponses.push((input) => {
    assert.match(input.diff, /恢复前先核对检查点/);
    assert.match(input.diff, /本次只覆盖 A/);
    return { files: {}, reason: '既有文档的使用条件已覆盖这条观察。' };
  });
  assert.equal((await collectSession(file)).status, 'skipped');
  const reviews = service.managerRequests.length;
  await collectSession(file);
  assert.equal(service.requests.length, attempts);
  assert.equal(service.managerRequests.length, reviews);
});

test('另一设备新增不同文件名的同义经验后，旧预览不能投稿；本地手改进入重新调查', async (t) => {
  const tmp = await mkdtemp(path.join(tmpdir(), 'personal-race-'));
  t.after(() => rm(tmp, { recursive: true, force: true, maxRetries: 6 }));
  const project = path.join(tmp, 'client'),
    remote = path.join(tmp, 'remote'),
    login = 'anna',
    repo = 'example/personal-wiki';
  const cmd = (cwd, ...args) => exec('git', args, { cwd });
  await mkdir(project);
  await mkdir(remote);
  await cmd(project, 'init', '-q');
  await cmd(remote, 'init', '-q', '-b', 'main');
  await cmd(remote, 'config', 'user.name', 'Member');
  await cmd(remote, 'config', 'user.email', 'member@example.com');
  await mkdir(path.join(remote, 'storefront/members', login), { recursive: true });
  await writeFile(path.join(remote, 'format.md'), '# 本库格式');
  await writeFile(path.join(remote, 'storefront/PROJECT.md'), '# Wiki\n');
  await cmd(remote, 'add', '.');
  await cmd(remote, 'commit', '-qm', 'init');
  const envfile = path.join(tmp, 'gitconfig');
  await cmd(
    project,
    'config',
    '--file',
    envfile,
    'url.' + remote + '.insteadOf',
    'https://github.com/' + repo + '.git',
  );
  const original = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = envfile;
  t.after(() => {
    if (original === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = original;
  });
  await mkdir(path.join(project, '.superwiki'));
  await writeFile(
    path.join(project, '.superwiki/config.json'),
    JSON.stringify({ projectId: 'storefront', repo, memberLogin: login }),
  );
  await sync(project);
  const m = await collectorService(t);
  Object.assign(process.env, m.env);
  const f = await rollout(path.join(tmp, 'actual.jsonl'), project, 'cross-device');
  const r = await collectSession(f),
    v = await previewForPublish(project, r.draftPath);
  const baseline = await readFile(r.draftPath, 'utf8');
  await writeFile(r.draftPath, baseline + '\n成员附注：此处只在环境 A 实测。\n');
  const archived = 'same-method-under-another-name.md';
  await writeFile(
    path.join(remote, 'storefront/members', login, archived),
    '# 另一台设备的记录\n恢复前核对产物版本。\n',
  );
  await cmd(remote, 'add', '.');
  await cmd(remote, 'commit', '-qm', 'member on second device');
  m.managerResponses.push((input) => {
    assert.ok(input.documents.some((d) => d.name === archived));
    return { files: {}, reason: '另一设备已收录，保留成员附注。' };
  });
  await assert.rejects(publish(v), /跳过|变更/);
  assert.equal(m.requests.length, 1);
  assert.equal(m.managerRequests.length, 2);
  assert.match(await readFile(r.draftPath, 'utf8'), /成员附注/);
  const remaining = await listDrafts(project);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].memberEdit, true);
  assert.equal(await git(remote, ['branch', '--list', 'submissions/*']), '');

  const old = 'storefront/members/inbox/anna/archived.md';
  const profile = 'storefront/members/anna/index.md';
  await mkdir(path.dirname(path.join(remote, old)), { recursive: true });
  await writeFile(path.join(remote, old), '# 旧经验');
  await writeFile(path.join(remote, profile), '# 成员首页');
  await cmd(remote, 'add', '.');
  await cmd(remote, 'commit', '-qm', 'legacy archive and member profile');
  await sync(project);
  m.managerResponses.push((input) => {
    assert.ok(input.documents.some((d) => d.name === 'archived.md' && d.text === '# 旧经验'));
    assert.ok(!input.documents.some((d) => d.name === 'index.md'));
    return {
      files: { 'archived.md': '# 修订后的经验' },
      reason: '修订 `inbox\\archived.md`。历史位置：' + old,
    };
  });
  const followup = await rollout(path.join(tmp, 'followup.jsonl'), project, 'revision');
  const revision = await collectSession(followup);
  const move = await previewForPublish(project, revision.changeSets[0].id);
  assert.ok(move.pr.body.includes('修订 `storefront/members/anna/archived.md`。历史位置：' + old));
  assert.deepEqual(
    move.changes.map(({ path, before, after }) => [path, before, after]),
    [
      [old, '# 旧经验', null],
      ['storefront/members/anna/archived.md', null, '# 修订后的经验'],
    ],
  );
});
test('Curator 只归档分享者本人已核对的 Markdown 变更组，远端出现不同文件名也阻止旧版本自动归档', async (t) => {
  const { archivePath } = await import('../../packages/curator/dist/repository.js');
  const { commitGitTree, writeGitTree, conflictPath } = await import('../../packages/core/dist/index.js');
  const dir = await mkdtemp(path.join(tmpdir(), 'personal-archive-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 6 }));
  await git(dir, ['init', '-q', '-b', 'main']);
  await mkdir(path.join(dir, 'storefront'), { recursive: true });
  await writeFile(path.join(dir, 'format.md'), '# 本库格式');
  await writeFile(path.join(dir, 'storefront/PROJECT.md'), '# Wiki');
  await git(dir, ['add', '.']);
  await git(dir, [
    '-c',
    'user.name=owner',
    '-c',
    'user.email=owner@example.com',
    'commit',
    '-qm',
    'template',
  ]);
  const base = await git(dir, ['rev-parse', 'HEAD']);
  const edit = (path, body) => ({ path, body, mode: '100644' }),
    own = 'storefront/members/anna/',
    id = 'pe-' + '1'.repeat(24);
  async function submission(changes, group = id) {
    const tree = await writeGitTree(dir, base, changes);
    const sha = await commitGitTree(dir, { tree, parent: base, title: 'submit', login: 'anna' });
    return { head: { sha, ref: 'submissions/anna/storefront/' + group + '-' + tree.slice(0, 12) } };
  }
  const normal = await submission([edit(own + 'first.md', '# First'), edit(own + 'second.md', '# Second')]);
  assert.equal(await archivePath(dir, normal, base), own + 'first.md');
  // A rename may sort after the removed name. The receipt must link to the surviving page.
  const amended = async (edits, parent) => {
    const tree = await writeGitTree(dir, parent, edits);
    const sha = await commitGitTree(dir, { tree, parent, title: '修订个人经验', login: 'anna' });
    return { head: { sha, ref: 'submissions/anna/storefront/' + id + '-inbox' } };
  };
  const rename = await amended(
    [{ path: own + 'first.md', remove: true }, edit(own + 'z-renamed.md', '# First')],
    normal.head.sha,
  );
  assert.equal(await archivePath(dir, rename, normal.head.sha), own + 'z-renamed.md');
  const oldPath = 'storefront/members/inbox/anna/legacy.md';
  const oldBase = (await submission([edit(oldPath, '# 旧文')])).head.sha;
  const migrated = await amended(
    [{ path: oldPath, remove: true }, edit(own + 'legacy.md', '# 修订')],
    oldBase,
  );
  assert.equal(await archivePath(dir, migrated, oldBase), own + 'legacy.md');
  assert.equal(
    await archivePath(dir, await submission([edit(own + 'index.md', '# 成员首页')]), base),
    undefined,
  );
  const removal = await amended([{ path: own + 'z-renamed.md', remove: true }], rename.head.sha);
  assert.equal(await archivePath(dir, removal, rename.head.sha), own + 'z-renamed.md');
  assert.match(await git(dir, ['show', rename.head.sha + ':' + own + 'z-renamed.md']), /First/);
  const intruder = await submission([
    edit(own + 'first.md', '# First'),
    edit('storefront/members/bob/note.md', '# Other'),
  ]);
  assert.equal(await archivePath(dir, intruder, base), undefined);
  const otherProject = await amended([edit('backoffice/members/anna/note.md', '# 另一项目')], base);
  assert.equal(await archivePath(dir, otherProject, base), undefined);
  const other = (await submission([edit(own + 'elsewhere.md', '# First')])).head.sha;
  assert.equal(await archivePath(dir, normal, other), undefined);
  const caseId = 'pc-' + '2'.repeat(24),
    route = conflictPath('storefront', 'anna', caseId);
  const body = JSON.stringify({
    id: caseId,
    login: 'anna',
    scope: 'team',
    question: '选哪个方案？',
    observations: ['A 实测', 'B 实测'],
    sources: ['原文 A', '原文 B'],
    options: ['A', 'B'],
    targets: [own + 'first.md'],
  });
  assert.equal(await archivePath(dir, await submission([edit(route, body)], caseId), base), route);
  assert.equal(
    await archivePath(
      dir,
      await submission([edit(route, body), edit(own + 'first.md', '# Mixed')], caseId),
      base,
    ),
    undefined,
  );
});
