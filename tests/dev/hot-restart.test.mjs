import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '../..');
const source = path.join(root, 'apps/desktop');
const { chromium } = createRequire(path.join(source, 'package.json'))('playwright-core');

test('开发窗口连续重启主进程后仍能渲染首页并调用 IPC', { timeout: 90000 }, async (t) => {
  // Keep the fixture and its linked workspace packages inside the same Vite workspace.
  const artifacts = path.join(root, 'artifacts');
  await mkdir(artifacts, { recursive: true });
  const temp = await mkdtemp(path.join(artifacts, 'superwiki-dev-'));
  const desktop = path.join(temp, 'apps/desktop');
  await mkdir(desktop, { recursive: true });
  for (const name of ['package.json', 'electron.vite.config.mts', 'src']) {
    await cp(path.join(source, name), path.join(desktop, name), { recursive: true });
  }
  for (const dir of ['apps/cli', 'packages']) {
    await symlink(path.join(root, dir), path.join(temp, dir), 'junction');
  }
  // pnpm's relative links on Windows are resolved from the junction used to enter
  // node_modules. Link each installed package directly to its physical directory.
  const manifest = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
  for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
    const target = path.join(desktop, 'node_modules', name);
    await mkdir(path.dirname(target), { recursive: true });
    await symlink(await realpath(path.join(source, 'node_modules', name)), target, 'junction');
  }
  const launcher = spawn(
    process.execPath,
    [path.join(source, 'node_modules/electron-vite/bin/electron-vite.js'), 'dev', '--watch'],
    {
      cwd: desktop,
      env: {
        ...process.env,
        SUPERWIKI_DESKTOP_DATA: path.join(temp, 'profile'),
        SUPERWIKI_TEST_BACKGROUND: '1',
        REMOTE_DEBUGGING_PORT: '0',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    },
  );
  const closed = once(launcher, 'close');
  const endpoints = createInterface({ input: launcher.stderr })[Symbol.asyncIterator]();
  let browser;
  t.after(async () => {
    // Stop the watcher first so closing a stale fixture cannot launch another Electron.
    if (launcher.exitCode === null && launcher.signalCode === null) launcher.kill();
    if (browser?.isConnected()) {
      await browser
        .contexts()[0]
        ?.pages()[0]
        ?.evaluate(() => {
          globalThis.superwiki.onClosing(async () => {});
          globalThis.close();
        })
        .catch(() => {});
      await browser.close();
    }
    await closed;
    await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const marker = path.join(desktop, 'src/main/restart-marker.ts');
  const entry = path.join(desktop, 'src/main/index.ts');
  for (let round = 0; round < 3; round++) {
    if (round) {
      const previousPage = browser.contexts()[0].pages()[0];
      if (round === 2) {
        // A preload rebuild can replace the document while its old close reply is in flight.
        await previousPage.evaluate(() => {
          globalThis.superwiki.onClosing(async () => {
            globalThis.document.documentElement.dataset.savingOnRestart = 'true';
            await new Promise(() => {});
          });
        });
      }
      await writeFile(marker, 'export default ' + round + ';\n');
      if (round === 1) await writeFile(entry, "\nimport './restart-marker.js';\n", { flag: 'a' });
      if (round === 2) {
        await previousPage.locator('html[data-saving-on-restart]').waitFor({ timeout: 8000 });
        const restarted = once(browser, 'disconnected');
        await writeFile(path.join(desktop, 'src/preload/index.ts'), '\n// Reload preload during restart.\n', {
          flag: 'a',
        });
        assert.ok(
          await Promise.race([restarted.then(() => true), delay(10000, false, { ref: false })]),
          'preload 刷新后旧主进程仍未退出',
        );
      }
      await browser.close();
    }
    let endpoint;
    const recent = [];
    while (!endpoint) {
      const { value: line, done } = await endpoints.next();
      if (done) break;
      recent.push(line);
      if (recent.length > 24) recent.shift();
      endpoint = /DevTools listening on (ws:\/\/\S+)/.exec(line)?.[1];
    }
    assert.ok(endpoint, '开发服务在窗口就绪前退出\n' + recent.join('\n'));
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent('page'));
    const problems = [];
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('response', (response) => {
      if (response.status() >= 400) problems.push(response.status() + ' ' + response.url());
    });
    try {
      await page.getByRole('button', { name: /选择本地目录/ }).waitFor();
    } catch (error) {
      const body = await page
        .locator('body')
        .innerText({ timeout: 2000 })
        .catch(() => '');
      throw new Error(
        [`第 ${round + 1} 次启动：${page.url()}`, body.slice(0, 800), ...problems.slice(-12)].join('\n'),
        {
          cause: error,
        },
      );
    }
    if (round === 0) {
      await writeFile(
        path.join(desktop, 'src/renderer/workbench.ts'),
        "\ndocument.documentElement.dataset.workbenchHot = 'ready';\n",
        { flag: 'a' },
      );
      await page.locator('html[data-workbench-hot="ready"]').waitFor();
      await page.getByRole('button', { name: /选择本地目录/ }).waitFor();
    }
    // A renderer reload can replace the document while the home IPC request is in flight.
    await page.waitForFunction(async () => (await globalThis.superwiki?.home())?.project === null);
  }
});
