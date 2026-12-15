import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('打开工作台时，加载提示居中并避开窗口按钮', async (t) => {
  const fixture = await desktopFixture(t);
  const { app, page } = await fixture.openProfile(fixture.data);
  const home = await page.evaluate(() => window.superwiki.home());
  const finishLoading = await app.evaluateHandle(({ ipcMain }, workspace) => {
    const { promise, resolve } = Promise.withResolvers();
    ipcMain.removeHandler('superwiki:home');
    ipcMain.handle('superwiki:home', () => promise);
    return () => resolve(workspace);
  }, home);
  await page.reload();
  const status = page.getByRole('status').filter({ hasText: '正在打开工作台' });
  await status.waitFor();
  const bounds = await status.boundingBox();
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(Math.abs(bounds.x + bounds.width / 2 - viewport.width / 2) < 12);
  assert.ok(bounds.y > viewport.height / 3 && bounds.y + bounds.height < (viewport.height * 2) / 3);
  assert.ok(bounds.width < viewport.width / 2);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(
    await status.locator('.share-spinner').evaluate((el) => getComputedStyle(el).animationName),
    'none',
  );

  await finishLoading.evaluate((finish) => finish());
  await page.getByRole('heading', { name: '连接项目' }).waitFor();
  assert.equal(await status.count(), 0);
});

test('快速切换标签即时隐藏旧面板，系统减少动态效果时保留键盘反馈', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 700));
  await page.waitForFunction(() => innerWidth === 900 && innerHeight === 700);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const tabs = page.getByRole('tablist', { name: '快速开始' });
  const indicatorDuration = () => tabs.evaluate((el) => getComputedStyle(el, '::after').transitionDuration);
  assert.notEqual(await indicatorDuration(), '0s');
  const send = await page.getByRole('button', { name: '发送消息' }).boundingBox();
  assert.ok(send && send.y + send.height <= 700);

  await tabs.getByRole('tab').first().focus();
  for (const name of ['分享我的做法', '向同事提问', '查团队经验']) {
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tabpanel').count(), 1);
    assert.equal(await page.getByRole('tabpanel', { name, exact: true }).count(), 1);
  }

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await indicatorDuration(), '0s');
  await page.keyboard.press('ArrowRight');
  const panel = page.getByRole('tabpanel', { name: '分享我的做法' });
  assert.equal(await panel.evaluate((el) => getComputedStyle(el).animationName), 'none');
  const switcher = page.getByRole('button', { name: '切换项目' });
  await switcher.press('Enter');
  await page.getByRole('dialog', { name: '切换项目' }).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await switcher.evaluate((el) => el === document.activeElement));

  await page.getByRole('button', { name: '项目设置', exact: true }).click();
  const modes = page.getByRole('tablist', { name: '接入方式' });
  await modes.getByRole('tab').first().focus();
  for (const [key, name] of [
    ['End', '仅 CLI'],
    ['Home', '桌面客户端 + CLI'],
    ['ArrowLeft', '仅 CLI'],
  ]) {
    await page.keyboard.press(key);
    const selected = modes.getByRole('tab', { name, exact: true, selected: true });
    assert.ok(await selected.evaluate((el) => el === document.activeElement && el.tabIndex === 0));
    assert.ok(await page.getByRole('tabpanel', { name, exact: true }).isVisible());
  }
});
