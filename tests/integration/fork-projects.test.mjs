import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectRecentSessions, collectSession, listDrafts } from '../../packages/collector/dist/index.js';
import {
  CodeRepositories,
  experienceRemotes,
  gitRemoteId,
  projectRemote,
  repositoryDirectories,
} from '../../packages/core/dist/index.js';
import { rememberProjectLocation } from '../../packages/core/dist/project-locations.js';
import { dream } from '../../packages/curator/dist/dreaming.js';
import { installGh } from './fixtures/install-gh.mjs';
import { collectorService, jsonl, message, rollout } from './fixtures/collector-service.mjs';

const exec = promisify(execFile);
const git = async (dir, ...args) =>
  (
    await exec('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.org', ...args], {
      cwd: dir,
    })
  ).stdout.trim();
const rootRepo = { id: 100, full_name: 'Team/Main' };
const renamed = { id: 201, full_name: 'Dev/Renamed' };
const downstream = { id: 301, full_name: 'Product/Edition' };
const intermediate = { id: 302, full_name: 'Test/Intermediate' };
const leaf = { id: 303, full_name: 'Other/Leaf' };
const sha = 'a'.repeat(40);
const sharedRoot =
  '<!-- superwiki-project: github.com:100 . -->\n<!-- superwiki-project: github.com:301 . -->\n';
test('多个代码仓可共用项目根目录，重复 ID 和非法子目录仍被拒绝', () => {
  assert.deepEqual(
    [...repositoryDirectories(sharedRoot)],
    [
      [100, '.'],
      [301, '.'],
    ],
  );
  for (const suffix of [
    '100 .',
    '301 edition',
    '302 ..',
    '302 ./',
    '302 child.',
    '302 index.md',
    '302 con',
  ]) {
    assert.throws(
      () => repositoryDirectories(sharedRoot + '<!-- superwiki-project: github.com:' + suffix + ' -->'),
      /无效或重复/,
    );
  }
});
async function setup(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-fork-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const bin = path.join(root, 'bin');
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/fork-github.mjs', import.meta.url));
  const state = { login: 'anna', offline: false, repositories: {} };
  for (const [repo, parent] of [
    [rootRepo, null],
    [renamed, rootRepo],
    [downstream, rootRepo],
    [intermediate, downstream],
    [leaf, intermediate],
  ])
    state.repositories[repo.full_name.toLowerCase()] = {
      ...repo,
      fork: !!parent,
      parent,
      source: parent && rootRepo,
    };
  const model = await collectorService(t);
  const vars = {
    ...model.env,
    PATH: bin + path.delimiter + process.env.PATH,
    FORK_GITHUB_STATE: path.join(root, 'github.json'),
    SUPERWIKI_PROJECTS_HOME: path.join(root, 'registry'),
    SUPERWIKI_CODEX_TRACE_HOME: path.join(root, 'codex'),
  };
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  t.after(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const save = () => writeFile(vars.FORK_GITHUB_STATE, JSON.stringify(state));
  await save();
  return { root, model, state, save };
}
async function checkout(root, name, source, member, wiki = 'team/wiki') {
  const dir = path.join(root, name);
  await git(root, 'init', '-q', dir);
  await git(dir, 'remote', 'add', 'origin', 'git@github.com:' + source + '.git');
  if (member) {
    await mkdir(path.join(dir, '.superwiki'));
    await writeFile(
      path.join(dir, '.superwiki/config.json'),
      JSON.stringify({ projectId: 'storefront', repo: wiki, memberLogin: member }),
    );
    await rememberProjectLocation(dir);
  }
  return dir;
}
async function session(dir, cwd, name, source) {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name + '.jsonl');
  await writeFile(
    file,
    jsonl([
      {
        type: 'session_meta',
        payload: { id: name, cwd, git: { repository_url: 'https://github.com/' + source, commit_hash: sha } },
      },
      message('user', '请核对项目交付结果。'),
    ]),
  );
  return file;
}

