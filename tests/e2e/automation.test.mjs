import { expectMotion } from './motion-events.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('自动化概览按实际结果展示，按任务重试并在运行中编辑日程', async (t) => {
  const f = await desktopFixture(t, { interactive: true });
  await prepareWorkspace(f);
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const overview = page.getByRole('region', { name: '整理概览' });
  const error = page.locator('.automation-error');
  const [team, personal] = await page.evaluate(
    async (repo) => Promise.all([window.superwiki.status(repo), window.superwiki.assistant()]),
    f.repo,
  );
  const at = new Date().toISOString();
  const url = 'https://github.com/' + f.repo + '/issues/9';
  Object.assign(team, {
    running: true,
    pid: 123,
    lastEnabledAt: at,
    tasks: { submission: true, dreaming: true, bounty: true, reviewSkill: false },
    dreaming: {
      summary: '已整理团队经验，详见 [Issue #9](' + url + ')。',
      preparedAt: at,
      counts: { added: 10, updated: 19, verified: 127 },
    },
    history: { dreaming: { lastRun: at } },
    lastError: 'GET https://api.github.com/' + 'long-path/'.repeat(25) + ': EOF',
    failedTasks: ['bounty'],
  });
  Object.assign(personal.config, {
    enabled: true,
    reviewEnabled: true,
    bountyEnabled: true,
    autoShare: true,
    sensitiveCheck: true,
    lastEnabledAt: at,
  });
  personal.running = true;
  Object.assign(personal.progress, {
    result: '本轮整理了 6 份经验草稿。',
    reviewCounts: { drafts: 6, submitted: 5 },
    reviewStartedAt: at,
    pendingDrafts: [{ file: 'demo.md', title: '本地依赖排查记录', reason: '需要核对' }],
  });
  await app.evaluate(
    ({ BrowserWindow }, { team, personal }) => {
      const ipc = BrowserWindow.getAllWindows()[0].webContents.ipc;
      ipc.handle('superwiki:status', () => team);
      ipc.handle('superwiki:assistant', () => personal);
      ipc.handle('superwiki:controlCurator', (_event, _session, repo, command, kind) => {
        if (repo !== team.repo) throw Error('项目错误');
        if (command === 'scan' && kind === 'bounty') {
          delete team.lastError;
          delete team.failedTasks;
        } else if (command === 'stop') team.running = false;
        else throw Error('错误的重试目标');
      });
    },
    { team, personal },
  );
  const layout = async () => {
    await overview.locator('img').evaluate((image) => image.decode());
    for (const size of [
      [1150, 800],
      [760, 520],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size),
        size,
      );
      for (const colorScheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme });
        assert.ok(await page.locator('.automation-page').evaluate((el) => el.scrollWidth <= el.clientWidth));
      }
    }
  };
  await button('团队自动化').click();
  await overview.getByText('已验证引用').waitFor();
  const teamNav = button('团队自动化');
  const failedTask = page.getByRole('region', { name: '跟进团队提问' }).getByText('运行失败');
  await page.getByText('运行中 · 1 项失败', { exact: true }).waitFor();
  await failedTask.waitFor();
  assert.equal(await teamNav.getAttribute('aria-description'), '本机运行中 · 1 项失败');
  assert.equal(await teamNav.locator('.nav-status').getAttribute('data-running'), 'true');
  assert.deepEqual(await overview.locator('dd').allTextContents(), ['10', '19', '127']);
  await layout();
  const menu = button('团队自动化更多操作');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expectMotion(menu, '.automation-menu', 'transform');
  await button('关闭团队自动化').waitFor();
  assert.ok(
    await page
      .locator('.automation-menu:popover-open')
      .getByText(/上次开启/)
      .isVisible(),
  );
  await page.keyboard.press('Escape');
  assert.ok(await menu.evaluate((el) => el.matches(':focus')));
  await expectMotion(button('查看整理结果'), '.report-detail', 'content-arrive');
  assert.equal(await overview.getByRole('link', { name: 'Issue #9' }).getAttribute('href'), url);
  await button('收起整理结果').press('Enter');
  assert.match(await error.locator('summary').innerText(), /跟进团队提问失败.*暂时无法连接 GitHub/);
  assert.equal(await error.locator('p').isVisible(), false);
  await expectMotion(error.locator('summary'), '.automation-error > p', 'fade-in');
  assert.ok(await error.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button('重试').click();
  await error.waitFor({ state: 'detached' });
  await page
    .locator('.automation-state')
    .filter({ hasText: /^运行中$/ })
    .waitFor();
  assert.equal(await failedTask.count(), 0);
  assert.equal(await teamNav.getAttribute('aria-description'), '本机运行中');
  await button('运行记录').click();
  await page.getByRole('region', { name: '团队运行记录' }).getByText('整理团队知识库').waitFor();
  await button('收起记录').click();
  const task = page.getByRole('region', { name: '整理团队知识库' });
  await task.getByRole('button', { expanded: false }).press('Enter');
  await task.getByRole('group', { name: '运行频率' }).waitFor();
  assert.ok(await task.getByRole('switch').isChecked());
  await button('个人自动化').click();
  await overview.getByText('待核对', { exact: true }).waitFor();
  assert.deepEqual(await overview.locator('dd').allTextContents(), ['6', '5', '1']);
  await layout();
  await button('查看整理结果').click();
  await button('本地依赖排查记录').waitFor();
  await button('收起整理结果').click();
  await button('个人自动化更多操作').click();
  await button('关闭个人自动化').waitFor();
  await page.keyboard.press('Escape');
});
