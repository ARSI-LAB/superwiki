import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { compileWindowsFixture } from '../integration/fixtures/install-gh.mjs';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test(
  'Windows 个人助手显示 CLI 参数错误，并能关闭卡在整理中的 CLI',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const fixture = await desktopFixture(t);
    await prepareWorkspace(fixture);
    const state = path.join(fixture.temp, 'codex-state');
    fixture.env.SUPERWIKI_TEST_CODEX_STATE = state;
    fixture.env.CODEX_HOME = path.join(fixture.temp, 'codex-home');
    const bin = path.join(fixture.temp, 'bin');
    const entry = path.join(bin, 'node_modules/@openai/codex/bin');
    const arch = process.arch;
    const platformPackage = path.join(entry, '..', 'node_modules', '@openai', 'codex-win32-' + arch);
    const target = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
    const native = path.join(platformPackage, 'vendor', target, 'bin', 'codex.exe');
    await mkdir(path.dirname(native), { recursive: true });
    await writeFile(path.join(platformPackage, 'package.json'), '{}');
    await mkdir(entry, { recursive: true });
    await writeFile(path.join(bin, 'codex.cmd'), '');
    // The Windows npm launcher spawns the native binary with inherited stdio.
    await writeFile(
      path.join(entry, 'codex.js'),
      `require('node:child_process').spawn(${JSON.stringify(native)}, process.argv.slice(2), { stdio: 'inherit' }).on('exit', code => process.exit(code));`,
    );
    compileWindowsFixture(native, new URL('./fixtures/AssistantCodex.cs', import.meta.url));
    const { page } = await fixture.openProfile(fixture.data);
    const button = (name) => page.getByRole('button', { name, exact: true });
    await button('个人助手').click();
    try {
      await button('开启个人助手').click();
      await button('关闭个人助手').waitFor({ timeout: 20000 });
      await button('立即整理').click();
      const error = page
        .getByRole('region', { name: '本地 Dreaming' })
        .locator('details.assistant-task-error');
      await error.locator('summary').click({ timeout: 15000 });
      assert.match(await error.innerText(), /unexpected argument '--output-schema'/);

      await writeFile(state + '.hold', '');
      await button('立即整理').click();
      await button('整理中…').waitFor();
      // Wait for the native CLI itself before requesting cancellation.
      const deadline = Date.now() + 15000;
      while (!existsSync(state + '.pid')) {
        assert.ok(Date.now() < deadline, 'Codex 未进入整理任务');
        await delay(100);
      }
      const pid = Number(await readFile(state + '.pid', 'utf8'));
      assert.ok(Number.isInteger(pid) && pid > 0);
      await button('关闭个人助手').click();
      await button('开启个人助手').waitFor({ timeout: 20000 });
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert.equal(existsSync(state + '.visible'), false, '后台 CLI 显示了控制台窗口');
    } finally {
      await rm(state + '.hold', { force: true });
      await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
    }
  },
);
