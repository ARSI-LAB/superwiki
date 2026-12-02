import path from 'node:path';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test(
  '个人助手关闭时仍可收起和恢复原页面，托盘菜单可以退出',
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
    const settingsFile = path.join(fixture.data, 'workspaces.json');
    const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
    settings.teams[0].dirs.unshift(other);
    await writeFile(settingsFile, JSON.stringify(settings));
    const { app, page } = await fixture.openProfile(fixture.data);
    await page.getByRole('button', { name: '知识库', exact: true }).click();
    const index = page.locator('.detail .source');
    await index.filter({ hasText: 'index.md' }).waitFor();
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate;
      Menu.buildFromTemplate = function (template) {
        const menu = build.call(this, template);
        if (template.some((item) => item.label === '打开 SuperWiki')) {
          globalThis.testTrayMenu = menu;
          const team = template.find((item) => item.label?.startsWith('团队助手 ·'));
          globalThis.testEnableReview = team.submenu.find(
            (item) => item.label === '自动自我改进检视Skill',
          ).click;
          Menu.buildFromTemplate = build;
        }
        return menu;
      };
    });
    assert.equal(
      (await page.evaluate(() => window.superwiki.configureAssistant(false, {}))).config.enabled,
      false,
    );
    await page.evaluate((repo) => window.superwiki.setCuratorTask(repo, 'bounty', false), fixture.repo);
    const labels = await app.evaluate(() => globalThis.testTrayMenu.items.map((i) => i.label));
    assert.equal(labels[0], '打开 SuperWiki');
    assert.equal(labels.at(-1), '退出');
    assert.ok(labels.includes(fixture.repo));
    await app.evaluate(() => globalThis.testEnableReview());
    const review = await page.evaluate(() => window.superwiki.reviewSkillStatus());
    assert.equal(review.enabled, true);
    assert.equal(review.target, 'example/code');
    // The fixture can start hidden. Show without focus so this tests a real hide transition.
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.showInactive();
      return new Promise((resolve) => {
        window.once('hide', () => resolve());
        window.close();
      });
    });
    assert.equal(
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
      false,
    );
    await app.evaluate(() => globalThis.testTrayMenu.items[0].click());
    assert.equal(await index.innerText(), 'index.md');
    await page.getByRole('button', { name: '项目设置', exact: true }).click();
    await page.getByRole('heading', { name: '项目设置', exact: true }).waitFor();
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