test('多远端批量采集按代码项目区分同名会话，同项目副本只提取一次', async (t) => {
  const { root, model, state, save } = await setup(t);
  state.repositories['other/project'] = { id: 999, full_name: 'Other/Project', fork: false };
  await save();
  const dir = await checkout(root, 'client', 'Other/Project', 'anna');
  await git(dir, 'remote', 'rename', 'origin', 'second');
  await git(dir, 'remote', 'add', 'primary', 'git@github.com:Team/Main.git');
  const folder = path.join(root, 'codex/sessions');
  await session(folder, dir, 'common', 'Team/Main');
  await session(path.join(folder, 'copy'), dir, 'common', 'Team/Main');
  await session(path.join(folder, 'other'), dir, 'common', 'Other/Project');
  const collect = () => collectRecentSessions(dir, '1970-01-01');
  const { failures, sessions } = await collect();
  assert.deepEqual(failures, []);
  assert.equal(sessions.length, 2);
  const paths = (items) => items.map((item) => item.experiences[0].sourcePath).sort();
  const sources = paths(sessions);
  assert.notEqual(sources[0], sources[1]);
  assert.deepEqual(paths((await collect()).sessions), sources);
  assert.equal(model.requests.length, 2);
  assert.equal(model.managerRequests.length, 2);
});

test('唯一非 origin 远端定位本地草稿，跨项目重名保留原件和引用', async (t) => {
  const { root, model, state, save } = await setup(t);
  state.repositories['other/project'] = { id: 999, full_name: 'Other/Project', fork: false };
  await save();
  const dir = await checkout(root, 'client', 'Other/Project', 'anna');
  const old = await collectSession(await session(root, dir, 'old', 'Other/Project'));
  const previous = await readFile(old.draftPath, 'utf8');
  await git(dir, 'remote', 'add', 'personal', 'git@github.com:Team/Main.git');
  assert.equal(await projectRemote(dir), 'github.com/other/project');
  await git(dir, 'remote', 'rename', 'origin', 'second');
  assert.equal(await projectRemote(dir), null);
  await git(dir, 'remote', 'remove', 'second');
  assert.equal(await projectRemote(dir), 'github.com/team/main');
  const drafts = path.join(dir, '.superwiki/projects/team/wiki/storefront/drafts');
  await mkdir(drafts, { recursive: true });
  await writeFile(path.join(drafts, 'notes.md'), '# 我的原稿\n保留成员编辑');
  const other = path.basename(old.draftPath);
  const links = (name) =>
    [
      '[补充](./' + name + '#section)',
      '[标题](' + name + ' "示例")',
      '[参考][ref]',
      '[ref]: <./' + name + '#topic> "参考"',
      '`[示例](' + other + ')`',
      '~~~md',
      '[示例](' + other + ')',
      '~~~',
    ].join('\n');
  model.managerResponses.push(({ documents, sources }) => {
    assert.deepEqual(
      documents.map((d) => d.name),
      ['notes.md'],
    );
    assert.match(sources[0].text, /Team\/Main/);
    return {
      files: {
        [other]: '# 本项目新增\n来源：Codex 会话 `current`。',
        'notes.md': documents[0].text + '\n' + links(other),
      },
    };
  });
  const result = await collectSession(await rollout(path.join(root, 'new.jsonl'), dir, 'current'));
  const files = result.changeSets[0].files;
  const renamed = files.find((f) => f !== 'notes.md');
  assert.match(renamed, /^experience-old--verify-checkpoint-[a-f0-9]{8}\.md$/);
  assert.equal(await readFile(old.draftPath, 'utf8'), previous);
  assert.equal(await readFile(path.join(drafts, 'notes.md'), 'utf8'), '# 我的原稿\n保留成员编辑');
  model.managerResponses.push({ files: {} });
  await collectSession(await rollout(path.join(root, 'later.jsonl'), dir, 'later'));
  const { documents } = model.managerRequests.at(-1).body;
  assert.equal(
    documents.find((d) => d.name === 'notes.md').text,
    '# 我的原稿\n保留成员编辑\n' + links(renamed),
  );
  assert.ok(!documents.some((d) => d.name === other));
});

