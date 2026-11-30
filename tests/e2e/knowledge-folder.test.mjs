import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('从知识库页面在系统文件管理器中打开当前快照', { timeout: 45_000 }, async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  await page.getByRole('button', { name: '知识库', exact: true }).click();
  const button = page.getByRole('button', { name: /^在(访达|文件资源管理器|文件管理器)中查看$/ });
  await button.waitFor();
  const root = await page.evaluate(async () => (await window.superwiki.knowledge()).snapshot.root);
  await app.evaluate(({ shell }) => {
    globalThis.openedFolder = new Promise((resolve) => {
      shell.openPath = async (path) => {
        resolve(path);
        return '';
      };
    });
  });
  await button.click();
  assert.equal(await app.evaluate(() => globalThis.openedFolder), root);
});
