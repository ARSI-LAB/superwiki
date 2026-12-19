import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('团队自动化首次读取失败时保留导航，原页重试恢复操作', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.ipc.handle('superwiki:status', () => {
      throw Error('团队状态暂时不可用');
    });
  });
  const navigation = page.getByRole('navigation', { name: '团队维护' });
  await navigation.getByRole('button', { name: '团队自动化', exact: true }).click();
  await page.getByRole('heading', { name: '团队自动化暂时无法打开' }).waitFor();
  await page.getByRole('alert').filter({ hasText: '团队状态暂时不可用' }).waitFor();
  assert.ok(await navigation.isVisible());
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.ipc.removeHandler('superwiki:status');
  });
  await page.getByRole('button', { name: '重试', exact: true }).press('Enter');
  await page.getByRole('region', { name: '改进代码审查规则' }).waitFor();
  assert.equal(await page.getByRole('heading', { name: '团队自动化暂时无法打开' }).count(), 0);
});

test('识别主仓时移除项目会中止旧会话的手动检查', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  await f.git('remote', 'add', 'origin', 'git@github.com:alice/code.git');
  const { page } = await f.openProfile(f.data);
  const gate = f.env.GH_STATE + '.hold-review-repo';
  await writeFile(gate, '1');
  const check = page
    .evaluate((repo) => window.superwiki.controlCurator(repo, 'scan', 'reviewSkill'), f.repo)
    .catch((error) => error.message);
  try {
    await t.waitFor(
      async () => assert.match(await readFile(f.env.GH_STATE + '.review-repo', 'utf8'), /repos\/alice\/code/),
      { timeout: 10000 },
    );
    await page.evaluate(() => window.superwiki.removeProject());
  } finally {
    await rm(gate, { force: true });
  }
  assert.match(await check, /当前项目已切换/);
});

test('团队检视自动保存触发配置，并从个人 fork 识别主仓', { timeout: 45000 }, async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const settingsDir = path.join(fixture.env.SUPERWIKI_CURATOR_HOME, fixture.repo, 'storefront');
  const settingsFile = path.join(settingsDir, 'config.json');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(settingsFile, JSON.stringify({ mode: 'poll', reviewEntries: [] }));
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const call = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, 'review-skill', ...args, '--json'], {
          cwd: fixture.project,
          env: fixture.env,
        })
      ).stdout,
    );
  assert.equal((await call('status')).enabled, false);
  await fixture.git('remote', 'add', 'origin', 'git@github.com:alice/code.git');
  const { app, page } = await fixture.openProfile(fixture.data);
  await page
    .getByRole('navigation', { name: '团队维护' })
    .getByRole('button', { name: '团队自动化', exact: true })
    .click();
  const card = page.getByRole('region', { name: '改进代码审查规则' });
  await card.getByRole('button', { expanded: false }).click();
  const settingsSaved = () => page.getByText('正在保存设置…', { exact: true }).waitFor({ state: 'hidden' });
  const config = () => page.evaluate((repo) => window.superwiki.status(repo), fixture.repo);
  assert.equal(await card.getByRole('textbox', { name: '目标代码仓库' }).count(), 0);
  assert.equal(await card.getByRole('radio', { name: '每天' }).isChecked(), true);
  assert.equal(await card.getByLabel('本机时间').inputValue(), '18:00');
  assert.equal(await card.getByRole('radio', { name: '主仓分支' }).isChecked(), true);
  assert.equal(await card.getByRole('button', { name: '保存检视设置' }).count(), 0);
  for (const size of [
    [760, 520],
    [1150, 800],
  ]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), size);
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme });
      const time = card.getByLabel('本机时间');
      await time.focus();
      assert.ok(await time.evaluate((el) => el.matches(':focus')));
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth));
    }
  }
  await card.getByRole('radio', { name: '我的 fork' }).check();
  await card.getByRole('radio', { name: '按间隔' }).check();
  const minutes = card.getByLabel('间隔（分钟）', { exact: false });
  await minutes.fill('0');
  await minutes.press('Enter');
  await card.getByRole('alert').getByText('请输入 1 到 10080 的整数分钟。').waitFor();
  await settingsSaved();
  assert.equal((await config()).config.tasks.reviewSkill.schedule.intervalMinutes, 1440);
  for (const action of [
    card.getByRole('button', { name: '运行一次' }),
    card.getByRole('switch'),
    page.getByRole('button', { name: '开启团队自动化' }),
  ]) {
    await action.click();
    assert.ok(await minutes.evaluate((input) => input === document.activeElement));
  }
  assert.equal((await config()).running, false);
  assert.equal(await card.getByRole('switch').isChecked(), false);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.ipc.handleOnce('superwiki:configureCurator', () => {
      throw Error('写入失败');
    });
  });
  await minutes.fill('90');
  await minutes.press('Enter');
  await page.getByRole('alert').filter({ hasText: '设置未保存' }).waitFor();
  assert.equal(await minutes.inputValue(), '1440');
  assert.ok(await card.getByRole('button', { name: '运行一次' }).isDisabled());
  assert.ok(await page.getByRole('button', { name: '开启团队自动化' }).isDisabled());
  await minutes.fill('120');
  await minutes.press('Enter');
  await settingsSaved();
  const cfg = await config();
  assert.deepEqual(cfg.config.tasks.reviewSkill.schedule, { mode: 'poll', intervalMinutes: 120 });
  assert.deepEqual(cfg.config.tasks.submission.schedule, { mode: 'poll', intervalMinutes: 3 });
  assert.equal(cfg.config.reviewSkillViaFork, true);
  assert.equal(Object.hasOwn(JSON.parse(await readFile(settingsFile, 'utf8')), 'reviewEntries'), false);
  await card.getByRole('radio', { name: '每天' }).check();
  await settingsSaved();
  const toggle = card.getByRole('switch');
  await toggle.click();
  await card.getByRole('switch', { checked: true }).waitFor();
  const { pid } = await config();
  assert.ok(pid);
  await card.getByRole('radio', { name: '按间隔' }).check();
  await settingsSaved();
  await t.waitFor(async () => {
    const current = await config();
    assert.equal(current.pid, pid);
    assert.equal(current.activeMode, 'poll');
    assert.equal(current.intervals.reviewSkill, 1440 * 60000);
    assert.equal(current.history.reviewSkill.lastRun, undefined);
  });
  const state = await call('status');
  assert.equal(state.target, 'example/code');
  assert.equal(state.enabled, true);
  await assert.rejects(call('generate'), /请先用当前 GitHub 账号 fork 项目主仓/);
  assert.equal((await call('status')).job, undefined);
  const sources = await call('sources');
  assert.match(sources.commit, /^[a-f0-9]{40}$/);
  assert.ok(sources.entries.some((entry) => entry.path === 'PROJECT.md'));
  await assert.rejects(call('publish', 'other'), /重新预览/);
  await toggle.click();
  await card.getByRole('switch', { checked: false }).waitFor();
  await page.getByRole('button', { name: '开启团队自动化' }).waitFor();
  assert.equal((await call('status')).target, 'example/code');
  await fixture.git('remote', 'add', 'upstream', 'https://github.com/team/upstream.git');
  assert.equal((await call('enable')).target, 'example/code');
});

