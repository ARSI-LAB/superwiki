import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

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
});
