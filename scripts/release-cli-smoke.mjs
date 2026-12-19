import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { desktopFixture } from '../tests/e2e/desktop-fixture.mjs';

test('从已安装的 CLI 压缩包初始化并接入临时 Wiki', async (t) => {
  const { project, env, repo } = await desktopFixture(t);
  const executable = process.env.SUPERWIKI_TEST_CLI;
  assert.ok(executable && path.isAbsolute(executable), '请指定已安装的 CLI 绝对路径');
  const run = promisify(execFile);
  const windowsShim = process.platform === 'win32' && path.extname(executable).toLowerCase() === '.cmd';
  const installed = windowsShim
    ? path.join(path.dirname(executable), 'node_modules/superwiki')
    : path.resolve(await realpath(executable), '../..');
  const readme = await readFile(path.join(installed, 'README.md'), 'utf8');
  const images = [...readme.matchAll(/<img src="([^"]+)"|!\[[^\]]*\]\(([^)]+)\)/g)];
  assert.ok(images.some(([, src]) => src?.endsWith('superwiki-dock.png')));
  for (const [, src, markdown] of images) {
    const file = src ?? markdown;
    assert.ok(file.startsWith('dist/assets/readme/'), file);
    assert.ok((await readFile(path.join(installed, file))).length, file);
  }
  const call = async (...args) => {
    if (!windowsShim) return (await run(executable, args, { cwd: project, env })).stdout.trim();
    // npm's Windows launcher runs under cmd.exe. Keep paths and test arguments out of the command text.
    const shimEnv = { ...env };
    const placeholders = args.map((arg, index) => {
      const key = `SUPERWIKI_SMOKE_ARG_${index}`;
      shimEnv[key] = arg;
      return `"%${key}%"`;
    });
    const command = '""%SUPERWIKI_TEST_CLI%" ' + placeholders.join(' ') + '"';
    const result = await run(process.env.ComSpec ?? 'cmd.exe', ['/d', '/v:off', '/s', '/c', command], {
      cwd: project,
      env: shimEnv,
      windowsVerbatimArguments: true,
    });
    return result.stdout.trim();
  };
  assert.equal('v' + (await call('--version')), process.env.GITHUB_REF_NAME);
  await call('wiki', 'init', repo, '--json');
  await call('wiki', 'add-project', repo, '--project-id', 'storefront', '--json');
  await call('wiki', 'add-project', repo, '--project-id', 'merchant-console', '--json');
  const projects = JSON.parse(await call('wiki', 'projects', repo, '--json'));
  assert.deepEqual(
    projects.map((p) => p.id),
    ['merchant-console', 'storefront'],
  );
  const result = JSON.parse(
    await call('project', 'join', repo, '--project-id', 'merchant-console', '--json'),
  );
  assert.equal(result.projectId, 'merchant-console');
  assert.equal(result.repo, repo);
  assert.equal(result.memberLogin, 'demo');
  assert.ok((await readFile(result.skillPath, 'utf8')).length);
  assert.ok((await readFile(path.join(result.snapshot.root, 'PROJECT.md'), 'utf8')).length);
});