test('已有检视候选提交失败时，卡片只展示配置和项目主仓', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const root = path.join(fixture.env.SUPERWIKI_REVIEW_HOME, fixture.repo, 'storefront');
  const id = 'review-example';
  const target = 'example/code';
  const dir = path.join(root, 'runs', id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(root, 'config.json'),
    JSON.stringify({ projectDir: fixture.project, target, latest: id }),
  );
  await writeFile(
    path.join(dir, 'job.json'),
    JSON.stringify({
      id,
      target,
      phase: 'ready',
      error: 'Command failed: git push',
      log: path.join(dir, 'job.log'),
    }),
  );
  await writeFile(
    path.join(dir, 'outcome.json'),
    JSON.stringify({ phase: 'ready', baseline: { recall: 0.5 }, cases: ['108'], changes: [] }),
  );
  const { page } = await fixture.openProfile(fixture.data);
  await page
    .getByRole('navigation', { name: '团队维护' })
    .getByRole('button', { name: '团队自动化', exact: true })
    .click();
  const card = page.getByRole('region', { name: '改进代码审查规则' });
  await card.getByRole('button', { expanded: false }).click();
  const repository = card.getByRole('link', { name: target, exact: true });
  await repository.waitFor();
  assert.equal(await repository.getAttribute('href'), 'https://github.com/' + target);
  assert.doesNotMatch(
    await card.innerText(),
    /候选已通过评测|Command failed|本轮学习|查看回放指标|PR 正文|重试提交|本机日志|job\.log/,
  );
  assert.equal(await card.getByRole('button', { name: '运行一次' }).isEnabled(), true);
  const toggle = card.getByRole('switch');
  await toggle.click();
  await card.getByRole('switch', { checked: true }).waitFor();
  await page.getByRole('alert').filter({ hasText: '检视 Skill 提交失败，已保留候选' }).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /Command failed: git push/);
  await toggle.click();
  await page.getByRole('button', { name: '开启团队自动化' }).waitFor();
});
