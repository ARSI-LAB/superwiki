import {
  collectorService,
  exampleExperience,
  extraction,
  jsonl,
  message,
} from './fixtures/collector-service.mjs';
import { installGh } from './fixtures/install-gh.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const cli = path.join(root, 'apps/cli/dist/cli.js');
test('CLI 与 core 在独立检出中完成入库、离线读取、确认版本检查和重复发布', async (t) => {
  const work = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-member-test-')));
  t.after(() => rm(work, { recursive: true, force: true }));
  const bare = path.join(work, 'wiki.git');
  const bin = path.join(work, 'bin');
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/member-gh.mjs', import.meta.url));
  const a = path.join(work, 'A'),
    b = path.join(work, 'B');
  const repo = 'example/team-wiki';
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    GIT_CONFIG_GLOBAL: path.join(work, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    SUPERWIKI_PROJECTS_HOME: path.join(work, 'joined-projects'),
    GH_STATE: path.join(work, 'host.json'),
    GH_BARE: bare,
    SUPERWIKI_TEST_REPO: repo,
    SUPERWIKI_INSTALL_URL: 'https://github.com/' + repo + '/blob/main/INSTALL.md',
  };
  const cmd = async (cwd, file, args) => (await run(file, args, { cwd, env })).stdout.trim();
  const git = (cwd, ...args) => cmd(cwd, 'git', args);
  const call = async (cwd, ...args) => JSON.parse(await cmd(cwd, process.execPath, [cli, ...args, '--json']));
  await git(work, 'init', '--quiet', '--bare', '-b', 'main', bare);
  await git(
    work,
    'config',
    '--file',
    env.GIT_CONFIG_GLOBAL,
    'url.' + bare + '.insteadOf',
    'https://github.com/' + repo + '.git',
  );
  await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [] }));
  for (const cwd of [a, b]) {
    await mkdir(cwd);
    await git(cwd, 'init', '-q', '-b', 'main');
  }
  await assert.rejects(call(a, 'project', 'status'), (err) => {
    assert.equal(err.code, 1);
    assert.equal(JSON.parse(err.stderr).code, 'PROJECT_NOT_JOINED');
    return true;
  });
  const initialized = await call(a, 'wiki', 'init', repo);
  assert.match(initialized.prompt, /example\/team-wiki/);
  assert.equal(initialized.repo, repo);
  assert.ok(initialized.desktopPrompt.includes(env.SUPERWIKI_INSTALL_URL));
  assert.ok(!initialized.desktopPrompt.includes('https://github.com/ARSI-LAB/superwiki#安装'));
  assert.deepEqual(await call(a, 'wiki', 'projects', repo), []);
  assert.ok(!('projectId' in initialized));
  assert.equal(await git(bare, 'ls-tree', 'HEAD', '--', '.github/ISSUE_TEMPLATE', 'storefront'), '');
  const initHead = await git(bare, 'rev-parse', 'main');
  await call(a, 'wiki', 'init', repo);
  assert.equal(await git(bare, 'rev-parse', 'main'), initHead);
  await call(a, 'wiki', 'add-project', repo, '--project-id', 'storefront');
  const first = await git(bare, 'rev-parse', 'main');
  assert.ok((await git(bare, 'show', first + ':README.md')).includes(initialized.desktopPrompt));
  assert.deepEqual(await call(a, 'wiki', 'projects', repo), [{ id: 'storefront', title: 'storefront' }]);
  await t.test('采集按会话找到已接入的检出，区分工作树、同源多份绑定与过期位置', async (t) => {
    const model = await collectorService(t);
    const remote = 'https://github.com/example/collector-source.git';
    const checkout = path.join(work, 'source'),
      copy = path.join(work, 'source-copy');
    const worktree = path.join(work, 'linked'),
      moved = path.join(work, 'no-longer-here');
    for (const dir of [checkout, copy]) {
      await git(work, 'init', '-q', dir);
      await git(dir, 'remote', 'add', 'origin', 'git@github.com:example/collector-source.git');
    }
    await call(checkout, 'project', 'join', repo, '--project-id', 'storefront');
    const session = path.join(work, 'routing.jsonl');
    async function collect(cwd, id) {
      await writeFile(
        session,
        jsonl([
          { type: 'session_meta', payload: { id, cwd, git: { repository_url: remote } } },
          message('user', '核对一次项目归属'),
        ]),
      );
      const result = await run(process.execPath, [cli, 'collect', session], {
        cwd: copy,
        env: { ...env, ...model.env },
      });
      assert.equal(result.stderr, '');
      return JSON.parse(result.stdout);
    }
    const memberDrafts = path.join(checkout, '.superwiki/projects', repo, 'storefront/member-drafts', 'demo');
    assert.equal(path.dirname((await collect(moved, 'moved')).draftPath), memberDrafts);
    await call(copy, 'project', 'join', repo, '--project-id', 'storefront');
    await git(
      checkout,
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.org',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    );
    await git(checkout, 'worktree', 'add', '-q', '--detach', worktree);
    for (const [cwd, id] of [
      [worktree, 'linked'],
      [checkout, 'exact'],
    ]) {
      const { draftPath } = await collect(cwd, id);
      assert.equal(path.relative(checkout, draftPath).split(path.sep)[0], '.superwiki');
    }
    const previousHost = await readFile(env.GH_STATE, 'utf8');
    try {
      model.managerResponses.push({
        files: {},
        conflicts: {
          'decision.md':
            '# 标识符保留前导零？\n范围：个人\n## 双方观察\n- 文本保留\n- 数值丢失\n## 依据\n- 记录 A\n- 记录 B\n## 可选方案\n- 文本\n- 数值',
        },
      });
      const {
        conflicts: [dispute],
      } = await collect(checkout, 'conflicting-observations');
      const preview = await call(checkout, 'draft', 'preview', dispute.id);
      assert.equal(preview.pr.kind, 'issue');
      assert.equal(await readFile(env.GH_STATE, 'utf8'), previousHost);
      const shared = await call(checkout, 'draft', 'publish', dispute.id);
      assert.equal(shared.kind, 'issue');
      assert.equal((await call(checkout, 'draft', 'publish', dispute.id)).url, shared.url);
      assert.equal(JSON.parse(await readFile(env.GH_STATE, 'utf8')).issues.length, 1);
      assert.equal(await git(bare, 'rev-parse', 'main'), first);
    } finally {
      await writeFile(env.GH_STATE, previousHost);
    }
    const calls = model.requests.length;
    await assert.rejects(collect(moved, 'moved'), (err) => {
      assert.match(JSON.parse(err.stderr).error, /多个已接入的检出/);
      return true;
    });
    await git(copy, 'remote', 'set-url', 'origin', 'https://github.com/example/different');
    assert.equal((await collect(moved, 'moved')).status, 'unchanged');
    await git(checkout, 'remote', 'remove', 'origin');
    await assert.rejects(collect(moved, 'moved'), (err) => {
      assert.equal(JSON.parse(err.stderr).code, 'PROJECT_NOT_JOINED');
      return true;
    });
    assert.equal(model.requests.length, calls);
  });
  for (const file of [
    'format.md',
    'storefront/PROJECT.md',
    'storefront/rule/index.md',
    'storefront/workflow/index.md',
    'storefront/skill/index.md',
    'storefront/memory/index.md',
    'storefront/members/index.md',
    'templates/member/index.md',
  ])
    await git(bare, 'cat-file', '-e', first + ':' + file);
  await t.test('接入需要成员账号，恢复登录后可从其他仓库指定主仓检索知识', async () => {
    const reader = path.join(work, 'reader');
    await git(work, 'init', '-q', reader);
    const host = await readFile(env.GH_STATE, 'utf8');
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(host), offline: true }));
    try {
      await assert.rejects(call(reader, 'project', 'join', repo, '--project-id', 'storefront'));
      await assert.rejects(
        access(path.join(reader, '.superwiki/projects/example/team-wiki/storefront/wiki-git')),
        { code: 'ENOENT' },
      );
    } finally {
      await writeFile(env.GH_STATE, host);
    }
    const joined = await call(reader, 'project', 'join', repo, '--project-id', 'storefront');
    assert.equal(joined.memberLogin, 'demo');
    assert.equal(joined.snapshot.commit, first);
    await access(joined.skillPath);
    await access(joined.memberDir);
    assert.equal((await call(reader, 'wiki', 'sync')).commit, first);
    const draft = path.join(reader, '.superwiki/projects/example/team-wiki/storefront/drafts/reader-note.md');
    await writeFile(draft, '# 接入时的本地笔记');
    const hits = await call(a, 'wiki', 'search', '# 项目规则', '--project', reader);
    assert.equal(hits.snapshot.commit, first);
    assert.deepEqual(hits.entries, [
      {
        path: 'rule/index.md',
        title: '项目规则',
        url: 'https://github.com/' + repo + '/blob/' + first + '/storefront/rule/index.md',
      },
    ]);
    const text = await cmd(reader, process.execPath, [cli, 'wiki', 'search', '# 项目规则']);
    assert.equal(text, `知识快照 · ${repo} @ ${first}\n项目规则\n  ${hits.entries[0].url}`);
    const all = await call(reader, 'wiki', 'search', '项目');
    const top = await call(reader, 'wiki', 'search', '项目', '--limit', '1');
    assert.ok(all.entries.length > 1);
    assert.equal(top.total, all.entries.length);
    assert.deepEqual(top.entries, all.entries.slice(0, 1));
    assert.match(
      await cmd(reader, process.execPath, [cli, 'wiki', 'search', '项目', '--limit', '1']),
      /显示前 1 条/,
    );
    await assert.rejects(call(reader, 'wiki', 'search', '项目', '--limit', '0'), /正整数/);
    assert.deepEqual((await call(reader, 'wiki', 'search', 'missing-fixture-term')).entries, []);
    assert.deepEqual((await call(reader, 'draft', 'list')).drafts, [
      { id: 'reader-note', title: '接入时的本地笔记', file: draft },
    ]);
  });
  await t.test('接入和改绑需要知识库写权限', async () => {
    const client = path.join(work, 'write-access');
    await git(work, 'init', '-q', client);
    const host = await readFile(env.GH_STATE, 'utf8');
    const setRole = (viewerPermission) =>
      writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(host), viewerPermission }));
    const join = (repo) => call(client, 'project', 'join', repo, '--project-id', 'storefront');
    const config = path.join(client, '.superwiki/config.json');
    try {
      for (const role of ['READ', 'TRIAGE', 'MODERATE']) {
        await setRole(role);
        await assert.rejects(join(repo), /连接知识库需要 GitHub 仓库的 Write 权限/);
        await assert.rejects(access(config), { code: 'ENOENT' });
        assert.equal(await git(client, 'status', '--porcelain'), '');
      }
      await setRole('WRITE');
      assert.equal((await join(repo)).memberLogin, 'demo');
      const before = await readFile(config, 'utf8');
      await setRole('READ');
      await assert.rejects(join('example/other-wiki'), /连接知识库需要 GitHub 仓库的 Write 权限/);
      assert.equal(await readFile(config, 'utf8'), before);
    } finally {
      await writeFile(env.GH_STATE, host);
    }
  });
  await t.test('重试接入可保留独立 Skill，补齐缺少的文件并避免把自定义内容标记成分发版本', async () => {
    const client = path.join(work, 'custom-skill');
    await git(work, 'init', '-q', client);
    const skill = path.join(client, '.agents/skills/superwiki/SKILL.md');
    await mkdir(path.dirname(skill), { recursive: true });
    const custom = '# 本地成员说明\n';
    await writeFile(skill, custom);
    const join = (...extra) => call(client, 'project', 'join', repo, '--project-id', 'storefront', ...extra);
    await assert.rejects(join(), /--keep-local-skill/);
    await assert.rejects(access(path.join(client, '.superwiki/projects')), { code: 'ENOENT' });
    const firstJoin = await join('--keep-local-skill');
    assert.deepEqual(firstJoin.preservedSkillFiles, ['SKILL.md']);
    assert.equal(await readFile(skill, 'utf8'), custom);
    await access(path.join(path.dirname(skill), 'draft-template.md'));
    const manifest = JSON.parse(
      await readFile(path.join(client, '.superwiki/state/skill-files.json'), 'utf8'),
    );
    assert.equal(manifest['SKILL.md'], undefined);
    assert.match(manifest['draft-template.md'], /^[a-f0-9]{64}$/);
    await assert.rejects(join(), /本地成员 Skill 有独立修改/);
    assert.deepEqual((await join('--keep-local-skill')).preservedSkillFiles, ['SKILL.md']);
    assert.equal(await readFile(skill, 'utf8'), custom);
  });
  await t.test('多个 linked worktree 并发接入时保留已有规则，只追加一次忽略规则', async () => {
    const main = path.join(work, 'main-checkout');
    await git(work, 'init', '-q', main);
    await git(
      main,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@localhost',
      'commit',
      '--allow-empty',
      '-qm',
      'fixture',
    );
    const addresses = [
      repo,
      'https://github.com:443/' + repo + '.git',
      'ssh://git@github.com:22/' + repo,
      'ssh://git@ssh.github.com:443/' + repo,
      'git@github.com:' + repo + '.git',
      'ssh://git@github.com/' + repo + '.git',
    ];
    const projects = [main];
    for (let i = 1; i < addresses.length; i++) {
      const checkout = path.join(work, 'linked-' + i);
      await git(main, 'worktree', 'add', '--quiet', '--detach', checkout, 'HEAD');
      projects.push(checkout);
    }
    const exclude = path.join(main, '.git', 'info', 'exclude');
    await writeFile(exclude, '# previously configured');
    const joins = await Promise.all(
      projects.map((project, i) =>
        call(project, 'project', 'join', addresses[i], '--project-id', 'storefront'),
      ),
    );
    for (const [i, joined] of joins.entries()) {
      assert.equal(joined.repo, repo);
      assert.equal(joined.projectDir, projects[i]);
      assert.equal(joined.snapshot.commit, first);
      assert.equal(await git(projects[i], 'status', '--porcelain'), '?? .agents/');
    }
    assert.equal(await readFile(exclude, 'utf8'), '# previously configured\n/.superwiki/\n');
  });
  await t.test('重复初始化沿用 Wiki 首页已发布的安装指南', async () => {
    delete env.SUPERWIKI_INSTALL_URL;
    assert.equal((await call(a, 'wiki', 'init', repo)).prompt, initialized.prompt);
  });
  await t.test('默认首页提供两种接入说明，重复初始化保留提交', async () => {
    const slug = 'example/installer';
    const remote = path.join(work, 'installer.git');
    await git(work, 'init', '-q', '--bare', '-b', 'main', remote);
    await git(
      work,
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + remote + '.insteadOf',
      'https://github.com/' + slug + '.git',
    );
    const created = await call(a, 'wiki', 'init', slug);
    const head = await git(remote, 'rev-parse', 'main');
    assert.equal(await git(remote, 'ls-tree', 'main', '--', 'superwiki-cli.tgz'), '');
    assert.doesNotMatch(created.prompt, /CLI 版本|Git blob|wiki sync/);
    assert.ok(created.prompt.includes('https://github.com/ARSI-LAB/superwiki#安装'));
    assert.match(created.prompt, /superwiki project join /);
    assert.equal((await call(a, 'wiki', 'init', slug)).prompt, created.prompt);
    assert.equal(await git(remote, 'rev-parse', 'main'), head);
    const readme = await git(remote, 'show', 'main:README.md');
    assert.ok(readme.includes(created.desktopPrompt));
    assert.doesNotMatch(created.prompt, /桌面客户端/);
  });
  assert.equal(await git(bare, 'rev-parse', 'main'), first);
  await t.test('部分初始化的仓库可补齐成员模板，沿用团队的格式与提问模板', async () => {
    const slug = 'example/partial-wiki';
    const remote = path.join(work, 'partial.git');
    const checkout = path.join(work, 'partial');
    await git(work, 'init', '-q', '--bare', '-b', 'main', remote);
    await git(work, 'clone', '-q', remote, checkout);
    await git(
      work,
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + remote + '.insteadOf',
      'https://github.com/' + slug + '.git',
    );
    await mkdir(path.join(checkout, 'templates'));
    await writeFile(path.join(checkout, 'format.md'), '# 团队收录约定\n');
    await writeFile(path.join(checkout, 'templates/bounty.yml'), 'name: 跟进 {{projectId}}\n');
    await git(checkout, 'add', '.');
    await git(
      checkout,
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@localhost',
      'commit',
      '-qm',
      '团队约定',
    );
    await git(checkout, 'push', '-q', 'origin', 'HEAD');
    await assert.rejects(call(a, 'wiki', 'projects', slug), /templates\/member\/index\.md/);
    await assert.rejects(
      call(a, 'wiki', 'add-project', slug, '--project-id', 'client'),
      /templates\/member\/index\.md/,
    );
    await call(a, 'wiki', 'init', slug);
    assert.equal(await git(remote, 'show', 'HEAD:format.md'), '# 团队收录约定');
    assert.deepEqual(await call(a, 'wiki', 'projects', slug), []);
    await call(a, 'wiki', 'add-project', slug, '--project-id', 'client');
    assert.equal(await git(remote, 'show', 'HEAD:.github/ISSUE_TEMPLATE/client.yml'), 'name: 跟进 client');
    await git(remote, 'cat-file', '-e', 'HEAD:templates/member/index.md');
    const head = await git(remote, 'rev-parse', 'HEAD');
    await call(a, 'wiki', 'init', slug);
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), head);
  });
  await t.test('初始化以当前模板替换旧单项目 Wiki，重复运行保留提交', async () => {
    const slug = 'example/old-wiki';
    const remote = path.join(work, 'old-wiki.git');
    const checkout = path.join(work, 'old-wiki');
    await git(work, 'init', '-q', '--bare', '-b', 'main', remote);
    await git(work, 'clone', '-q', remote, checkout);
    await git(
      work,
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + remote + '.insteadOf',
      'https://github.com/' + slug + '.git',
    );
    await mkdir(path.join(checkout, 'wiki/project'), { recursive: true });
    await writeFile(path.join(checkout, 'wiki/project/index.md'), '# 旧项目');
    await writeFile(path.join(checkout, 'superwiki.json'), '{"formatVersion":1}');
    await writeFile(path.join(checkout, 'notes.md'), '# 其他文件');
    await git(checkout, 'add', '.');
    await git(checkout, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', 'commit', '-qm', '旧布局');
    await git(checkout, 'push', '-q', 'origin', 'HEAD');
    await assert.rejects(call(a, 'wiki', 'projects', slug), /旧的单项目布局/);
    await call(a, 'wiki', 'init', slug);
    assert.equal(await git(remote, 'ls-tree', 'HEAD', '--', 'wiki', 'superwiki.json'), '');
    assert.equal(await git(remote, 'show', 'HEAD:notes.md'), '# 其他文件');
    assert.deepEqual(await call(a, 'wiki', 'projects', slug), []);
    const head = await git(remote, 'rev-parse', 'HEAD');
    await call(a, 'wiki', 'init', slug);
    assert.equal(await git(remote, 'rev-parse', 'HEAD'), head);
  });
  await t.test('首次接入拼错仓库后可直接用正确地址重试', async () => {
    const client = path.join(work, 'retry-join');
    await git(work, 'init', '-q', client);
    await mkdir(path.join(client, '.superwiki'));
    const config = path.join(client, '.superwiki/config.json');
    await writeFile(config, '{invalid');
    await git(client, 'add', '-f', '.superwiki/config.json');
    const wrongUrl = 'https://github.com/example/mistyped.git';
    await git(
      work,
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + path.join(work, 'missing.git') + '.insteadOf',
      wrongUrl,
    );
    await assert.rejects(call(client, 'project', 'join', 'example/mistyped', '--project-id', 'storefront'));
    assert.equal(
      (await call(client, 'project', 'join', repo, '--project-id', 'storefront')).snapshot.commit,
      first,
    );
    assert.equal(JSON.parse(await readFile(config, 'utf8')).repo, repo);
    const mirror = path.join(client, '.superwiki/projects/example/team-wiki/storefront/wiki-git');
    await git(mirror, 'remote', 'set-url', 'origin', wrongUrl);
    await assert.rejects(call(client, 'wiki', 'sync'), /绑定不符/);
    assert.equal(await git(mirror, 'config', '--get', 'remote.origin.url'), wrongUrl);
  });
  const [aJoin, bJoin] = await Promise.all([
    call(a, 'project', 'join', repo, '--project-id', 'storefront'),
    call(b, 'project', 'join', repo, '--project-id', 'storefront'),
  ]);
  assert.equal(aJoin.snapshot.commit, first);
  assert.equal(bJoin.snapshot.commit, first);
  assert.equal(
    aJoin.memberDir,
    path.join(a, '.superwiki/projects/example/team-wiki/storefront/members/demo'),
  );
  await t.test('统一待办支持认领、转交、多人完成、退回和项目隔离', async () => {
    const before = await readFile(env.GH_STATE, 'utf8');
    const state = JSON.parse(before);
    const item = {
      number: 901,
      title: '需验证',
      state: 'OPEN',
      url: 'https://github.com/' + repo + '/issues/901',
      assignees: [],
      labels: [{ name: 'project:storefront' }, { name: 'needs-human' }, { name: 'other' }],
      comments: [],
      author: { login: 'worker' },
    };
    state.issues = [
      item,
      { ...item, number: 902, labels: [{ name: 'project:other' }, { name: 'needs-human' }] },
    ];
    const save = () => writeFile(env.GH_STATE, JSON.stringify(state));
    const task = (...args) => call(a, 'task', ...args);
    try {
      await save();
      const cache = path.join(bJoin.draftDir, '../state/activity-v4.json');
      // A directory blocks atomic cache replacement even on Windows and in privileged CI.
      await mkdir(cache);
      try {
        const fresh = await call(b, 'task', 'list');
        assert.equal(fresh.stale, false);
        assert.deepEqual(
          fresh.team.map((i) => i.number),
          [901],
        );
      } finally {
        await rm(cache, { recursive: true, maxRetries: 5 });
      }
      assert.deepEqual(
        (await task('list')).team.map((i) => i.number),
        [901],
      );
      await assert.rejects(task('claim', '902'), /不属于当前项目/);
      await task('claim', '901');
      assert.equal((await task('list')).mine[0].number, 901);
      await assert.rejects(task('claim', '901'), /认领/);
      assert.deepEqual((await task('transfer', '901', '--to', 'lin')).owners, ['lin']);
      item.assignees = [{ login: 'demo' }, { login: 'lin' }];
      await save();
      assert.equal((await task('list')).mine[0].transferable, false);
      await assert.rejects(task('release', '901'), /本人专属/);
      await assert.rejects(task('transfer', '901', '--to', 'lin'), /本人专属/);
      await assert.rejects(task('finish', '901'), /原帖回复/);
      item.comments.push({ author: { login: 'demo' }, body: '本人拒绝分享。' });
      await save();
      assert.deepEqual((await task('finish', '901')).owners, ['lin']);
      item.assignees = [];
      await save();
      await task('claim', '901');
      assert.equal((await task('list')).mine[0].transferable, true);
      assert.equal((await task('release', '901')).queue, 'team');
      await task('claim', '901');
      await assert.rejects(task('finish', '901'), /原帖回复/);
      const claimed = JSON.parse(await readFile(env.GH_STATE));
      claimed.issues[0].timeline.push({ event: 'commented', user: { login: 'demo' }, body: '验证完成。' });
      await writeFile(env.GH_STATE, JSON.stringify(claimed));
      assert.equal((await task('finish', '901')).queue, 'curator');
      assert.deepEqual(
        JSON.parse(await readFile(env.GH_STATE)).issues[0].labels,
        item.labels.filter((l) => l.name !== 'needs-human'),
      );
    } finally {
      await writeFile(env.GH_STATE, before);
    }
  });
  await t.test('团队提问列表在历史记录上限之外仍显示开放的人工待办', async (t) => {
    const saved = await readFile(env.GH_STATE, 'utf8');
    t.after(() => writeFile(env.GH_STATE, saved));
    const labels = [{ name: 'project:storefront' }, { name: 'bounty' }];
    const issues = Array.from({ length: 101 }, (_, i) => ({
      number: 101 - i,
      title: '团队提问',
      state: i === 100 ? 'OPEN' : 'CLOSED',
      labels: i === 100 ? [...labels, { name: 'needs-human' }] : labels,
      assignees: [],
      comments: [],
    }));
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(saved), issues }));
    const output = await cmd(a, process.execPath, [cli, 'question', 'list']);
    assert.equal(output.match(/^#/gm)?.length, 101);
    assert.match(output, /^#1 +团队提问 +\[unclaimed\]/m);
    assert.match(output, /历史记录最多显示 100 条，另含开放的人工待办/);
  });
  await t.test('团队提问可从创建跟踪到详情', async () => {
    const saved = await readFile(env.GH_STATE, 'utf8');
    try {
      assert.equal((await call(a, 'project', 'status')).repo, repo);
      const file = path.join(work, 'question.json');
      await writeFile(
        file,
        '\uFEFF' +
          JSON.stringify({
            title: '如何恢复？',
            body: '查过项目索引，恢复采样还需要一个断点示例。',
          }),
      );
      await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(saved), loseIssueResponse: true }));
      await assert.rejects(call(a, 'question', 'create', file));
      const { url } = await call(a, 'question', 'create', file);
      const { items } = await call(a, 'question', 'list');
      assert.equal(items.length, 1);
      assert.equal(items[0].url, url);
      const remote = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
      remote.issues[0].labels = [{ name: 'Bounty' }, { name: 'project:storefront' }];
      await writeFile(env.GH_STATE, JSON.stringify(remote));
      const item = await call(a, 'question', 'show', String(items[0].number));
      assert.match(item.body, /断点示例/);
      const nextQuestion = await call(a, 'question', 'create', file);
      assert.notEqual(nextQuestion.url, url);
      assert.equal(JSON.parse(await readFile(env.GH_STATE, 'utf8')).issues.length, 2);
    } finally {
      await writeFile(env.GH_STATE, saved);
    }
  });
  const homepage = path.join(aJoin.memberDir, 'index.md');
  const initialPage = await readFile(homepage, 'utf8');
  assert.match(initialPage, /^# @demo$/m);
  for (const heading of ['Responsibilities', 'Environment', 'Experience'])
    assert.ok(initialPage.includes('## ' + heading));
  assert.doesNotMatch(initialPage, /inbox/);
  await access(path.join(aJoin.memberDir, '../../member-drafts/demo'));
  assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
  await writeFile(homepage, '# Demo\n\n负责界面和交互。\n');
  await call(a, 'project', 'join', repo, '--project-id', 'storefront');
  assert.match(await readFile(homepage, 'utf8'), /负责界面和交互/);
  await assert.rejects(access(path.join(aJoin.snapshot.root, 'members/demo/index.md')), { code: 'ENOENT' });
  const { publish, projectPrompt } = await import('../../packages/core/dist/index.js');
  await t.test('编辑草稿可以分步重组，发布前校验与同步相同的 Wiki 修订', async () => {
    const { wikiEditor, wikiFile, changeWikiFile, publishWikiEdit } =
      await import('../../packages/core/dist/index.js');
    const original = await wikiEditor(a);
    const file = 'storefront/PROJECT.md';
    for (const change of [
      { kind: 'save', path: 'storefront/CON.md', text: 'reserved' },
      { kind: 'move', path: file, destination: 'storefront/aux.md' },
      { kind: 'save', path: 'storefront/RULE/guide.md', text: 'collision' },
    ]) {
      await assert.rejects(changeWikiFile(a, original.revision, change), /无效路径|规范化冲突/);
    }
    assert.equal((await wikiEditor(a)).revision, original.revision);
    const home = await wikiFile(a, original.revision, file);
    for (const change of [
      { kind: 'rename', path: file, destination: 'storefront/moved.md' },
      { path: file },
      { kind: 'save', path: file },
      { kind: 'save', path: file, text: null },
      { kind: 'move', path: file },
      { kind: 'remove' },
    ]) {
      await assert.rejects(changeWikiFile(a, original.revision, change), /无效的 Wiki 编辑操作|仓库相对路径/);
    }
    assert.equal((await wikiEditor(a)).revision, original.revision);
    assert.deepEqual(await wikiFile(a, original.revision, file), home);
    let state = await changeWikiFile(a, original.revision, { kind: 'remove', path: file });
    await assert.rejects(publishWikiEdit(a, state.revision, '调整索引', repo), /找不到项目.*PROJECT.md/);
    assert.equal((await wikiEditor(a)).revision, state.revision);
    state = await changeWikiFile(a, state.revision, {
      kind: 'save',
      path: file,
      text: home.text,
    });
    assert.equal(state.revision, original.revision);
    assert.equal(state.changes, 0);
    assert.equal(await git(bare, 'for-each-ref', '--format=%(refname)', 'refs/heads/wiki-edit'), '');
  });
  await t.test('生成 Git 树时拒绝隐式移除未指定的子文件', async () => {
    const { writeGitTree } = await import('../../packages/core/dist/index.js');
    await assert.rejects(
      writeGitTree(bare, 'main', [{ path: 'storefront', mode: '100644', body: '覆盖目录' }]),
      /覆盖其他文件/,
    );
  });
  await t.test('同时保存同一版草稿时保留先写入的编辑，同内容重试可成功', async () => {
    const { saveDraft } = await import('../../packages/core/dist/index.js');
    const draft = await saveDraft(a, 'concurrent-save', '原版');
    const changes = ['第一份编辑', '第二份编辑'];
    const results = await Promise.allSettled(
      changes.map((body) => saveDraft(a, draft.file, body, draft.body)),
    );
    const saved = results.filter((result) => result.status === 'fulfilled');
    const rejected = results.filter((result) => result.status === 'rejected');
    assert.equal(saved.length, 1);
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /其他位置更改/);
    const body = saved[0].value.body;
    assert.equal(await readFile(draft.file, 'utf8'), body);
    assert.equal((await saveDraft(a, draft.file, body, draft.body)).body, body);
    await rm(draft.file);
  });
  const invitation = await projectPrompt(b);
  assert.ok(invitation.includes('https://github.com/' + repo + '/blob/main/INSTALL.md'));
  assert.match(invitation, /--project-id storefront --json/);
  assert.doesNotMatch(invitation, /wiki projects|PROJECT_ID/);
  assert.match(await readFile(aJoin.skillPath, 'utf8'), /superwiki wiki sync/);
  assert.equal(
    await git(a, 'check-ignore', '.superwiki/projects/example/team-wiki/storefront/drafts/private.md'),
    '.superwiki/projects/example/team-wiki/storefront/drafts/private.md',
  );
  assert.equal(await git(a, 'ls-files', '--', '.gitignore'), '');
  assert.equal((await call(a, 'project', 'join', repo, '--project-id', 'storefront')).snapshot.commit, first);
  const beforeSwitch = await readFile(path.join(a, '.superwiki/config.json'), 'utf8');
  await assert.rejects(
    call(a, 'project', 'join', 'example/partial-wiki', '--project-id', 'absent'),
    /找不到项目/,
  );
  assert.equal(await readFile(path.join(a, '.superwiki/config.json'), 'utf8'), beforeSwitch);
  assert.equal(
    (await call(a, 'project', 'join', 'example/partial-wiki', '--project-id', 'client')).repo,
    'example/partial-wiki',
  );
  await call(a, 'project', 'join', repo, '--project-id', 'storefront');
  await rename(bare, bare + '.offline');
  const stale = await call(b, 'wiki', 'sync');
  assert.equal(stale.stale, true);
  assert.ok(stale.syncError);
  assert.equal(stale.commit, first);
  assert.ok(await readFile(path.join(stale.root, 'PROJECT.md'), 'utf8'));
  // Offline recovery must reconstruct the entire pinned tree from local Git objects.
  await rm(path.join(stale.root, 'skill/index.md'));
  await writeFile(path.join(stale.root, 'PROJECT.md'), '# damaged\n');
  // A directory junction exercises link handling on Windows without elevated file-symlink privileges.
  const extraLink = path.join(stale.root, 'untracked-link');
  if (process.platform === 'win32') await symlink(bin, extraLink, 'junction');
  else await symlink(path.join(work, 'host.json'), extraLink);
  const repaired = await call(b, 'wiki', 'sync');
  assert.equal(repaired.stale, true);
  assert.equal(repaired.commit, first);
  for (const name of ['PROJECT.md', 'skill/index.md']) {
    assert.equal(
      (await readFile(path.join(repaired.root, name), 'utf8')).trim(),
      await git(bare + '.offline', 'show', first + ':storefront/' + name),
    );
  }
  await assert.rejects(access(extraLink), { code: 'ENOENT' });
  await rename(bare + '.offline', bare);
  assert.equal((await call(b, 'wiki', 'sync')).stale, false);
  await t.test('Agent 同步按本地检出记录成功、离线和失败', async () => {
    const { wikiUsage, binding, local } = await import('../../packages/core/dist/index.js');
    assert.equal(await wikiUsage(b), 0);
    await Promise.all(Array.from({ length: 3 }, () => call(b, 'wiki', 'sync', '--from-agent')));
    assert.equal(await wikiUsage(b), 3);
    assert.equal(await wikiUsage(a), 0);

    const noSnapshot = path.join(work, 'no-snapshot');
    await git(work, 'init', '-q', noSnapshot);
    await mkdir(path.join(noSnapshot, '.superwiki'));
    await writeFile(path.join(noSnapshot, '.superwiki/config.json'), beforeSwitch);
    await rename(bare, bare + '.offline');
    try {
      assert.equal((await call(b, 'wiki', 'sync', '--from-agent')).stale, true);
      assert.equal(await wikiUsage(b), 4);
      await assert.rejects(call(noSnapshot, 'wiki', 'sync', '--from-agent'));
      assert.equal(await wikiUsage(noSnapshot), 1);
    } finally {
      await rename(bare + '.offline', bare);
    }

    // A checkout that paused recording with the previous implementation resumes automatically.
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(await local(await binding(b), 'state/wiki-usage.sqlite'));
    try {
      db.exec(
        'CREATE TABLE preferences (id INTEGER PRIMARY KEY, enabled INTEGER NOT NULL); INSERT INTO preferences VALUES (1, 0)',
      );
      const insert = db.prepare("INSERT INTO calls (time, source, result) VALUES (?, ?, 'success')");
      insert.run(Date.now(), 'assistant');
      insert.run(Date.now() - 8 * 24 * 60 * 60 * 1000, 'skill');
    } finally {
      db.close();
    }
    assert.equal((await call(b, 'wiki', 'sync', '--from-agent')).stale, false);
    assert.equal(await wikiUsage(b), 5);
  });
  const body =
    '\uFEFF# 重启 {owner}/{repo} 成员任务\n\n## 适用条件\n标准测试目录。\n\n## 验证依据\n检查点连续。\n';
  const draft = path.join(a, '.superwiki/projects/example/team-wiki/storefront/drafts/test-draft.md');
  await writeFile(draft, body);
  await assert.rejects(call(a, 'draft', 'publish', draft), /先运行 superwiki draft preview/);
  const preview = await call(a, 'draft', 'preview', draft);
  const duplicate = path.join(aJoin.memberDir, '../../member-drafts/demo/test-draft.md');
  await writeFile(duplicate, '# 同名草稿');
  await assert.rejects(call(a, 'draft', 'preview', duplicate), /同一投稿标识/);
  await assert.rejects(call(a, 'draft', 'publish', draft), /同一投稿标识/);
  assert.equal(await git(bare, 'branch', '--list', 'submissions/*'), '');
  await rm(duplicate);
  assert.equal(preview.body, body);
  assert.equal(preview.title, '重启 {owner}/{repo} 成员任务');
  const beforePublish = await readFile(env.GH_STATE, 'utf8');
  await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(beforePublish), login: 'another-account' }));
  await assert.rejects(call(a, 'draft', 'publish', draft), /账号与预览目录不符/);
  assert.equal(await git(bare, 'branch', '--list', 'submissions/*'), '');
  await writeFile(env.GH_STATE, beforePublish);
  await writeFile(draft, body + '修改后\n');
  await assert.rejects(publish(preview), /预览|变更|变化|修改/);
  await assert.rejects(call(a, 'draft', 'publish', draft), /重新预览/);
  assert.equal(await git(bare, 'branch', '--list', 'submissions/*'), '');
  await writeFile(draft, body);
  const [published, retry] = await Promise.all([
    call(a, 'draft', 'publish', draft),
    call(a, 'draft', 'publish', draft),
  ]);
  assert.equal(published.number, retry.number);
  await t.test('项目草稿换号重试时不能把原成员的回执当作当前账号的投稿', async () => {
    const state = await readFile(env.GH_STATE, 'utf8');
    try {
      await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(state), login: 'Alice' }));
      await assert.rejects(call(a, 'draft', 'publish', draft), /账号/);
      await call(a, 'project', 'join', repo, '--project-id', 'storefront');
      await call(a, 'draft', 'preview', draft);
      await assert.rejects(call(a, 'draft', 'publish', draft), /账号/);
      assert.equal(await git(bare, 'branch', '--list', 'submissions/alice/*'), '');
    } finally {
      await writeFile(env.GH_STATE, state);
      await call(a, 'project', 'join', repo, '--project-id', 'storefront');
    }
    assert.equal((await call(a, 'draft', 'publish', draft)).number, published.number);
  });
  const submitted = await git(bare, 'rev-parse', published.branch);
  assert.equal(
    await git(bare, 'diff', '--name-only', first, submitted),
    'storefront/members/demo/test-draft.md',
  );
  assert.equal(
    (
      await run('git', ['show', submitted + ':storefront/members/demo/test-draft.md'], {
        cwd: bare,
        env,
      })
    ).stdout,
    body,
  );
  assert.equal((await call(b, 'wiki', 'sync')).commit, first);
  await writeFile(draft, body + '再次修改\n');
  await t.test('修改已分享草稿的错误流是一个可解析的 JSON 对象', async () => {
    await assert.rejects(call(a, 'draft', 'publish', draft), (e) => {
      assert.equal(e.stdout, '');
      assert.match(JSON.parse(e.stderr).error, /已分享/);
      return true;
    });
  });
  await assert.rejects(call(a, 'draft', 'preview', '../outside.md'));
  const maint = path.join(work, 'maintainer');
  await git(work, 'clone', '-q', bare, maint);
  await mkdir(path.join(maint, 'storefront/skill/sampling'), { recursive: true });
  await writeFile(path.join(maint, 'storefront/skill/sampling/checkpoint.md'), '# 检查点\n');
  const pending = path.join(maint, 'storefront/members/demo');
  await mkdir(path.join(pending, 'pending-skill'), { recursive: true });
  await writeFile(path.join(pending, 'draft.md'), '# Pending evidence');
  await writeFile(path.join(pending, 'pending-skill/SKILL.md'), '# Pending skill');
  await git(maint, 'add', 'storefront');
  await git(
    maint,
    '-c',
    'user.name=Editor',
    '-c',
    'user.email=editor@example.invalid',
    'commit',
    '-qm',
    '收录已审核知识',
  );
  await git(maint, 'push', '-q', 'origin', 'main');
  const second = await call(b, 'wiki', 'sync');
  assert.notEqual(second.commit, first);
  await access(path.join(second.root, 'members/demo/draft.md'));
  const { listKnowledge } = await import('../../packages/core/dist/index.js');
  assert.equal((await listKnowledge(b, 'Pending evidence')).entries.length, 1);
  assert.equal(await readFile(path.join(second.root, 'skill/sampling/checkpoint.md'), 'utf8'), '# 检查点\n');
  assert.ok(await readFile(path.join(stale.root, 'PROJECT.md'), 'utf8'));
  const host = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
  await t.test('分享保留作者标题中的 GitHub API 占位符', () => {
    assert.equal(host.pulls[published.branch].title, preview.title);
  });
  host.pulls[published.branch].state = 'CLOSED';
  await writeFile(env.GH_STATE, JSON.stringify(host));
  const closed = await call(a, 'member', 'activity');
  assert.equal(closed.items[0].state, 'closed');
  assert.equal(closed.items[0].entryUrl, undefined);
  host.offline = true;
  await writeFile(env.GH_STATE, JSON.stringify(host));
  const offlineActivity = await call(a, 'member', 'activity');
  assert.equal(offlineActivity.stale, true);
  assert.equal(offlineActivity.refreshedAt, closed.refreshedAt);
  assert.equal(offlineActivity.items[0].state, 'closed');
  host.offline = false;
  await writeFile(env.GH_STATE, JSON.stringify(host));
  await t.test('Skill 目录整包预览、附件变更检测及同一分享续办', async (skillTest) => {
    const skill = path.join(aJoin.memberDir, '../../member-drafts/demo/resume-run');
    const entry = '---\nname: resume-run\ndescription: Resume from a checkpoint.\n---\n# Resume a run\n';
    const attachment = Buffer.from([0, 255, 19]);
    await mkdir(path.join(skill, 'assets'), { recursive: true });
    await writeFile(path.join(skill, 'SKILL.md'), entry);
    await writeFile(path.join(skill, 'assets/sample.bin'), attachment);
    await writeFile(path.join(skill, '.gitattributes'), 'run.sh superwiki-executable\n');
    for (const name of ['run.sh', 'tracked.sh']) await writeFile(path.join(skill, name), '#!/bin/sh\n');
    await git(skill, 'add', '--force', 'tracked.sh');
    skillTest.after(() => git(skill, 'rm', '--cached', '--force', 'tracked.sh'));
    await git(skill, 'update-index', '--chmod=+x', 'tracked.sh');
    const preview = await call(a, 'draft', 'preview', skill);
    assert.deepEqual(
      preview.files.map((f) => f.path),
      ['.gitattributes', 'SKILL.md', 'assets/sample.bin', 'run.sh', 'tracked.sh'],
    );
    assert.equal(preview.files.find((f) => f.path === 'SKILL.md').text, entry);
    assert.equal(preview.files.find((f) => f.path === 'assets/sample.bin').text, undefined);
    const { listDrafts, saveDraft, readDraft, trashDraft } =
      await import('../../packages/core/dist/index.js');
    assert.ok((await listDrafts(a)).some((d) => d.file === skill));
    await saveDraft(a, skill, entry);
    const opened = await readDraft(a, skill);
    await writeFile(path.join(skill, 'assets/sample.bin'), Buffer.from([1]));
    await assert.rejects(trashDraft(a, skill, entry, assert.fail, opened.attachmentHash), /附件已变化/);
    await assert.rejects(publish(preview), /重新预览/);
    await assert.rejects(call(a, 'draft', 'publish', skill), /重新预览/);
    await writeFile(path.join(skill, 'assets/sample.bin'), attachment);
    const record = await call(a, 'draft', 'publish', skill);
    const committed = 'storefront/members/demo/resume-run';
    const tree = await git(bare, 'ls-tree', '-r', record.branch + ':' + committed);
    assert.match(tree, /^100755 blob .*\trun\.sh$/m);
    assert.match(tree, /^100755 blob .*\ttracked\.sh$/m);
    assert.match(tree, /^100644 blob .*\tassets\/sample\.bin$/m);
    assert.equal(await git(bare, 'show', record.branch + ':' + committed + '/SKILL.md'), entry.trim());
    assert.equal(
      await git(bare, 'rev-parse', record.branch + ':' + committed + '/assets/sample.bin'),
      await git(work, 'hash-object', path.join(skill, 'assets/sample.bin')),
    );
    await rm(
      path.join(
        a,
        '.superwiki/projects/example/team-wiki/storefront/state/submissions/member.demo.resume-run.json',
      ),
    );
    assert.equal((await call(a, 'draft', 'publish', skill)).number, record.number);
  });
  await t.test('切换账号后在线和离线的个人活动均只显示该成员的分享', async () => {
    const state = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...state, login: 'Alice' }));
    try {
      await call(a, 'project', 'join', repo, '--project-id', 'storefront');
      await writeFile(env.GH_STATE, JSON.stringify({ ...state, login: 'Alice', offline: true }));
      const offline = await call(a, 'member', 'activity');
      assert.equal(offline.stale, true);
      assert.deepEqual(offline.items, []);
      await writeFile(env.GH_STATE, JSON.stringify({ ...state, login: 'Alice' }));
      const online = await call(a, 'member', 'activity');
      assert.equal(online.stale, false);
      assert.deepEqual(online.items, []);
    } finally {
      await writeFile(env.GH_STATE, JSON.stringify(state));
      await call(a, 'project', 'join', repo, '--project-id', 'storefront');
    }
  });
  await t.test('Markdown 分享在推送后中断时可续建同一个 PR', async () => {
    const id = 'markdown-retry';
    const branch = 'submissions/demo/storefront/' + id;
    const draft = path.join(a, '.superwiki/projects/example/team-wiki/storefront/drafts', id + '.md');
    await writeFile(draft, body);
    await git(maint, 'switch', '-c', branch);
    await mkdir(path.join(maint, 'storefront/members/demo'), { recursive: true });
    await writeFile(path.join(maint, 'storefront/members/demo', id + '.md'), body);
    await git(maint, 'add', 'storefront/members/demo');
    await git(
      maint,
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=demo@example.invalid',
      'commit',
      '-qm',
      'Submit member note',
    );
    await git(maint, 'push', '-q', 'origin', branch);
    const originalHead = await git(maint, 'rev-parse', 'HEAD');
    await git(maint, 'switch', 'main');
    await call(a, 'draft', 'preview', draft);
    const recovered = await call(a, 'draft', 'publish', draft);
    assert.equal(recovered.branch, branch);
    assert.equal(await git(bare, 'rev-parse', branch), originalHead);
  });
  await t.test('个人首页确认发布后单独进入 PR；新检出沿用正式资料且不复制分享', async () => {
    const profile = path.join(aJoin.memberDir, 'index.md');
    const original = await readFile(profile);
    for (const invalid of [Buffer.from([0xff, 0xfe, 0x41]), Buffer.from('# Demo\0')]) {
      await writeFile(profile, invalid);
      await assert.rejects(call(a, 'member', 'share-profile'), /UTF-8/);
      assert.deepEqual(await readFile(profile), invalid);
    }
    await writeFile(profile, original);
    await writeFile(
      path.join(aJoin.memberDir, '../../member-drafts/demo', 'private-note.md'),
      '等待确认的经验',
    );
    const closed = await call(a, 'member', 'share-profile');
    const closedState = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    closedState.pulls[closed.branch].state = 'CLOSED';
    await writeFile(env.GH_STATE, JSON.stringify(closedState));
    const pr = await call(a, 'member', 'share-profile');
    assert.notEqual(pr.branch, closed.branch);
    assert.notEqual(pr.url, closed.url);
    const expected = ['storefront/members/demo/index.md'];
    assert.deepEqual((await git(bare, 'diff', '--name-only', pr.base, pr.branch)).split('\n'), expected);
    assert.equal(
      await git(bare, 'show', pr.branch + ':storefront/members/demo/index.md'),
      '# Demo\n\n负责界面和交互。',
    );
    assert.doesNotMatch(
      await git(bare, 'show', pr.branch + ':storefront/members/index.md'),
      /demo\/index.md/,
    );
    assert.equal(await git(bare, 'rev-parse', 'main'), second.commit);
    assert.equal((await call(a, 'member', 'share-profile')).url, pr.url);
    await git(maint, 'fetch', 'origin', pr.branch);
    await git(
      maint,
      '-c',
      'user.name=Editor',
      '-c',
      'user.email=editor@example.invalid',
      'merge',
      '--no-edit',
      'FETCH_HEAD',
    );
    await writeFile(path.join(maint, 'storefront/members/demo/environment.md'), '中文环境说明');
    await writeFile(
      path.join(maint, 'templates/member/index.md'),
      '# {{login}}\n\n## Team-specific template\n',
    );
    await git(maint, 'add', 'storefront/members/demo/environment.md', 'templates/member/index.md');
    await git(
      maint,
      '-c',
      'user.name=Editor',
      '-c',
      'user.email=editor@example.invalid',
      'commit',
      '-qm',
      'Local test of member profiles',
    );
    await git(maint, 'push', '-q', 'origin', 'main');
    // Rejoining refreshes an untouched seed and preserves any local edit.
    const existing = path.join(bJoin.memberDir, 'index.md');
    await call(b, 'project', 'join', repo, '--project-id', 'storefront');
    assert.equal(await readFile(existing, 'utf8'), await readFile(homepage, 'utf8'));
    await writeFile(existing, '# 未分享的手改');
    await call(b, 'project', 'join', repo, '--project-id', 'storefront');
    assert.equal(await readFile(existing, 'utf8'), '# 未分享的手改');
    const fresh = path.join(work, 'member-fresh');
    await git(work, 'init', '-q', fresh);
    const joined = await call(fresh, 'project', 'join', repo, '--project-id', 'storefront');
    assert.equal(
      await readFile(path.join(joined.memberDir, 'index.md'), 'utf8'),
      await readFile(homepage, 'utf8'),
    );
    assert.equal(await readFile(path.join(joined.memberDir, 'environment.md'), 'utf8'), '中文环境说明');
    await assert.rejects(access(path.join(joined.memberDir, '../../member-drafts/demo/draft.md')), {
      code: 'ENOENT',
    });
    await writeFile(homepage, '# Demo\n\n已更新分工。\n');
    const nextProfile = await call(a, 'member', 'share-profile');
    assert.equal(nextProfile.base, joined.snapshot.commit);
    assert.equal(
      await git(bare, 'diff', '--name-only', nextProfile.base, nextProfile.branch),
      'storefront/members/demo/index.md',
    );
    await writeFile(homepage, '# Demo\n\n负责界面和交互。\n');
    const account = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    account.login = 'Alice';
    await writeFile(env.GH_STATE, JSON.stringify(account));
    await assert.rejects(call(a, 'member', 'share-profile'), /账号/);
    const alice = await call(fresh, 'project', 'join', repo, '--project-id', 'storefront');
    assert.equal(
      alice.memberDir,
      path.join(fresh, '.superwiki/projects/example/team-wiki/storefront/members/alice'),
    );
    assert.match(
      await readFile(path.join(alice.memberDir, 'index.md'), 'utf8'),
      /^# alice\n\n## Team-specific template/,
    );
    await access(path.join(joined.memberDir, 'environment.md'));
    delete account.login;
    await writeFile(env.GH_STATE, JSON.stringify(account));
  });
  await t.test('缺少成员模板时提示维护者修复 Wiki', async () => {
    await git(maint, 'rm', '-rq', 'templates');
    await git(
      maint,
      '-c',
      'user.name=Editor',
      '-c',
      'user.email=editor@example.invalid',
      'commit',
      '-qm',
      'Remove member template',
    );
    await git(maint, 'push', '-q', 'origin', 'main');
    const account = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...account, login: 'new-member' }));
    try {
      await assert.rejects(
        call(a, 'project', 'join', repo, '--project-id', 'storefront'),
        /templates\/member\/index\.md/,
      );
      assert.match(await readFile(homepage, 'utf8'), /负责界面和交互/);
    } finally {
      await writeFile(env.GH_STATE, JSON.stringify(account));
    }
  });
  await t.test('Skill 推送后建 PR 失败，重试能区分当前分享和默认分支已删除的同名旧稿', async () => {
    const dir = 'storefront/members/demo/reused';
    await mkdir(path.join(maint, dir), { recursive: true });
    await writeFile(path.join(maint, dir, 'SKILL.md'), '# Old skill');
    const commit = (title) =>
      git(maint, '-c', 'user.name=Editor', '-c', 'user.email=editor@example.invalid', 'commit', '-qm', title);
    await git(maint, 'add', dir);
    await commit('Earlier member entry');
    await git(maint, 'rm', '-rq', dir);
    await commit('Retire earlier entry');
    await git(maint, 'push', '-q', 'origin', 'main');
    const skill = path.join(bJoin.memberDir, '../../member-drafts/demo/reused');
    await mkdir(skill);
    await writeFile(path.join(skill, 'SKILL.md'), '# Revised skill');
    const state = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...state, failNextCreate: true }));
    await call(b, 'draft', 'preview', skill);
    await assert.rejects(call(b, 'draft', 'publish', skill), /PR 暂时无法创建/);
    const branch = 'submissions/demo/storefront/reused';
    const head = await git(bare, 'rev-parse', branch);
    const recovered = await call(b, 'draft', 'publish', skill);
    assert.equal(recovered.branch, branch);
    assert.equal(await git(bare, 'rev-parse', branch), head);
    await git(maint, 'fetch', 'origin', branch);
    await git(maint, 'switch', '--detach', 'FETCH_HEAD');
    await git(maint, 'rm', '-rq', dir);
    await commit('Curate the entry');
    await git(maint, 'push', '-q', 'origin', 'HEAD:refs/pull/' + recovered.number + '/head');
    await git(maint, 'push', '-q', 'origin', '--delete', branch);
    await git(maint, 'switch', 'main');
    await rm(
      path.join(
        b,
        '.superwiki/projects/example/team-wiki/storefront/state/submissions/member.demo.reused.json',
      ),
    );
    assert.equal((await call(b, 'draft', 'publish', skill)).number, recovered.number);
  });
  await t.test('同一 Wiki 选择两个项目，切换后资料、投稿和编辑保持独立', async () => {
    const { saveDraft, wikiEditor, changeWikiFile } = await import('../../packages/core/dist/index.js');
    const client = path.join(work, 'multi-project');
    await git(work, 'init', '-q', client);
    const bind = (id) => call(client, 'project', 'join', repo, '--project-id', id);
    const remote = path.join(work, 'multi.git');
    await git(work, 'init', '-q', '--bare', '-b', 'main', remote);
    const repo = 'example/multi-wiki';
    await git(
      work,
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + remote + '.insteadOf',
      'https://github.com/' + repo + '.git',
    );
    const before = {
      GH_BARE: env.GH_BARE,
      GH_STATE: env.GH_STATE,
      SUPERWIKI_TEST_REPO: env.SUPERWIKI_TEST_REPO,
    };
    Object.assign(env, {
      GH_BARE: remote,
      GH_STATE: path.join(work, 'multi-host.json'),
      SUPERWIKI_TEST_REPO: repo,
    });
    try {
      await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [] }));
      await call(client, 'wiki', 'init', repo);
      await call(client, 'wiki', 'add-project', repo, '--project-id', 'storefront', '--title', '商城');
      const original = await bind('storefront');
      assert.deepEqual(
        (await call(client, 'wiki', 'search', '# 商城')).entries.map((e) => e.path),
        ['PROJECT.md'],
      );
      await saveDraft(client, 'same-name', '商城经验');
      await writeFile(path.join(original.memberDir, 'index.md'), '商城成员首页');
      await call(
        client,
        'wiki',
        'add-project',
        repo,
        '--project-id',
        'merchant-console',
        '--title',
        '商家后台',
      );
      assert.deepEqual(
        (await call(client, 'wiki', 'projects', repo)).map((p) => p.id),
        ['merchant-console', 'storefront'],
      );
      for (const id of ['storefront', 'merchant-console']) {
        const form = await git(remote, 'show', 'main:.github/ISSUE_TEMPLATE/' + id + '.yml');
        assert.ok(form.includes('labels: ["bounty", "project:' + id + '"]'));
      }
      const other = await bind('merchant-console');
      assert.notEqual(other.memberDir, original.memberDir);
      assert.deepEqual((await call(client, 'draft', 'list')).drafts, []);
      assert.deepEqual((await call(client, 'wiki', 'search', '# 商城')).entries, []);
      const editor = await wikiEditor(client);
      assert.ok(editor.files.every((f) => f.path.startsWith('merchant-console/')));
      await assert.rejects(
        changeWikiFile(client, editor.revision, { kind: 'save', path: 'storefront/rule/x.md', text: '越界' }),
        /当前项目/,
      );
      await saveDraft(client, 'same-name', '后台经验');
      const pr = async () => {
        await call(client, 'draft', 'preview', 'same-name');
        return call(client, 'draft', 'publish', 'same-name');
      };
      const merchant = await pr();
      assert.equal(merchant.branch, 'submissions/demo/merchant-console/same-name');
      assert.equal(
        await git(remote, 'show', merchant.branch + ':merchant-console/members/demo/same-name.md'),
        '后台经验',
      );
      await assert.rejects(bind('missing-project'), /PROJECT.md/);
      assert.equal((await call(client, 'project', 'status')).projectId, 'merchant-console');
      await bind('storefront');
      assert.equal(await readFile(path.join(original.memberDir, 'index.md'), 'utf8'), '商城成员首页');
      assert.equal((await call(client, 'draft', 'preview', 'same-name')).body, '商城经验');
      const storefront = await pr();
      assert.equal(storefront.branch, 'submissions/demo/storefront/same-name');
      assert.equal(
        await git(remote, 'show', storefront.branch + ':storefront/members/demo/same-name.md'),
        '商城经验',
      );
      await assert.rejects(
        git(remote, 'show', storefront.branch + ':merchant-console/members/demo/same-name.md'),
      );
    } finally {
      Object.assign(env, before);
    }
  });
  await t.test('成员经验在开放投稿上续改，保留 PR、历史和成员目录边界', async (t) => {
    const model = await collectorService(t);
    const session = path.join(work, 'revise-open.jsonl');
    const collect = async (messages) => {
      await writeFile(
        session,
        jsonl([
          { type: 'session_meta', payload: { id: 'revise-open', cwd: a } },
          ...messages.map((body) => message('user', body)),
        ]),
      );
      const result = await run(process.execPath, [cli, 'collect', session, '--json'], {
        cwd: a,
        env: { ...env, ...model.env },
      });
      return JSON.parse(result.stdout).changeSets[0].id;
    };
    const id = await collect(['核对检查点']);
    await call(a, 'draft', 'preview', id);
    const first = await call(a, 'draft', 'publish', id);
    const original = await git(bare, 'rev-parse', first.branch);
    model.responses.push(extraction({ ...exampleExperience, summary: '# 续改验证\n核对产物后还要回读。' }));
    const revised = await collect(['核对检查点', '追加产物回读验收']);
    assert.equal(revised, id);
    await call(a, 'draft', 'preview', revised);
    const second = await call(a, 'draft', 'publish', revised);
    assert.equal(second.url, first.url);
    assert.equal(second.branch, first.branch);
    assert.notEqual(await git(bare, 'rev-parse', second.branch), original);
    await git(bare, 'merge-base', '--is-ancestor', original, second.branch);
    const changed = await git(bare, 'diff', '--name-only', original, second.branch);
    assert.match(changed, /^storefront\/members\/demo\/[^/]+\.md$/);
    assert.match(await git(bare, 'show', second.branch + ':' + changed), /回读/);
  });
  await t.test('普通草稿不会推送无法同步的保留路径或大小写冲突', async () => {
    const branches = () => git(bare, 'branch', '--list', 'submissions/*');
    const before = await branches();
    await assert.rejects(call(a, 'draft', 'preview', 'con'), /草稿名无法在 Wiki 中保存/);
    const file = path.join(aJoin.draftDir, 'Environment.md');
    await writeFile(file, '# 不同大小写');
    await call(a, 'draft', 'preview', file);
    await assert.rejects(call(a, 'draft', 'publish', file), /大小写或 Unicode 规范化冲突/);
    assert.equal(await readFile(file, 'utf8'), '# 不同大小写');
    assert.equal(await branches(), before);
  });
  await t.test('普通草稿名与对象原型属性同名时仍能按标识预览和分享', async () => {
    await writeFile(path.join(aJoin.draftDir, 'constructor.md'), '# 构造函数\n检查初始化顺序。');
    const preview = await call(a, 'draft', 'preview', 'constructor');
    assert.equal(preview.pr.path, 'storefront/members/demo/constructor.md');
    const receipt = await call(a, 'draft', 'publish', 'constructor');
    assert.equal(await git(bare, 'show', receipt.branch + ':' + preview.pr.path), preview.body);
  });
  await rm(path.join(maint, 'storefront/PROJECT.md'));
  await git(
    maint,
    '-c',
    'user.name=Editor',
    '-c',
    'user.email=editor@example.invalid',
    'commit',
    '-qam',
    '测试缺少知识首页的提交',
  );
  await git(maint, 'push', '-q', 'origin', 'main');
  const beforeInvalid = (await call(b, 'project', 'status')).snapshot;
  await assert.rejects(call(b, 'wiki', 'sync'), /找不到项目.*PROJECT.md/);
  const retained = (await call(b, 'project', 'status')).snapshot;
  assert.equal(retained.commit, beforeInvalid.commit);
  assert.equal(retained.stale, true);
  assert.match(retained.syncError, /PROJECT.md/);
  await rename(bare, bare + '.offline');
  const fresh = path.join(work, 'new-member');
  await git(work, 'init', '--quiet', fresh);
  await assert.rejects(call(fresh, 'project', 'join', repo, '--project-id', 'storefront'));
  await assert.rejects(readFile(path.join(fresh, '.superwiki/config.json')), { code: 'ENOENT' });
});

