import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, fork } from 'node:child_process';
import { installGh } from './fixtures/install-gh.mjs';
import { sourceState, publishSkill, updateBranch } from '../../assets/review-skill/scripts/hub-git.mjs';
import { reviewProtocol } from '../../assets/review-skill/src/review-layout.mjs';

test('检视引擎首次运行缺少 pnpm 时说明恢复步骤', { skip: process.platform === 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'superwiki-review-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'runs', 'first');
  await mkdir(dir, { recursive: true });
  const job = join(dir, 'job.json');
  await writeFile(job, JSON.stringify({ phase: 'running' }));
  const entry = new URL('../../apps/cli/dist/assets/review-skill/job.mjs', import.meta.url);
  const child = fork(entry, ['generate', dir], {
    env: { ...process.env, PATH: root },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const done = once(child, 'exit');
  child.send(true);
  assert.equal((await done)[0], 1);
  const state = JSON.parse(await readFile(job, 'utf8'));
  assert.equal(state.phase, 'failed');
  assert.match(state.error, /pnpm.*安装.*PATH/);
});

test('检视主仓优先选 upstream、origin，其次识别唯一远端，拒绝歧义', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'superwiki-review-remote-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await installGh(
    root,
    `const slug = process.argv[3].slice('repos/'.length);
     console.log(JSON.stringify({ full_name: slug, fork: slug === 'alice/code', parent: { full_name: 'team/code' } }));`,
  );
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  async function enable(remotes, viaFork) {
    const cwd = await mkdtemp(join(root, 'project-'));
    const env = {
      ...process.env,
      PATH: root + delimiter + process.env.PATH,
      GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_ALLOW_PROTOCOL: 'file',
      SUPERWIKI_CURATOR_HOME: join(cwd, 'curator'),
      SUPERWIKI_REVIEW_HOME: join(cwd, 'review'),
    };
    const run = (file, ...args) => execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' });
    run('git', 'init', '-q');
    await mkdir(join(cwd, '.superwiki'));
    await writeFile(
      join(cwd, '.superwiki/config.json'),
      JSON.stringify({ repo: 'team/wiki', projectId: 'storefront', memberLogin: 'alice' }),
    );
    for (const [name, slug] of Object.entries(remotes))
      run('git', 'remote', 'add', name, 'git@github.com:' + slug + '.git');
    const command = (...args) => JSON.parse(run(process.execPath, cli, 'review-skill', ...args, '--json'));
    const flags = viaFork ? ['--via-fork', viaFork] : [];
    const { target } = command('enable', ...flags);
    if (viaFork === 'off') assert.throws(() => command('generate'), /无法向项目主仓推送/);
    if (viaFork === 'on') {
      const config = JSON.parse(
        await readFile(join(env.SUPERWIKI_CURATOR_HOME, 'team/wiki/storefront/config.json'), 'utf8'),
      );
      assert.equal(config.reviewSkillViaFork, true);
    }
    return target;
  }
  const custom = { personal: 'alice/code' };
  assert.equal(await enable(custom), 'team/code');
  assert.equal(await enable(custom, 'off'), 'team/code');
  assert.equal(await enable(custom, 'on'), 'team/code');
  await assert.rejects(enable(custom, 'unknown'), /--via-fork/);
  assert.equal(await enable({ ...custom, origin: 'org/main' }), 'org/main');
  assert.equal(await enable({ ...custom, origin: 'org/main', upstream: 'org/upstream' }), 'org/upstream');
  await assert.rejects(enable({ ...custom, mirror: 'org/mirror' }), /无法识别项目主仓/);
  await assert.rejects(enable({}), /无法识别项目主仓/);
  await assert.rejects(enable({ personal: 'team/wiki' }), /当前检出指向团队 Wiki/);
});