test('同仓独立检出需要确认成员，多远端检出拒绝不属于任何候选仓库的历史记录', async (t) => {
  const { root, state, save, model } = await setup(t);
  const main = await checkout(root, 'member', rootRepo.full_name, 'anna');
  const other = await checkout(root, 'other', rootRepo.full_name);
  const folder = path.join(process.env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions');
  const file = await session(folder, other, 'same', rootRepo.full_name);
  state.login = 'bob';
  await save();
  await assert.rejects(collectSession(file), /无法确认当前成员/);
  assert.deepEqual((await collectRecentSessions(main, '1970-01-01')).sessions, []);
  assert.equal(model.requests.length, 0);
  state.login = 'anna';
  state.repositories['foreign/project'] = { id: 999, full_name: 'Foreign/Project', fork: false };
  await save();
  assert.equal((await collectSession(file)).status, 'created');
  await git(main, 'remote', 'rename', 'origin', 'upstream');
  await git(main, 'remote', 'add', 'personal', 'git@github.com:Dev/Renamed.git');
  await assert.rejects(collectSession(await session(folder, main, 'foreign', 'Foreign/Project')), /不匹配/);
  assert.equal(model.requests.length, 1);
  assert.equal(
    (await collectSession(await session(folder, main, 'matches', rootRepo.full_name))).status,
    'created',
  );
});

test('离线来源补齐 GitHub 身份后不重复提取，并找回已离开扫描范围的积压', async (t) => {
  const { root, state, save, model } = await setup(t);
  state.offline = true;
  await save();
  const main = await checkout(root, 'member', rootRepo.full_name, 'anna');
  const folder = path.join(process.env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions');
  const file = await session(folder, main, 'current', rootRepo.full_name);
  const first = await collectSession(file);
  const waiting = await session(folder, main, 'waiting', rootRepo.full_name);
  model.managerResponses.push(503);
  await assert.rejects(collectSession(waiting), /503/);
  await rm(waiting);
  state.offline = false;
  await save();
  const second = await collectSession(file);
  assert.equal(second.status, 'unchanged');
  assert.equal(second.draftPath, first.draftPath);
  assert.match(second.experiences[0].sourcePath, /github-100/);
  await assert.rejects(readFile(first.experiences[0].sourcePath), { code: 'ENOENT' });
  const batch = await collectRecentSessions(main, new Date().toISOString());
  assert.deepEqual(batch.failures, []);
  assert.equal(batch.sessions.find((s) => s.threadId === 'waiting').status, 'created');
  assert.equal((await listDrafts(main)).length, 2);
  assert.equal(model.requests.length, 2);
});

test('成员 fork 无需 upstream；按同一项目匹配，保留来源，隔离成员、Wiki 和独立下游', async (t) => {
  const { root, state, save, model } = await setup(t);
  const main = await checkout(root, 'main', rootRepo.full_name, 'anna');
  const dev = await checkout(root, 'dev', renamed.full_name);
  const reader = await checkout(root, 'reader', rootRepo.full_name);
  await mkdir(path.join(reader, '.superwiki'));
  await writeFile(
    path.join(reader, '.superwiki/config.json'),
    JSON.stringify({ projectId: 'storefront', repo: 'team/wiki' }),
  );
  await rememberProjectLocation(reader);
  const folder = path.join(process.env.SUPERWIKI_CODEX_TRACE_HOME, 'sessions');
  const first = await session(folder, dev, 'first', renamed.full_name);
  const result = await collectSession(first);
  const body = await readFile(result.draftPath, 'utf8');
  assert.equal(
    path.dirname(result.draftPath),
    path.join(main, '.superwiki/projects/team/wiki/storefront/member-drafts/anna'),
  );
  assert.match(body, /Dev\/Renamed|dev\/renamed/);
  assert.ok(body.includes('https://github.com/dev/renamed/commit/' + sha));
  assert.ok(body.includes('[Team/Main](https://github.com/Team/Main)（`github.com:100`）'));
  assert.equal(await git(dev, 'remote'), 'origin');
  state.offline = true;
  await save();
  assert.equal((await collectSession(first)).status, 'unchanged');
  assert.equal(model.requests.length, 1);
  state.offline = false;
  state.login = 'bob';
  await save();
  await assert.rejects(collectSession(first), /无法确认当前成员/);
  assert.deepEqual((await collectRecentSessions(main, '1970-01-01')).sessions, []);
  state.login = 'anna';
  await save();
  const bob = await checkout(root, 'bob', leaf.full_name, 'bob', 'other/wiki');
  const own = await session(folder, bob, 'bob-only', leaf.full_name);
  const bobResult = await collectSession(own);
  assert.equal(
    path.dirname(bobResult.draftPath),
    path.join(bob, '.superwiki/projects/other/wiki/storefront/member-drafts/bob'),
  );
  await assert.rejects(collectSession(first), /多个已接入/);
  assert.deepEqual((await collectRecentSessions(main, '1970-01-01')).sessions, []);
  const unrelated = 'different-project.md';
  await writeFile(
    path.join(path.dirname(result.draftPath), unrelated),
    '# 另一项目\n\n代码仓库：[other](https://github.com/Other/Unrelated)。\n',
  );
  const direct = await session(folder, main, 'anna-only', rootRepo.full_name);
  const { sessions: scanned } = await collectRecentSessions(main, '1970-01-01');
  assert.deepEqual(
    scanned.map((r) => r.threadId),
    ['anna-only'],
  );
  assert.equal((await collectSession(direct)).status, 'unchanged');
  const compared = model.managerRequests.at(-1).body;
  assert.ok(compared.documents.some((row) => row.name === path.basename(result.draftPath)));
  assert.ok(!compared.documents.some((row) => row.name === unrelated));
  const mirror = path.join(bob, '.superwiki/projects/other/wiki/storefront/wiki-git');
  await git(bob, 'init', '-q', mirror);
  await mkdir(path.join(mirror, 'storefront/repos'), { recursive: true });
  await writeFile(path.join(mirror, 'storefront/PROJECT.md'), sharedRoot);
  await git(mirror, 'add', '.');
  await git(mirror, 'commit', '-qm', 'Register independent project');
  await writeFile(
    path.join(bob, '.superwiki/projects/other/wiki/storefront/state/current.json'),
    JSON.stringify({
      repo: 'other/wiki',
      projectId: 'storefront',
      commit: await git(mirror, 'rev-parse', 'HEAD'),
    }),
  );
  const separate = await session(folder, bob, 'edition', leaf.full_name);
  const edition = await collectSession(separate);
  assert.ok(
    (await readFile(edition.draftPath, 'utf8')).includes(
      '[Product/Edition](https://github.com/Product/Edition)（`github.com:301`）',
    ),
  );
  assert.match(model.managerRequests.at(-1).body.diff, /Product\/Edition/);
  // A session from the root cannot be attached to this checkout after the explicit split.
  await assert.rejects(
    collectSession(await session(folder, bob, 'wrong-downstream', rootRepo.full_name)),
    /不匹配/,
  );
  state.offline = true;
  await save();
  const cold = await checkout(root, 'unverified', 'New/Unrelated', 'anna');
  const unknown = await collectSession(await session(folder, cold, 'offline', 'New/Unrelated'));
  assert.match(await readFile(unknown.draftPath, 'utf8'), /所属代码项目待核实/);
  await assert.rejects(
    collectSession(await session(folder, path.join(root, 'gone'), 'unknown', 'Another/Main')),
    /未找到/,
  );
  assert.equal(gitRemoteId('ssh://git@ssh.github.com:443/Dev/Renamed.git'), 'github.com/dev/renamed');
  assert.deepEqual(
    experienceRemotes(
      [
        '~~~md',
        '代码仓库：[example](https://github.com/a/example)。',
        '~~~',
        '代码仓库：[real](https://github.com/Dev/Renamed)。',
      ].join('\n'),
    ),
    ['github.com/dev/renamed'],
  );
});

test('Curator 将不同成员的原件归入一个实际目录，拒绝另开同源目录', async (t) => {
  const { root } = await setup(t);
  const work = path.join(root, 'wiki'),
    bare = path.join(root, 'wiki.git'),
    run = path.join(root, 'curator');
  await git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  await git(root, 'init', '-q', '-b', 'main', work);
  const write = async (rel, text) => {
    const p = path.join(work, rel);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, text);
  };
  await write('format.md', '# 本库格式');
  await write('storefront/PROJECT.md', '# 项目');
  const page = 'storefront/repos/old-name/memory/check.md';
  await write('storefront/PROJECT.md', '# 代码仓库');
  await write(page, '# 已观察的现象');
  const source = (author) => 'storefront/members/' + author + '/test.md';
  const original = (repo) => '# 项目经验\n\n代码仓库：[' + repo + '](https://github.com/' + repo + ')。\n';
  await write(source('anna'), original(renamed.full_name));
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', 'First member');
  await git(work, 'push', bare, 'main');
  const host = {
    meta: async () => ({ default_branch: 'main', clone_url: bare }),
    login: async () => 'anna',
    openConflicts: async () => [],
    teamIssues: async () => [],
    createQuestion: async () => ({ number: 1 }),
  };
  let member = 'anna';
  const decide = (target, registered) => async (dir, ctx) => {
    const s = source(member);
    const ref = ctx.codeRepositories[s][0].project;
    assert.equal(ref.id, 100);
    assert.equal(ref.directory, registered);
    const file = path.join(dir, target);
    await mkdir(path.dirname(file), { recursive: true });
    const body =
      (await readFile(file, 'utf8').catch(() => '# 已观察的现象')) +
      '\n\n[原件](https://github.com/' +
      ctx.repo +
      '/blob/' +
      ctx.base +
      '/' +
      s +
      '#L1)';
    await writeFile(file, body);
    return '收录同一项目的观察';
  };
  const first = await dream('team/wiki', 'storefront', run, host, true, decide(page, undefined));
  assert.match(await git(bare, 'show', first.commit + ':storefront/PROJECT.md'), /github\.com:100 old-name/);
  await git(work, 'pull', '--ff-only', bare, 'main');
  member = 'bob';
  await write(source('bob'), original(leaf.full_name));
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', 'Second member');
  await git(work, 'push', bare, 'main');
  const before = await git(bare, 'rev-parse', 'main');
  await assert.rejects(
    dream(
      'team/wiki',
      'storefront',
      run,
      host,
      true,
      decide('storefront/repos/leaf/memory/check.md', 'old-name'),
    ),
    /与来源的代码项目不符/,
  );
  assert.equal(await git(bare, 'rev-parse', 'main'), before);
  const done = await dream('team/wiki', 'storefront', run, host, true, decide(page, 'old-name'));
  const final = await git(bare, 'show', done.commit + ':' + page);
  assert.ok(final.includes(source('anna')) && final.includes(source('bob')));
  assert.equal(
    await git(bare, 'rev-parse', first.commit + ':' + source('anna')),
    await git(bare, 'rev-parse', done.commit + ':' + source('anna')),
  );
  assert.equal((await new CodeRepositories().lookup('github.com/other/leaf')).source.id, 100);
  // A maintainer's downstream registration reopens waiting evidence without
  // reclassifying either already accepted source or rewriting its old citations.
  await git(work, 'pull', '--ff-only', bare, 'main');
  await write(source('carol'), original(leaf.full_name));
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', 'New observation awaiting project scope');
  await git(work, 'push', bare, 'main');
  await dream('team/wiki', 'storefront', run, host, true, async (_dir, ctx) => {
    assert.equal(ctx.codeRepositories[source('carol')][0].project.id, 100);
    return '待确认项目范围';
  });
  await write(
    'storefront/PROJECT.md',
    (await readFile(path.join(work, 'storefront/PROJECT.md'), 'utf8')) +
      '\n<!-- superwiki-project: github.com:301 . -->\n<!-- superwiki-project: github.com:999 . -->\n',
  );
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', 'Register independent downstream');
  await git(work, 'push', bare, 'main');
  let revisited = false;
  await dream('team/wiki', 'storefront', run, host, false, async (_dir, ctx) => {
    assert.equal(ctx.codeRepositories[source('carol')][0].project.id, 301);
    assert.equal(ctx.codeRepositories[source('carol')][0].project.directory, '.');
    revisited = true;
    return '经确认限于下游';
  });
  assert.equal(revisited, true);
  assert.throws(
    () =>
      repositoryDirectories(
        '<!-- superwiki-project: github.com:100 dir -->\n<!-- superwiki-project: github.com:101 Dir -->',
      ),
    /重复/,
  );
});

test('Dreaming 仅为四类默认目录和自定义目录中仍有效的知识登记来源仓库', async (t) => {
  const { root, state, save } = await setup(t);
  const work = path.join(root, 'wiki'),
    bare = path.join(root, 'wiki.git'),
    run = path.join(root, 'curator');
  await git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  await git(root, 'init', '-q', '-b', 'main', work);
  const put = async (dir, file, body) => {
    await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await writeFile(path.join(dir, file), body);
  };
  const areas = ['rule', 'workflow', 'skill', 'memory', 'custom'];
  const source = (area) => 'storefront/members/anna/' + area + '.md';
  const cite = (base, area) =>
    '# 验证结果\n[原文](https://github.com/team/wiki/blob/' + base + '/' + source(area) + ')';
  const index = 'storefront/PROJECT.md';
  const areaNames = [...areas, 'historical', 'withdrawn', 'unused'];
  for (const [i, area] of areaNames.entries()) {
    const repo = 'demo/' + area;
    state.repositories[repo] = { id: i + 500, full_name: repo, fork: false };
    await put(work, source(area), '# 观察\n\n代码仓库：[' + repo + '](https://github.com/' + repo + ')。\n');
  }
  await save();
  await put(work, 'format.md', '# 格式');
  await put(work, index, '# 项目');
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', '成员经验');
  const initial = await git(work, 'rev-parse', 'HEAD');
  await put(work, 'storefront/rule/history.md', cite(initial, 'historical'));
  await put(work, 'storefront/rule/obsolete.md', cite(initial, 'withdrawn'));
  await rm(path.join(work, source('withdrawn')));
  await git(work, 'add', '.');
  await git(work, 'commit', '-qm', '已有知识与一条被撤回的来源');
  await git(work, 'push', bare, 'main');
  const host = {
    meta: async () => ({ default_branch: 'main', clone_url: bare }),
    login: async () => 'anna',
    openConflicts: async () => [],
    teamIssues: async () => [],
  };
  const result = await dream('team/wiki', 'storefront', run, host, true, async (dir, ctx) => {
    for (const area of areas) await put(dir, 'storefront/' + area + '/test.md', cite(ctx.base, area));
    await put(
      dir,
      index,
      '# 项目\n' + areas.map((area) => '- [' + area + '](' + area + '/test.md)').join('\n'),
    );
    return '收录新结论';
  });
  const body = await git(bare, 'show', result.commit + ':' + index);
  assert.deepEqual(
    repositoryDirectories(body),
    new Map([...areas, 'historical'].map((_, i) => [500 + i, '.'])),
  );
  assert.match(body, /github\.com\/demo\/historical/);
  assert.doesNotMatch(body, /withdrawn|unused/);
});
