import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { launchDesktop } from './desktop-demo.mjs';

const run = promisify(execFile);
const source = fileURLToPath(new URL('../../', import.meta.url));

test(
  '实际 Electron 接入、Markdown 浏览、草稿外部变更保护，以及退出时自动保存',
  { timeout: 100_000 },
  async (t) => {
    const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-window-')));
    let currentApp;
    let curatorPid;
    t.after(async () => {
      if (currentApp) await currentApp.close().catch(() => {});
      if (curatorPid) {
        try {
          process.kill(curatorPid, 'SIGTERM');
        } catch (err) {
          if (err.code !== 'ESRCH') throw err;
        }
        for (let i = 0; i < 60; i++) {
          try {
            process.kill(curatorPid, 0);
          } catch {
            break;
          }
          await delay(100);
        }
      }
      await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    });
    const project = path.join(temp, 'client');
    const gitdir = path.join(temp, 'wiki.git');
    const bin = path.join(temp, 'bin');
    await Promise.all([mkdir(project), mkdir(bin)]);
    const fakeGh = path.join(bin, 'gh');
    const fallback = path.join(bin, 'gh-fixture');
    await copyFile(path.join(source, 'tests/integration/fixtures/member-gh.mjs'), fallback);
    await chmod(fallback, 0o755);
    await writeFile(
      fakeGh,
      '#!/bin/sh\nif [ "$1 $2" = "issue list" ]; then echo \'[]\'; else exec "$(dirname "$0")/gh-fixture" "$@"; fi\n',
      { mode: 0o755 }
    );
    const repo = 'example/team-wiki';
    const data = path.join(temp, 'profile');
    const env = {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      SUPERWIKI_CURATOR_HOME: path.join(temp, 'curator'),
      SUPERWIKI_CURATOR_INTERVAL_MS: '1000',
      GH_STATE: path.join(temp, 'github.json'),
      GH_BARE: gitdir,
      SUPERWIKI_TEST_REPO: repo,
      GIT_CONFIG_GLOBAL: path.join(temp, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1'
    };
    await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [] }));
    const git = (...args) => run('git', args, { env, cwd: project });
    await git('init', '-q', '-b', 'main');
    await git('init', '-q', '--bare', '-b', 'main', gitdir);
    await git(
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + gitdir + '.insteadOf',
      'https://github.com/' + repo + '.git'
    );
    await run(process.execPath, [path.join(source, 'apps/cli/dist/cli.js'), 'init', repo], {
      env,
      cwd: project
    });

    const { app, page } = await launchDesktop({
      env,
      data,
      executable: process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE
    });
    currentApp = app;
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: /^加入已有知识库/ }).click();
    await page.getByLabel('团队知识库地址').fill(repo);
    await page.getByRole('textbox', { name: '本地代码项目' }).fill(project);
    await button('加入并同步').click();
    await page.getByRole('heading', { name: '团队知识', level: 1, exact: true }).waitFor();
    await ready();
    await page.locator('article.markdown a').first().click();
    assert.notEqual(await page.locator('.detail .source').innerText(), 'index.md');
    await page.getByRole('searchbox').fill('没有这一项-zzzz');
    await page.getByText('没有匹配的条目').waitFor();
    await page.getByRole('searchbox').fill('项目规则');
    assert.equal(await page.locator('.detail .source').innerText(), 'project/rules.md');
    await page.getByRole('searchbox').fill('');

    await button('管理员').click();
    await ready();
    await button('启动本机 Curator').click();
    await ready();
    await page.getByText('正在运行', { exact: true }).waitFor();
    const status = await page.evaluate((repo) => window.superwiki.status(repo), repo);
    assert.ok(status.pid);
    curatorPid = status.pid;

    const draft = path.join(project, '.superwiki', 'drafts', 'sample.md');
    const original = '# 实验草稿\n\n本机确认的内容。\n';
    await writeFile(draft, original);
    await button('草稿箱').click();
    await ready();
    const editor = page.getByRole('textbox', { name: '草稿正文' });
    await editor.fill(original + '\n第一份编辑。\n');
    await button('预览分享').click();
    await page.getByRole('dialog').waitFor();
    const preview = await page.getByTestId('preview-body').textContent();
    assert.equal(preview, await readFile(draft, 'utf8'));
    const external = '# 另一位编辑者的更新\n\n这是其他进程改过的正文。\n';
    await writeFile(draft, external);
    await button('确认分享并提交 PR').click();
    await ready();
    assert.match(await page.getByRole('dialog').getByRole('alert').innerText(), /预览|变更|变化/);
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
    await button('继续编辑').click();
    await button('刷新').click();
    await ready();
    assert.equal(await editor.inputValue(), external);
    // When a writer races the editor, the recover action preserves the typed copy.
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (text) => {
        globalThis.desktopTestClipboard = text;
      };
    });
    const diskVersion = external + '外部编辑。\n';
    await writeFile(draft, diskVersion);
    const localVersion = external + '尚未保存的输入。\n';
    await editor.fill(localVersion);
    await button('复制我的编辑并载入磁盘版本').click();
    await ready();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), localVersion);
    assert.equal(await editor.inputValue(), diskVersion);
    const last = diskVersion + '关闭前最后一次编辑。\n';
    await editor.fill(last);
    const closed = app.waitForEvent('close', { timeout: 10_000 });
    await app.evaluate(({ BrowserWindow }) => {
      setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    });
    await closed;
    currentApp = null;
    assert.equal(await readFile(draft, 'utf8'), last);
    assert.doesNotThrow(() => process.kill(curatorPid, 0), '窗口关闭后 Curator 仍独立运行');
  }
);