test('fork 发布只更新个人分支，忽略主仓同名 PR，恢复已推送的候选', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'superwiki-fork-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  // Limit both Git and the GitHub substitute to repositories inside this fixture.
  const env = {
    GIT_CONFIG_GLOBAL: join(root, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GH_PATH: join(root, process.platform === 'win32' ? 'gh.exe' : 'gh'),
    SUPERWIKI_TEST_REMOTE_DIR: root,
  };
  const original = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(original))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  await installGh(root, new URL('./fixtures/review-skill-fork-gh.mjs', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const upstream = 'team/code';
  const fork = 'alice/renamed';
  for (const [slug, path] of [
    [upstream, 'main.git'],
    [fork, 'fork.git'],
  ]) {
    git('init', '--quiet', '--bare', path);
    git(
      'config',
      '--global',
      'url.' + join(root, path).replaceAll('\\', '/') + '.insteadOf',
      'https://github.com/' + slug + '.git',
    );
  }
  git('init', '--quiet', '-b', 'main', 'seed');
  await mkdir(join(root, 'seed/.github/review/skill'), { recursive: true });
  await writeFile(join(root, 'seed/AGENTS.md'), 'Review rules');
  await writeFile(join(root, 'seed/.github/review/skill/SKILL.md'), '# Review\n');
  await writeFile(join(root, 'seed/.github/review/context-routes.json'), '[]');
  git('-C', 'seed', 'add', '.');
  git('-C', 'seed', '-c', 'user.name=Team', '-c', 'user.email=team@example.invalid', 'commit', '-qm', 'seed');
  git('-C', 'seed', 'push', '../main.git', 'main', 'main:refs/heads/' + updateBranch);
  const state = () => sourceState(root, upstream, fork);
  const initial = await state();
  const parent = initial.trustedSha;
  assert.equal(initial.pr, undefined);
  assert.equal(initial.oldBranch, '');
  const plan = {
    id: 'experiment',
    target: upstream,
    headRepository: fork,
    reviewProtocol,
    trustedSha: parent,
    parent,
    base: 'main',
    oldBranch: '',
    prNumber: null,
  };
  const files = [
    {
      path: 'SKILL.md',
      base64: Buffer.from('# Review\n\n## Team review knowledge\n\nReview experience.\n').toString('base64'),
    },
  ];
  const publish = (source, receipt = plan) => publishSkill(source, files, plan.id, 'Body', root, receipt);
  await assert.rejects(
    publish(initial, { ...plan, headRepository: upstream }),
    /different publication repository/,
  );
  const primary = await sourceState(root, upstream);
  await assert.rejects(
    publish(primary, { ...plan, headRepository: upstream, oldBranch: primary.oldBranch }),
    /同名分支/,
  );
  const advance = (name) => {
    git('-C', 'seed', 'add', name);
    git('-C', 'seed', '-c', 'user.name=Team', '-c', 'user.email=team@example.invalid', 'commit', '-qm', name);
    git('-C', 'seed', 'push', '../main.git', 'main');
    return git('-C', 'seed', 'rev-parse', 'HEAD');
  };
  await writeFile(join(root, 'seed/unrelated.md'), 'unrelated');
  const next = advance('unrelated.md');
  await writeFile(join(root, 'fail-once'), '');
  await assert.rejects(publish(initial), /Command failed/);
  const pushed = git('--git-dir=fork.git', 'rev-parse', updateBranch);
  assert.equal(git('--git-dir=fork.git', 'rev-parse', pushed + '^'), next);
  await writeFile(join(root, 'seed/unrelated.md'), 'advance again');
  const latest = advance('unrelated.md');
  const result = await publish(await state());
  assert.equal(result.head, pushed);
  assert.equal(result.url, 'https://github.com/team/code/pull/2');
  const after = await state();
  assert.equal(after.parent, pushed);
  assert.equal(after.pr.number, 2);
  assert.equal(git('--git-dir=main.git', 'rev-parse', updateBranch), parent);
  assert.equal(git('--git-dir=main.git', 'rev-parse', 'main'), latest);
  await writeFile(join(root, 'seed/AGENTS.md'), 'changed review input');
  advance('AGENTS.md');
  await assert.rejects(publish(await state()), /Trusted review inputs changed/);
});
