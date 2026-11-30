import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { installGh } from './fixtures/install-gh.mjs';
import { sourceState, publishSkill, updateBranch } from '../../assets/review-skill/scripts/hub-git.mjs';
import { reviewProtocol } from '../../assets/review-skill/src/review-layout.mjs';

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
  await writeFile(join(root, 'fail-once'), '');
  await assert.rejects(publish(initial), /Command failed/);
  const pushed = git('--git-dir=fork.git', 'rev-parse', updateBranch);
  assert.equal(git('--git-dir=fork.git', 'rev-parse', pushed + '^'), parent);
  const result = await publish(await state());
  assert.equal(result.head, pushed);
  assert.equal(result.url, 'https://github.com/team/code/pull/2');
  const after = await state();
  assert.equal(after.parent, pushed);
  assert.equal(after.pr.number, 2);
  assert.equal(git('--git-dir=main.git', 'rev-parse', updateBranch), parent);
  assert.equal(git('--git-dir=main.git', 'rev-parse', 'main'), parent);
});
