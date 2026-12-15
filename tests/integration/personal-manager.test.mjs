import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdtemp, mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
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
import { catalog, ledgerPath, readLedger } from '../../packages/collector/dist/personal-catalog.js';
import { binding, local, sync, git, writeJson } from '../../packages/core/dist/index.js';
import {
  collectorService,
  exampleExperience,
  extraction,
  rollout,
  message,
} from './fixtures/collector-service.mjs';

const exec = promisify(execFile);
test('工作区按来源增量整理、分批分享，撤回时保留另一个来源', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-manager-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  await exec('git', ['init', '-q'], { cwd: project });
  const state = path.join(project, '.superwiki'),
    inbox = path.join(state, 'projects/example/wiki/storefront/member-drafts', 'anna'),
    other = path.join(state, 'projects/example/wiki/storefront/member-drafts', 'bob');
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
  m.responses.push(extraction({ ...exampleExperience, summary: '# 两个环境\nB 在项目环境验证成功。' }));
  m.managerResponses.push((input) => ({
    files: {
      [input.documents.find((d) => d.name.startsWith('experience-a--')).name]:
        '# 两个来源\nA 观察和 B 独立观察。',
    },
    reason: '合入已有主题',
  }));
  const touch = await collectSession(b);
  assert.equal(touch.changeSets[0].id, first.changeSets[0].id);
  m.managerResponses.push((input) => {
    assert.match(input.diff, /撤回 a/);
    assert.deepEqual(
      input.sources.map((s) => s.name),
      ['b--verify-checkpoint.md'],
    );
    return { files: { 'experience-a--verify-checkpoint.md': '# 仍有依据\nB 独立观察。' } };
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
  const { sessions: batch } = await collectRecentSessions(project, '1970-01-01');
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
  const inbox = path.join(state, 'projects/example/wiki/storefront/member-drafts/anna');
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
  assert.match(second.draftPath, /backoffice[\\/]member-drafts[\\/]anna/);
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
  service.responses.push(extraction());
  assert.equal((await collectSession(file)).status, 'empty');
  assert.equal(service.managerRequests.length, 1);
  await add('新证据表明此处只覆盖了环境 A');
  service.responses.push(extraction({ ...exampleExperience, summary: '# 验证边界\n本次只覆盖 A。' }));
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

  const retry = await rollout(path.join(path.dirname(file), 'rollout-pending.jsonl'), project, 'pending');
  service.managerResponses.push(503);
  await assert.rejects(collectSession(retry), /503/);
  await appendFile(retry, JSON.stringify(message('user', '没有其他补充')) + '\n');
  service.responses.push(extraction());
  const { sessions: batch } = await collectRecentSessions(project, '1970-01-01');
  const saved = batch.find((item) => item.threadId === 'pending');
  assert.equal(saved.status, 'created');
  assert.deepEqual(
    saved.experiences.map((item) => item.slug),
    [exampleExperience.slug],
  );
  assert.deepEqual(saved.changeSets[0].files, [path.basename(saved.draftPath)]);
  assert.match(await readFile(saved.draftPath, 'utf8'), /恢复前先核对检查点/);
  assert.equal(batch.find((item) => item.threadId === 'retry-thread').status, 'unchanged');
  assert.equal((await collectSession(retry)).status, 'unchanged');
  assert.equal(service.managerRequests.length, reviews + 2);
});

test('整合失败的旧来源在会话离开扫描窗口后仍可补跑，限制工作区留存', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-backlog-'));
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
    path.join(env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions', 'old.jsonl'),
    project,
    'old',
  );
  service.managerResponses.push(503, 503, 503);
  await assert.rejects(collectSession(file), /503/);
  await rm(file);
  const retry = () => collectRecentSessions(project, new Date().toISOString());
  for (let n = 0; n < 2; n++) {
    const { failures, canShare, sessions } = await retry();
    assert.match(failures[0], /503/);
    assert.equal(canShare, false);
    assert.deepEqual(sessions, []);
  }
  const {
    sessions: [saved],
  } = await retry();
  assert.equal(saved.threadId, 'old');
  assert.equal(saved.status, 'created');
  assert.equal(service.requests.length, 1);
  assert.deepEqual((await retry()).sessions, []);
  assert.equal(service.managerRequests.length, 4);
  assert.equal(
    (await readdir(path.join(path.dirname(saved.experiences[0].sourcePath), '../runs'))).length,
    3,
  );
});

