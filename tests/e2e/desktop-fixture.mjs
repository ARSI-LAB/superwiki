import { installGh } from '../integration/fixtures/install-gh.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const run = promisify(execFile);

export async function desktopFixture(t, { interactive = false } = {}) {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-window-')));
  const openApps = new Set();
  t.after(async () => {
    for (const app of openApps) {
      await app
        .evaluate(({ BrowserWindow }) => {
          for (const window of BrowserWindow.getAllWindows()) window.destroy();
        })
        .catch(() => {});
      await app.close().catch(() => {});
    }
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const project = path.join(temp, 'client');
  const gitdir = path.join(temp, 'wiki.git');
  const bin = path.join(temp, 'bin');
  await Promise.all([mkdir(project), mkdir(bin)]);
  await installGh(bin, new URL('../integration/fixtures/desktop-gh.mjs', import.meta.url));
  const repo = 'example/team-wiki';
  const data = path.join(temp, 'profile');
  const env = {
    ...process.env,
    CODEX_HOME: path.join(temp, 'codex-home'),
    SUPERWIKI_TEST_BACKGROUND:
      process.env.SUPERWIKI_TEST_BACKGROUND ??
      (interactive && process.env.GITHUB_ACTIONS === 'true' ? '0' : '1'),
    PATH: bin + path.delimiter + process.env.PATH,
    SUPERWIKI_MEMBER_HOME: path.join(temp, 'assistants'),
    SUPERWIKI_REVIEW_HOME: path.join(temp, 'review-skill'),
    SUPERWIKI_CURATOR_HOME: path.join(temp, 'curator'),
    GH_STATE: path.join(temp, 'github.json'),
    GH_BARE: gitdir,
    SUPERWIKI_TEST_REPO: repo,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_GLOBAL: path.join(temp, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
  };
  await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [] }));
  const git = (...args) => run('git', args, { env, cwd: project });
  const executable = process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE;
  const cli = executable
    ? path.resolve(
        path.dirname(executable),
        process.platform === 'darwin' ? '../Resources' : 'resources',
        'cli/dist/cli.js',
      )
    : fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const callCli = (...args) => run(process.execPath, [cli, ...args, '--json'], { cwd: project, env });
  await git('init', '-q', '-b', 'main');
  await git('init', '-q', '--bare', '-b', 'main', gitdir);
  await git(
    'config',
    '--file',
    env.GIT_CONFIG_GLOBAL,
    'url.' + gitdir + '.insteadOf',
    'https://github.com/' + repo + '.git',
  );
  async function openProfile(profile) {
    const { launchDesktop } = await import('./launch-desktop.mjs');
    const session = await launchDesktop({
      env,
      data: profile,
      executable: process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE,
    });
    openApps.add(session.app);
    session.app.once('close', () => openApps.delete(session.app));
    if (env.SUPERWIKI_TEST_BACKGROUND === '1') {
      const state = await session.app.evaluate(({ app, BrowserWindow }) => {
        app.emit('second-instance');
        const [window] = BrowserWindow.getAllWindows();
        return { visible: window.isVisible(), focused: window.isFocused() };
      });
      assert.deepEqual(state, { visible: false, focused: false });
    }
    return session;
  }
  return { temp, env, repo, project, gitdir, git, callCli, data, openProfile, openApps };
}

export async function prepareWorkspace(fixture, { join = true, notified = [] } = {}) {
  const { repo, project, data, callCli } = fixture;
  const executable = process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE;
  const { stdout } = await callCli('wiki', 'init', repo);
  await callCli('wiki', 'add-project', repo, '--project-id', 'storefront');
  const team = JSON.parse(stdout);
  if (executable) {
    await fixture.git('--git-dir', fixture.gitdir, 'cat-file', '-e', 'HEAD:templates/member/index.md');
  }
  if (!join) return team;
  await callCli('project', 'join', repo, '--project-id', 'storefront');
  await mkdir(data, { recursive: true });
  await writeFile(
    path.join(data, 'project-workspaces.json'),
    JSON.stringify({
      version: 3,
      active: { repo, projectId: 'storefront', dir: project },
      teams: [{ repo, projectId: 'storefront', dirs: [project], notified }],
    }),
  );
  return team;
}
