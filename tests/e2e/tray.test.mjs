import path from 'node:path';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('一支团队的配置异常不会阻止其他团队刷新托盘，修正后可恢复', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const store = path.join(f.data, 'project-workspaces.json');
  const settings = JSON.parse(await readFile(store, 'utf8'));
  settings.teams.push({ repo: f.repo, projectId: 'dashboard', dirs: [path.join(f.temp, 'dashboard')] });
  await writeFile(store, JSON.stringify(settings));
  const { app, page } = await f.openProfile(f.data);
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate;
    Menu.buildFromTemplate = function (template) {
      if (template.some((item) => item.label === '打开 SuperWiki'))
        globalThis.trayEntries = template
          .filter((item) => item.label?.startsWith('团队自动化 ·'))
          .map((item) => ({ label: item.label, disabled: item.enabled === false }));
      return build.call(this, template);
    };
  });
  const dir = path.join(f.env.SUPERWIKI_CURATOR_HOME, f.repo, 'dashboard');
  await mkdir(dir, { recursive: true });
  const config = path.join(dir, 'config.json');
  const refresh = async () => {
    await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
    return app.evaluate(() => globalThis.trayEntries);
  };
  await writeFile(config, JSON.stringify({ tasks: {}, reviewSkillViaFork: false }));
  const ok = { label: '团队自动化 · 已关闭', disabled: false };
  assert.deepEqual(await refresh(), [ok, { label: '团队自动化 · 状态不可用', disabled: true }]);
  await writeFile(config, '{}');
  assert.deepEqual(await refresh(), [ok, ok]);
});

test(
  '个人自动化关闭时仍可收起和恢复原页面，托盘菜单可以退出',
  {
    skip: !['win32', 'darwin'].includes(process.platform),
    timeout: 60000,
  },
  async (t) => {
    const fixture = await desktopFixture(t);
    await prepareWorkspace(fixture);
    // The active checkout is second. The tray must use it when first binding the team's review target.
    const other = path.join(fixture.temp, 'other');
    await fixture.git('init', '-q', other);
    await fixture.git('-C', other, 'remote', 'add', 'origin', 'https://github.com/team/upstream.git');
    await fixture.git('remote', 'add', 'origin', 'https://github.com/alice/code.git');
    await mkdir(path.join(other, '.superwiki'));
    await copyFile(
      path.join(fixture.project, '.superwiki/config.json'),
      path.join(other, '.superwiki/config.json'),
    );
    const settingsFile = path.join(fixture.data, 'project-workspaces.json');
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    settings.teams[0].dirs.unshift(other);
    await writeFile(settingsFile, JSON.stringify(settings));
    const { app, page } = await fixture.openProfile(fixture.data);
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    const index = page.locator('.detail .source');
    await index.filter({ hasText: 'PROJECT.md' }).waitFor();
    // A no-op configuration write reuses the existing menu. Temporarily detach
    // the secondary checkout so restoring it triggers a real menu rebuild.
    const binding = path.join(other, '.superwiki/config.json');
    await writeFile(binding, '{}');
    await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate;
      Menu.buildFromTemplate = function (template) {
        const menu = build.call(this, template);
        if (template.some((item) => item.label === '打开 SuperWiki')) {
          globalThis.testTrayMenu = menu;
          const team = template.find((item) => item.label?.startsWith('团队自动化 ·'));
          globalThis.testEnableReview = team.submenu.find(
            (item) => item.label === '自动改进代码审查规则',
          ).click;
          Menu.buildFromTemplate = build;
        }
        return menu;
      };
    });
    await copyFile(path.join(fixture.project, '.superwiki/config.json'), binding);
    assert.equal(
      (await page.evaluate(() => window.superwiki.configureAssistant(false, {}))).config.enabled,
      false,
    );
    await page.evaluate((repo) => window.superwiki.setCuratorTask(repo, 'bounty', false), fixture.repo);
    const labels = await app.evaluate(() => globalThis.testTrayMenu.items.map((i) => i.label));
    assert.equal(labels[0], '打开 SuperWiki');
    assert.equal(labels.at(-1), '退出');
    assert.ok(labels.includes(fixture.repo + ' / storefront'));
    await app.evaluate(() => globalThis.testEnableReview());
    const review = await page.evaluate(() => window.superwiki.reviewSkillStatus());
    assert.equal(review.enabled, true);
    assert.equal(review.target, 'example/code');
    await page.evaluate((repo) => window.superwiki.controlCurator(repo, 'stop'), fixture.repo);
    // The fixture can start hidden. Show without focus so this tests a real hide transition.
    const visible = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.showInactive();
      return window.isVisible();
    });
    assert.equal(visible, true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await t.waitFor(
      async () =>
        assert.equal(
          await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
          false,
        ),
      { timeout: 5000 },
    );
    await app.evaluate(() => globalThis.testTrayMenu.items[0].click());
    assert.equal(await index.innerText(), 'PROJECT.md');
    await page.getByRole('button', { name: '设置', exact: true }).click();
    await page.getByRole('heading', { name: '设置', exact: true }).waitFor();
    if (fixture.env.SUPERWIKI_TEST_BACKGROUND !== '1')
      assert.equal(
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
        true,
      );
    const closed = app.waitForEvent('close', { timeout: 15000 });
    await app.evaluate(() => {
      setImmediate(() => globalThis.testTrayMenu.items.at(-1).click());
    });
    await closed;
  },
);