test('Wiki 编辑器只在核对 PR 来源、状态和实际文件后清空本地改动', async (t) => {
  const { git, sync, commitGitTree, wikiEditor, changeWikiFile, wikiFile, publishWikiEdit } =
    await import('../../packages/core/dist/index.js');
  const work = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-wiki-receipt-')));
  t.after(() => rm(work, { recursive: true, force: true, maxRetries: 5 }));
  const project = path.join(work, 'project');
  const bin = path.join(work, 'bin');
  const bare = path.join(work, 'wiki.git');
  const forkDir = path.join(work, 'fork.git');
  const repo = 'team/wiki';
  const fork = 'demo/fork';
  const env = {
    PATH: bin + path.delimiter + process.env.PATH,
    GIT_CONFIG_GLOBAL: path.join(work, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GH_STATE: path.join(work, 'host.json'),
    GH_BARE: bare,
    SUPERWIKI_TEST_REPO: repo,
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]]);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, prior] of previous) {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    }
  });
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/member-gh.mjs', import.meta.url));
  const save = (host) => writeFile(env.GH_STATE, JSON.stringify(host));
  const load = async () => JSON.parse(await readFile(env.GH_STATE, 'utf8'));
  await save({ pulls: {}, labels: [], fork, forkDir, failPrView: true });
  for (const [slug, remote] of [
    [repo, bare],
    [fork, forkDir],
  ]) {
    await git(work, ['init', '-q', '--bare', '-b', 'main', remote]);
    await git(work, [
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + remote + '.insteadOf',
      'https://github.com/' + slug + '.git',
    ]);
  }
  await git(work, ['init', '-q', '-b', 'main', project]);
  await mkdir(path.join(project, 'shop'));
  await writeFile(path.join(project, 'format.md'), '# 格式');
  await writeFile(path.join(project, 'shop/PROJECT.md'), '# 商城');
  await git(project, ['add', 'format.md', 'shop']);
  await git(project, [
    '-c',
    'user.name=Demo',
    '-c',
    'user.email=demo@example.invalid',
    'commit',
    '-qm',
    '初始版本',
  ]);
  await git(project, ['push', bare, 'main']);
  await mkdir(path.join(project, '.superwiki'));
  await writeFile(
    path.join(project, '.superwiki/config.json'),
    JSON.stringify({ repo, projectId: 'shop', memberLogin: 'demo' }),
  );
  const base = (await sync(project)).commit;
  const file = 'shop/unpublished.md';
  const edit = async (text) =>
    changeWikiFile(project, (await wikiEditor(project)).revision, { kind: 'save', path: file, text });
  const publish = (state, target = repo) => publishWikiEdit(project, state.revision, '发布首页', target);
  const draft = await edit('# 尚未发布');
  const preserved = async () => {
    assert.equal((await wikiEditor(project)).revision, draft.revision);
    assert.equal((await wikiFile(project, draft.revision, file)).text, '# 尚未发布');
  };
  await t.test('同一轮 Agent 创建和回复按发送的文本去重，项目不匹配时拒绝写入', async (t) => {
    const { agentIssues } = await import('../../packages/core/dist/index.js');
    const before = await load();
    t.after(() => save(before));
    const turn = agentIssues(project, repo, 'shop', 'order-query');
    await save({ ...before, loseIssueResponse: true, loseCommentResponse: true });
    const url = await turn.create(' 订单如何核对？ ', '请说明核对步骤。\n');
    const retry = agentIssues(project, repo, 'shop', 'order-query');
    assert.equal(await retry.create('订单如何核对？', '请说明核对步骤。'), url);
    const [issue] = (await load()).issues;
    const comments = await Promise.all([
      turn.comment(issue.number, '请检查地址。\n'),
      retry.comment(issue.number, '请检查地址。'),
    ]);
    assert.equal(comments[0], comments[1]);
    assert.equal(comments[0], issue.url);
    const other = agentIssues(project, repo, 'other', 'order-query');
    await assert.rejects(other.create('另一个项目', '不应发布'), /项目绑定已变更/);
    const { issues } = await load();
    assert.equal(issues.length, 1);
    assert.equal(issues[0].comments.length, 1);
  });
  const firstAccount = await load();
  await save({ ...firstAccount, login: 'wrong-account' });
  await assert.rejects(publish(draft), /账号与项目成员/);
  await preserved();
  await save(firstAccount);
  await assert.rejects(publish(draft), /无法获取 PR 详情/);
  await preserved();
  const host = await load();
  host.failPrView = false;
  const [branch, pr] = Object.entries(host.pulls)[0];
  const ref = 'refs/heads/' + branch;
  const oid = await git(bare, ['rev-parse', ref]);
  for (const [patch, reason] of [
    [{ state: 'CLOSED' }, /已关闭且未合并/],
    [{ baseRefName: 'other' }, /无法核对/],
    [{ headRepositoryOwner: { login: 'other' } }, /无法核对/],
    [{ url: 'https://github.com/other/wiki/pull/1' }, /未能确认 PR 地址/],
    [{ headRefOid: base }, /来源分支已变化/],
  ]) {
    await save({ ...host, pulls: { [branch]: { ...pr, ...patch } } });
    await assert.rejects(publish(draft), reason);
    await preserved();
  }
  await save(host);
  const replacement = await commitGitTree(bare, {
    tree: await git(bare, ['rev-parse', base + '^{tree}']),
    parent: base,
    title: '另一个编辑者移除了新稿',
    login: 'other',
  });
  await git(bare, ['update-ref', ref, replacement, oid]);
  await assert.rejects(publish(draft), /文件差异与预览不一致/);
  await preserved();
  await git(bare, ['update-ref', ref, oid, replacement]);
  const confirmed = await publish(draft);
  assert.equal(confirmed.url, pr.url);
  assert.equal((await wikiEditor(project)).changes, 0);
  assert.equal((await publish(draft)).url, pr.url);
  const forkDraft = await edit('# Fork 改动');
  await assert.rejects(publish(draft, fork), /无法核对/);
  await save({ ...host, pulls: { [branch]: { ...pr, state: 'CLOSED' } } });
  await assert.rejects(publish(draft), /已关闭且未合并/);
  assert.equal((await wikiEditor(project)).revision, forkDraft.revision);
  await save({ ...host, loseCreateResponse: true });
  const fromFork = await publish(forkDraft, fork);
  assert.equal(await git(forkDir, ['show', fromFork.branch + ':' + file]), '# Fork 改动');
  assert.equal((await publish(forkDraft, fork)).url, fromFork.url);
  await assert.rejects(publish(forkDraft), /无法核对/);

  await save({ ...(await load()), failPrView: true });
  const mergedDraft = await edit('# 已合并的版本');
  await assert.rejects(publish(mergedDraft), /无法获取 PR 详情/);
  const mergedHost = await load();
  const merged = Object.values(mergedHost.pulls).at(-1);
  merged.headRefOid = await git(bare, ['rev-parse', merged.headRefName]);
  merged.state = 'MERGED';
  await git(bare, ['update-ref', 'refs/heads/main', merged.headRefOid, base]);
  await git(bare, ['update-ref', '-d', 'refs/heads/' + merged.headRefName, merged.headRefOid]);
  await save({ ...mergedHost, failPrView: false });
  assert.equal((await publish(mergedDraft)).url, merged.url);
  assert.equal((await wikiEditor(project)).changes, 0);
  assert.equal(Object.keys((await load()).pulls).length, 3);

  await t.test('分享在远端查询阶段中断时，纯本地稿件仍可离线编辑', async () => {
    const { saveDraft, preview, publish } = await import('../../packages/core/dist/index.js');
    const entry = await saveDraft(project, 'offline-note', '# 原稿');
    const v = await preview(project, entry.file);
    await rename(bare, bare + '.offline');
    try {
      await assert.rejects(publish(v), /ls-remote|repository|仓库|Git/i);
      assert.equal((await saveDraft(project, entry.file, '# 新稿', entry.body)).body, '# 新稿');
    } finally {
      await rename(bare + '.offline', bare);
    }
  });

  await t.test('中断分享保护分支和原稿，只续办完整匹配且目标未变的投稿', async () => {
    const { saveDraft, preview, publish, trashDraft, writeGitTree, listDrafts, snapshotState, binding } =
      await import('../../packages/core/dist/index.js');
    const entry = await saveDraft(project, 'fixture-note', '# 稿件');
    const v = await preview(project, entry.file);
    await save({ ...(await load()), failNextCreate: true });
    await assert.rejects(publish(v), /PR 暂时无法创建/);
    await assert.rejects(trashDraft(project, entry.file, entry.body, assert.fail), /已有远端投稿/);
    await assert.rejects(saveDraft(project, entry.file, '延迟保存', entry.body), /已有远端投稿/);
    assert.equal(await readFile(entry.file, 'utf8'), entry.body);
    const branch = 'submissions/demo/shop/fixture-note';
    const ref = 'refs/heads/' + branch;
    const original = await git(bare, ['rev-parse', branch]);
    const commit = async (parent, path, body) =>
      commitGitTree(bare, {
        parent,
        tree: await writeGitTree(bare, parent, [{ path, body, mode: '100644' }]),
        title: 'fixture',
        login: 'demo',
      });
    const extra = await commit('main', 'other/unexpected.md', 'other');
    const head = await commit(extra, v.pr.path, entry.body);
    await git(bare, ['update-ref', ref, head, original]);
    await assert.rejects(publish(v), /未预览的提交/);
    assert.equal(await git(bare, ['rev-parse', branch]), head);
    await git(bare, ['update-ref', ref, original, head]);
    const main = await git(bare, ['rev-parse', 'main']);
    await git(bare, ['update-ref', 'refs/heads/main', await commit(main, 'other/note.md', 'advance'), main]);
    await save({ ...(await load()), loseCreateResponse: true });
    const recovered = await publish(v);
    assert.equal(recovered.branch, branch);
    assert.equal(await git(bare, ['rev-parse', branch]), original);
    await assert.rejects(saveDraft(project, entry.file, '延迟保存', entry.body), /已分享/);
    const config = path.join(project, '.superwiki/config.json');
    const previous = await readFile(config, 'utf8');
    const revision = (await wikiEditor(project)).revision;
    try {
      await writeFile(config, JSON.stringify({ ...JSON.parse(previous), repo: 'Team/Wiki' }));
      assert.equal((await snapshotState(await binding(project))).commit, base);
      assert.equal((await wikiEditor(project)).revision, revision);
      assert.equal(
        (await listDrafts(project)).some((d) => d.file === entry.file),
        false,
      );
      assert.equal((await publish(v)).url, recovered.url);
      await assert.rejects(saveDraft(project, entry.file, '延迟保存', entry.body), /已分享/);
    } finally {
      await writeFile(config, previous);
    }
    const host = await load();
    host.pulls[branch].baseRefName = 'release';
    await save(host);
    await rm(path.join(project, '.superwiki/projects/team/wiki/shop/state/submissions/fixture-note.json'));
    await assert.rejects(publish(v), /目标不是默认分支/);
    assert.equal(await readFile(entry.file, 'utf8'), entry.body);
  });

  await t.test('跨项目提交复用同一份已校验缓存，附件按原字节保存，非法文本不作为知识返回', async () => {
    const { listKnowledge, writeGitTree } = await import('../../packages/core/dist/index.js');
    async function push(edits) {
      const parent = await git(bare, ['rev-parse', 'main']);
      const tree = await writeGitTree(bare, parent, edits);
      const head = await commitGitTree(bare, { parent, tree, title: '更新测试知识', login: 'demo' });
      await git(bare, ['update-ref', 'refs/heads/main', head, parent]);
      return head;
    }
    const data = Buffer.alloc(4 * 1024 * 1024 + 1, 123);
    await push([
      { path: 'shop/data.bin', mode: '100644', body: data },
      { path: 'shop/invalid.md', mode: '100644', body: Buffer.from([0xff, 0x41]) },
    ]);
    const first = await sync(project);
    assert.deepEqual(await readFile(path.join(first.root, 'data.bin')), data);
    const next = await push([{ path: 'other/new.md', mode: '100644', body: '# Other' }]);
    const { snapshot, entries, omitted } = await listKnowledge(project, '', true);
    assert.equal(snapshot.commit, next);
    assert.equal(snapshot.root, first.root);
    assert.equal(
      entries.some((entry) => entry.path === 'invalid.md'),
      false,
    );
    assert.deepEqual(omitted, ['invalid.md']);
    await writeFile(path.join(first.root, 'data.bin'), '损坏');
    const repaired = await listKnowledge(project);
    assert.deepEqual(await readFile(path.join(repaired.snapshot.root, 'data.bin')), data);
    assert.equal(repaired.snapshot.commit, next);
    assert.equal((await listKnowledge(project)).snapshot.root, repaired.snapshot.root);
  });
});
