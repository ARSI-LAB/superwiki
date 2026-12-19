import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { compileWindowsFixture } from '../integration/fixtures/install-gh.mjs';
import { collectorService, rollout } from '../integration/fixtures/collector-service.mjs';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test(
  'Windows 个人助手能重试会话采集、预览经验，并关闭卡在分享检查中的 CLI',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const fixture = await desktopFixture(t);
    await prepareWorkspace(fixture);
    const model = await collectorService(t);
    Object.assign(fixture.env, model.env);
    await rollout(path.join(fixture.env.CODEX_HOME, 'sessions', 'review.jsonl'), fixture.project);
    model.responses.push(503);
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
    await button('个人自动化').click();
    try {
      await page.getByRole('switch', { name: '自动整理经验' }).click();
      await button('个人自动化更多操作').waitFor({ timeout: 20000 });
      await page.evaluate(() => window.superwiki.requestAssistant('review'));
      const review = page.getByRole('region', { name: '从 Agent 会话整理经验' });
      const error = page.locator('details.automation-error');
      await error.locator('summary').click({ timeout: 15000 });
      assert.match(await error.innerText(), /503/);
      await page.evaluate(() => window.superwiki.requestAssistant('review'));
      await button('查看整理结果').click();
      const overview = page.getByRole('region', { name: '整理概览' });
      await overview.getByText(/已整理 1 份经验草稿/).waitFor();
      await review.getByRole('button', { expanded: false }).click();
      assert.equal(model.requests.length, 2);
      await button('查看待分享草稿').click();
      await button('预览分享').click();
      assert.match(
        await page.getByRole('dialog').getByRole('region', { name: '草稿内容' }).innerText(),
        /恢复前先核对检查点[\s\S]*fixture-thread/,
      );
      await button('继续编辑').click();
      await button('个人自动化').click();
      await review.getByRole('button', { expanded: false }).click();
      await page.getByLabel('整理后自动提交全部待分享内容').click();
      await button('确认开启自动提交').click();
      await page.waitForFunction(async () => (await window.superwiki.assistant()).config.autoShare);
      await page.evaluate(() => window.superwiki.requestAssistant('review'));
      await button('查看整理结果').click();
      const held = overview.getByRole('list', { name: '需要核对的草稿' }).getByRole('listitem');
      await held.getByText('自动提交失败，请打开草稿重试', { exact: true }).waitFor();
      assert.equal(await held.count(), 1);
      await held.getByText('查看错误详情', { exact: true }).click();
      await held.getByText(/退出状态 2/).waitFor();
      await button('运行记录').click();
      const history = page.getByRole('region', { name: '任务运行历史' });
      await history.getByText('部分失败', { exact: true }).waitFor();

      await writeFile(state + '.hold', '');
      await page.evaluate(() => window.superwiki.requestAssistant('review'));
      // Wait for the native CLI itself before requesting cancellation.
      const deadline = Date.now() + 15000;
      while (!existsSync(state + '.pid')) {
        assert.ok(Date.now() < deadline, 'Codex 未进入整理任务');
        await delay(100);
      }
      const pid = Number(await readFile(state + '.pid', 'utf8'));
      assert.ok(Number.isInteger(pid) && pid > 0);
      await button('个人自动化更多操作').click();
      await button('关闭个人自动化').click();
      await button('开启个人自动化').waitFor({ timeout: 20000 });
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
      assert.equal(existsSync(state + '.visible'), false, '后台 CLI 显示了控制台窗口');
    } finally {
      await rm(state + '.hold', { force: true });
      await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
    }
  },
);