test('原稿保留在本地，连续归档后从正式正文续写，手改和未确认的原稿仍可见', async (t) => {
  const project = await mkdtemp(path.join(tmpdir(), 'personal-original-'));
  t.after(() => rm(project, { recursive: true, force: true, maxRetries: 5 }));
  await exec('git', ['init', '-q'], { cwd: project });
  const config = { projectId: 'storefront', repo: 'example/wiki', memberLogin: 'anna' };
  await writeJson(path.join(project, '.superwiki/config.json'), config);
  const p = await binding(project);
  const ledgerFile = await ledgerPath(p);
  const original = '# 原稿\n保留原始记录。\n';
  const raw = [await local(p, 'drafts', 'one.md'), await local(p, 'member-drafts', 'anna', 'two.md')];
  for (const file of raw) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, original);
  }
  const model = await collectorService(t);
  const previous = Object.fromEntries(Object.keys(model.env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, model.env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  async function append(id) {
    model.managerResponses.push(({ documents }) => ({
      files: Object.fromEntries(documents.map((d) => [d.name, d.text + id + '\n'])),
    }));
    return collectSession(await rollout(path.join(project, id + '.jsonl'), project, id));
  }
  async function archive(result, number) {
    const ledger = await readLedger(ledgerFile);
    const group = ledger.groups[result.changeSets[0].id];
    const commit = String(number).repeat(40);
    const folder = await local(p, 'cache', commit, 'storefront/members/anna');
    await mkdir(folder, { recursive: true });
    for (const change of group.changes) await writeFile(path.join(folder, change.name), change.after);
    await writeJson(await local(p, 'state/current.json'), { ...config, commit });
    const receipt = { id: group.id, repo: p.repo, login: p.memberLogin, number };
    group.published = receipt;
    // Sync can happen before the next poll records the merged state.
    const synced = await catalog(p, ledger);
    for (const change of group.changes) assert.equal(synced.pages.get(change.name).body, change.after);
    group.closed = true;
    group.rejected = false;
    await writeJson(ledgerFile, ledger);
    return { ledger, group };
  }
  const first = await archive(await append('first'), 1);
  const second = await archive(await append('second'), 2);
  const archived = original + 'first\nsecond\n';
  assert.equal(second.group.changes.length, 2);
  for (const change of second.group.changes) {
    assert.equal(change.before, original + 'first\n');
    assert.equal(change.after, archived);
  }
  for (const file of raw) assert.equal(await readFile(file, 'utf8'), original);
  const edited = original + '成员手改\n';
  await writeFile(raw[1], edited);
  const pages = async () => (await catalog(p, second.ledger)).pages;
  assert.equal((await pages()).get('two.md').body, edited);
  const published = second.group.changes.find((c) => c.name === 'one.md');
  published.after = '# 与归档不一致的投稿\n';
  assert.equal((await pages()).get('one.md').body, original);
  published.after = archived;
  const owner = second.ledger.groups[first.group.id];
  owner.rejected = true;
  assert.equal((await pages()).get('one.md').body, original);
  owner.rejected = false;
  delete owner.published;
  assert.equal((await pages()).get('one.md').body, original);
  const next = await append('third');
  const ledger = await readLedger(ledgerFile);
  const changes = ledger.groups[next.changeSets[0].id].changes;
  assert.equal(changes.find((c) => c.name === 'one.md').after, archived + 'third\n');
  const manual = changes.find((c) => c.name === 'two.md');
  assert.equal(manual.before, archived);
  assert.equal(manual.localBefore, edited);
  assert.match(manual.after, /成员手改\nthird/);
  assert.equal(await readFile(raw[1], 'utf8'), edited);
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
});
test('成员目录按完整差异合入，互不相干的并发编辑可以合并', async (t) => {
  const { memberChanges } = await import('../../packages/curator/dist/repository.js');
  const { commitGitTree, writeGitTree } = await import('../../packages/core/dist/index.js');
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
  async function submission(changes, group = id, parent = base) {
    const tree = await writeGitTree(dir, parent, changes);
    const sha = await commitGitTree(dir, { tree, parent, title: 'submit', login: 'anna' });
    return { head: { sha, ref: 'submissions/anna/storefront/' + group + '-' + tree.slice(0, 12) } };
  }
  const inspect = (pr, ref) => memberChanges(dir, { ...pr, user: { login: 'anna' } }, ref, 'storefront');
  const normal = await submission([edit(own + 'first.md', '# First'), edit(own + 'second.md', '# Second')]);
  assert.equal((await inspect(normal, base)).entry, own + 'first.md');
  const seeded = normal.head.sha;
  const renamed = await submission(
    [{ path: own + 'first.md', remove: true }, edit(own + 'nested/renamed.md', '# First')],
    id,
    seeded,
  );
  assert.equal((await inspect(renamed, seeded)).entry, own + 'nested/renamed.md');
  const deletion = await submission([{ path: own + 'first.md', remove: true }], id, seeded);
  assert.deepEqual(await inspect(deletion, seeded), { entry: undefined });
  const movedOutside = await submission(
    [{ path: own + 'first.md', remove: true }, edit('storefront/shared.md', '# First')],
    id,
    seeded,
  );
  assert.equal(await inspect(movedOutside, seeded), undefined);
  const movedInside = await submission(
    [{ path: 'storefront/shared.md', remove: true }, edit(own + 'again.md', '# First')],
    id,
    movedOutside.head.sha,
  );
  assert.equal(await inspect(movedInside, movedOutside.head.sha), undefined);
  const revision = await submission([edit(own + 'first.md', '# Revised')], id, seeded);
  assert.equal(await inspect(revision, movedOutside.head.sha), undefined);
  const otherProject = await submission([edit('other/members/anna/note.md', '# Other project')]);
  assert.equal(await inspect(otherProject, base), undefined);
  const intruder = await submission([
    edit(own + 'first.md', '# First'),
    edit('storefront/members/bob/note.md', '# Other'),
  ]);
  assert.equal(await inspect(intruder, base), undefined);
  const other = (await submission([edit(own + 'elsewhere.md', '# First')])).head.sha;
  assert.ok(await inspect(normal, other));
  const caseId = 'pc-' + '2'.repeat(24),
    route = 'storefront/curator/conflicts/anna/' + caseId + '.json';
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
  assert.equal(await inspect(await submission([edit(route, body)], caseId), base), undefined);
  assert.equal(
    await inspect(await submission([edit(route, body), edit(own + 'first.md', '# Mixed')], caseId), base),
    undefined,
  );
});
