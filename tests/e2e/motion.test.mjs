import { expectMotion } from './motion-events.mjs';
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
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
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

  await page.getByRole('button', { name: '设置', exact: true }).click();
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

test('侧栏切页时图标直接过渡到选中色，页面按钮不随导航变暗', async (t) => {
  const fixture = await desktopFixture(t, { interactive: true });
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  await page.locator('.nav-item[aria-current]').waitFor();
  // A visible window can be constrained by the runner's usable display area.
  const initialSize = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.ok(initialSize[0] > 760 && initialSize[1] > 520);
  for (const [colorScheme, reducedMotion, size] of [
    ['light', 'no-preference', initialSize],
    ['dark', 'no-preference', [760, 520]],
    ['light', 'reduce', [760, 520]],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
      size,
    );
    await page.emulateMedia({ colorScheme, reducedMotion });
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, size);
    await page.evaluate(() =>
      Promise.all(
        document
          .getAnimations()
          .filter((a) => a instanceof CSSTransition)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    for (const view of ['drafts', 'assistant', 'settings', 'home']) {
      const frames = await page.evaluate(async (view) => {
        const target = document.querySelector('.nav-item[data-value="' + view + '"]');
        const icon = target.querySelector('svg');
        const buttons = [...document.querySelectorAll('.page button:enabled')];
        const read = () => ({
          color: getComputedStyle(icon).color.match(/\d+/g).map(Number),
          visible:
            icon.isConnected && icon.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
          dimmed: buttons.some((b) => b.isConnected && b.disabled),
        });
        const frames = [read()];
        target.click();
        const deadline = performance.now() + 5000;
        let selected;
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame);
          frames.push(read());
          if (target.hasAttribute('aria-current')) selected ??= performance.now();
          if (
            selected &&
            performance.now() - selected > 200 &&
            !icon.getAnimations().some((a) => a.playState === 'running')
          )
            return frames;
        }
        throw Error('切页未完成 ' + view);
      }, view);
      const first = frames[0].color,
        last = frames.at(-1).color;
      assert.notDeepEqual(first, last);
      for (const frame of frames) {
        assert.ok(frame.visible && !frame.dimmed, view);
        frame.color.forEach((value, i) => {
          assert.ok(
            value >= Math.min(first[i], last[i]) && value <= Math.max(first[i], last[i]),
            view + ' 图标出现过渡范围外的颜色 ' + frame.color,
          );
        });
      }
    }
  }
});

test('菜单、侧栏、目录、任务和设置在实际交互时产生动效，减少动态效果时立即切换', async (t) => {
  const fixture = await desktopFixture(t, { interactive: true });
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.locator('.project-home').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 520));
  await page.waitForFunction(() => innerWidth === 760);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
  const rail = page.locator('.rail-toggle');
  const initialWidth = await page.locator('aside').evaluate((el) => el.offsetWidth);
  await expectMotion(rail, '.shell', '--rail-collapse');
  await page.waitForFunction((w) => document.querySelector('aside').offsetWidth < w, initialWidth);
  await rail.press('Enter');
  await page.waitForFunction((w) => document.querySelector('aside').offsetWidth === w, initialWidth);
  await button('知识库').click();
  await expectMotion(button('目录与搜索'), '.ide-explorer', 'directory-arrive');
  await button('Agent 助手').click();
  const more = page.locator('.chat-more');
  await expectMotion(more, '.chat-menu', 'transform');
  await page
    .locator('.chat-menu')
    .evaluate((node) => Promise.all(node.getAnimations().map((a) => a.finished)));
  await expectMotion(more, '.chat-menu', 'opacity', 'Escape');
  await page.locator('.chat-menu').waitFor({ state: 'hidden' });
  await button('个人自动化').click();
  await expectMotion(page.locator('.task-toggle').first(), '.assistant-task-form', 'content-arrive');
  await expectMotion(button('运行记录'), '.automation-history', 'content-arrive');
  await button('整理单个会话').click();
  const method = button('选择对话文件');
  await expectMotion(method, '.filters button', 'selection-move');
  assert.match(
    await method.evaluate((el) => el.style.getPropertyValue('--marker-from')),
    /translateX\(-[1-9]/,
  );
  await page.locator('dialog').evaluate(async (node) => {
    await Promise.all(node.getAnimations().map((a) => a.finished));
    const { x, y } = node.getBoundingClientRect();
    window.exitShift = new Promise((resolve) => {
      document.addEventListener('animationstart', function measure(event) {
        if (event.animationName !== 'dismiss') return;
        document.removeEventListener('animationstart', measure);
        const panel = event.target.querySelector('.modal').getBoundingClientRect();
        resolve(Math.hypot(panel.x - x, panel.y - y));
      });
    });
  });
  await expectMotion(method, '.modal-exit', 'dismiss', 'Escape');
  assert.ok((await page.evaluate(() => window.exitShift)) < 1, '退场时弹窗不应偏移');
  await page.locator('dialog').waitFor({ state: 'detached' });
  assert.ok(await button('整理单个会话').evaluate((el) => el === document.activeElement));
  await page.locator('.modal-exit').waitFor({ state: 'detached' });
  await button('设置').click();
  await expectMotion(page.locator('#onboarding-tab-1'), '.snippet-tabs button', 'border-bottom-color');
  const local = page.locator('#settings-tab-1');
  await expectMotion(local, '.filters button', 'selection-move');
  assert.match(
    await local.evaluate((el) => el.style.getPropertyValue('--marker-from')),
    /translateX\(-[1-9]/,
  );
  await button('待分享').click();
  await button('新建经验草稿').click();
  await expectMotion(page.locator('.draft-more'), '#draft-options', 'transform');
  await page.keyboard.press('Escape');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await rail.press('Enter');
  assert.equal(await page.locator('.shell').evaluate((el) => el.getAnimations().length), 0);
  await page.locator('.draft-more').press('Enter');
  const popup = page.locator('#draft-options:popover-open');
  assert.deepEqual(
    await popup.evaluate((el) => el.getAnimations().map((a) => a.transitionProperty ?? a.animationName)),
    [],
  );
  await page.keyboard.press('Escape');
  assert.equal(await popup.count(), 0);
  assert.equal(await page.locator('#draft-options').isVisible(), false);
});
