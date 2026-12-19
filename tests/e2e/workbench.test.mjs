import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('首页搜索由外框标示输入焦点，Tab 切换后单独标示搜索按钮', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page } = await fixture.openProfile(fixture.data);
  const search = page.getByRole('searchbox', { name: '搜索团队知识' });
  const submit = page.getByRole('button', { name: '搜索', exact: true });
  const border = () => page.locator('.home-composer').evaluate((el) => getComputedStyle(el).borderColor);
  const outline = (control) => control.evaluate((el) => getComputedStyle(el).outlineStyle);
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await submit.focus();
    const idle = await border();
    if (colorScheme === 'light') await search.click();
    else await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    assert.ok(await search.evaluate((el) => document.activeElement === el));
    assert.notEqual(await border(), idle);
    assert.equal(await outline(search), 'none');
    await page.keyboard.press('Tab');
    assert.ok(await submit.evaluate((el) => document.activeElement === el));
    assert.notEqual(await outline(submit), 'none');
    assert.equal(await border(), idle);
  }
});

test('项目侧栏与各页标题对齐，收起后仍能切换项目、浏览各页并记住偏好', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page, app } = await f.openProfile(f.data);
  const rail = page.getByRole('complementary');
  const toggle = rail.getByRole('button', { name: /^(收起|展开)侧栏$/ });
  const project = rail.getByRole('button', { name: /^切换项目/ });
  const heading = page.locator('.page .heading h1');
  const nav = rail.locator('[data-act="nav"]');
  await heading.waitFor();
  const labels = await nav.evaluateAll((rows) => rows.map((row) => row.getAttribute('aria-label')));
  assert.ok(labels.includes('首页') && labels.includes('设置'));
  const expanded = await rail.boundingBox();
  const main = page.getByRole('main');
  const width = (await main.boundingBox()).width;
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  const settleRail = () =>
    page.locator('.shell').evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await toggle.press('Enter');
  await settleRail();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.ok((await rail.boundingBox()).width < expanded.width);
  assert.ok((await main.boundingBox()).width > width);
  assert.ok(await toggle.evaluate((button) => button.matches(':focus-visible')));
  await page.reload();
  await rail.getByRole('button', { name: '展开侧栏' }).waitFor();
  assert.equal(await project.locator('strong').isVisible(), false);
  assert.equal(await project.locator('.mark').isVisible(), true);
  const checkRail = async () => {
    const offsets = await rail.evaluate((aside) => {
      const bounds = aside.getBoundingClientRect();
      const center = bounds.left + bounds.width / 2;
      return [...aside.querySelectorAll('.rail-toggle, .project-trigger .mark, .nav-item > .app-icon')].map(
        (element) => {
          const rect = element.getBoundingClientRect();
          return Math.abs(rect.left + rect.width / 2 - center);
        },
      );
    });
    assert.equal(offsets.length, labels.length + 2);
    assert.ok(Math.max(...offsets) < 1, '收起后开关、项目标志与各页图标应在侧栏中线对齐');
  };
  await checkRail();
  await project.press('Enter');
  const popup = page.getByRole('dialog', { name: '切换项目' });
  await popup.waitFor();
  assert.match(await popup.locator('[aria-current="true"]').innerText(), /storefront/);
  const hotkey = process.platform === 'darwin' ? 'Meta+k' : 'Control+k';
  await page.keyboard.press(hotkey);
  assert.ok(await popup.isVisible());
  assert.ok(await popup.evaluate((node) => node.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.ok(await project.evaluate((button) => button === document.activeElement));
  const search = page.getByLabel('搜索团队知识');
  await search.fill('检索词');
  await toggle.focus();
  await page.keyboard.press(hotkey);
  assert.ok(
    await search.evaluate(
      (node) =>
        node === document.activeElement &&
        node.selectionStart === 0 &&
        node.selectionEnd === node.value.length,
    ),
  );
  for (const [w, h, theme] of [
    [1150, 800, 'light'],
    [760, 520, 'dark'],
  ]) {
    await app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size),
      [w, h],
    );
    await page.waitForFunction((width) => innerWidth === width, w);
    await page.emulateMedia({ colorScheme: theme });
    await checkRail();
    if (w === 760) await toggle.press('Space');
    await settleRail();
    assert.equal(await toggle.getAttribute('aria-expanded'), String(w === 760));
    let origin;
    for (const label of labels) {
      const entry = rail.getByRole('button', { name: label, exact: true });
      await entry.click();
      await page
        .getByRole('heading', { level: 1, name: label === '首页' ? /^团队知识库/ : label, exact: true })
        .waitFor();
      assert.equal(await entry.getAttribute('aria-current'), 'page');
      const title = await heading.boundingBox();
      origin ??= title.x;
      assert.ok(Math.abs(title.x - origin) < 1, label + ' 的标题左边没有对齐');
      assert.ok(title.y >= 0 && title.y + title.height <= h, label);
      assert.deepEqual(
        await page
          .locator(
            '.sidebar-navigation, .pane, .heading, .record-list, .activity-toolbar, .draft-workspace, .ide',
          )
          .evaluateAll((nodes) =>
            nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.className),
          ),
        [],
        label + ' 出现横向溢出',
      );
    }
    for (const name of ['个人自动化', '团队自动化']) {
      const entry = rail.getByRole('button', { name, exact: true });
      await entry.locator('.nav-status').waitFor();
      assert.ok(await entry.getAttribute('aria-description'));
    }
  }
});

test('最小窗口缩放时保留导航分组和阅读工具，恢复后不改变侧栏偏好', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  await page.getByRole('button', { name: '知识库', exact: true }).click();
  const toggle = page.locator('.rail-toggle');
  const directory = page.getByRole('button', { name: '目录与搜索' });
  for (const zoom of [1, 1.2, 1.4, 1.6, 1]) {
    await app.evaluate(({ BrowserWindow }, factor) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setContentSize(760, 520);
      win.webContents.setZoomFactor(factor);
    }, zoom);
    await page.waitForFunction((factor) => Math.abs(innerWidth - 760 / factor) <= 1, zoom);
    await directory.waitFor();
    await page.getByRole('button', { name: zoom === 1 ? '收起侧栏' : '展开侧栏' }).waitFor();
    assert.equal(await toggle.getAttribute('aria-expanded'), String(zoom === 1));
    if (zoom === 1) assert.equal(await page.locator('.nav-label:visible').count(), 3);
    const heading = page.locator('.ide .heading h1');
    assert.ok(
      await heading.evaluate(
        (el) => el.offsetHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight)),
      ),
    );
    const a = await directory.boundingBox();
    const b = await page.locator('.ide-tabtools').boundingBox();
    assert.ok(a.x + a.width <= b.x + 1 || a.y + a.height <= b.y + 1, '目录与同步工具不能重叠');
    assert.ok(b.x + b.width <= (await page.evaluate(() => innerWidth)) + 1);
  }
});

test('Agent 输入和发送按钮分别显示焦点，普通表单只有一圈高亮', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page } = await fixture.openProfile(fixture.data);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('Agent 助手').click();
  const input = page.getByLabel('给 Agent 的消息');
  const border = () => page.locator('.chat-compose form').evaluate((el) => getComputedStyle(el).borderColor);
  await input.fill('如何在本地预览？');
  const typing = await border();
  assert.equal(await input.evaluate((el) => getComputedStyle(el).outlineStyle), 'none');
  await input.press('Tab');
  assert.ok(
    await button('发送消息').evaluate(
      (el) => el.matches(':focus-visible') && getComputedStyle(el).outlineStyle !== 'none',
    ),
  );
  assert.notEqual(await border(), typing);
  await button('首页').click();
  await button('向团队提问').click();
  const title = page.getByLabel('问题标题');
  await title.focus();
  assert.ok(
    await title.evaluate((el) => {
      const style = getComputedStyle(el);
      return (
        style.boxShadow !== 'none' &&
        (style.outlineStyle === 'none' || style.outlineColor === 'rgba(0, 0, 0, 0)')
      );
    }),
  );
});

test('最小窗口放大后可在目录和编辑区间切换，项目菜单保留键盘焦点', async (t) => {
  const fixture = await desktopFixture(t, { interactive: true });
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const shortcut = process.platform === 'darwin' ? 'Meta+p' : 'Control+p';
  await button('知识库').click();
  await button('编辑知识库').click();
  const splitter = page.getByRole('separator', { name: '调整资源管理器宽度' });
  await splitter.press('ArrowRight');
  const width = await splitter.getAttribute('aria-valuenow');
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(760, 520);
    win.webContents.setZoomFactor(1.6);
  });
  const directory = button('目录与搜索');
  await directory.waitFor();
  await page.locator('.ide-code').waitFor();
  assert.equal(await directory.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press(shortcut);
  const filter = page.getByLabel('筛选工作区文件');
  await filter.fill('PROJECT.md');
  await filter.press('ArrowDown');
  assert.equal(await page.locator('.ide-tree button.file:focus').count(), 1);
  await page.keyboard.press('Enter');
  await page.locator('.ide-tab.current').getByText('PROJECT.md', { exact: true }).waitFor();
  assert.equal(await directory.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press(shortcut);
  await filter.waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await directory.evaluate((button) => button.matches(':focus')));
  const project = page.locator('.project-trigger');
  // The editor can still be finishing the file selection. Wait for the
  // project control to accept keyboard input before sending Enter.
  await page.waitForFunction(() => document.querySelector('.project-trigger:not(:disabled):not([inert] *)'));
  await project.focus();
  await page.waitForFunction(() => document.activeElement?.matches('.project-trigger'));
  await page.keyboard.press('Enter');
  const popup = page.getByRole('dialog', { name: '切换项目' });
  await popup.waitFor();
  await page.keyboard.press(shortcut);
  assert.ok(await popup.evaluate((node) => node.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
  await splitter.waitFor();
  assert.equal(await splitter.getAttribute('aria-valuenow'), width);
});

test('小窗放大后连接知识库，首屏完整显示地址输入框', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(760, 520);
    win.webContents.setZoomFactor(1.6);
  });
  await page.waitForFunction(() => innerWidth < 500);
  await page.locator('.project-trigger').click();
  await page.getByRole('button', { name: '添加项目' }).click();
  await page.getByRole('button', { name: '填入已有 Wiki 地址' }).click();
  const dialog = page.getByRole('dialog');
  assert.ok(
    await dialog.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    '弹窗外框不能产生第二条滚动条',
  );
  const input = page.getByLabel('GitHub 仓库地址');
  assert.ok(
    await input.evaluate((field) => {
      const bounds = field.closest('.modal-body').getBoundingClientRect();
      const rect = field.getBoundingClientRect();
      return rect.top >= bounds.top && rect.bottom <= bounds.bottom && rect.width > 150;
    }),
  );
});

test('macOS 收起侧栏为原生窗口按钮留出对称边距，缩小界面仍可操作', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page, app } = await f.openProfile(f.data);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: '收起侧栏' }).click();
  // Other platforms exercise the Mac layout only. On macOS the preload
  // supplies the scale from the actual web frame.
  if (process.platform !== 'darwin')
    await page.locator('.workbench-bar').evaluate((el) => el.classList.add('mac-titlebar'));
  for (const scale of [1, 0.8, 1.2]) {
    await app.evaluate(
      ({ BrowserWindow }, scale) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(scale),
      scale,
    );
    if (process.platform !== 'darwin')
      await page.evaluate(
        (scale) => document.documentElement.style.setProperty('--window-scale', String(scale)),
        scale,
      );
    await page.waitForFunction(
      (scale) =>
        Math.abs(
          Number(getComputedStyle(document.documentElement).getPropertyValue('--window-scale')) - scale,
        ) < 0.001,
      scale,
    );
    const geometry = await page.locator('aside').evaluate((aside) => {
      const toggle = aside.querySelector('.rail-toggle').getBoundingClientRect();
      const mark = aside.querySelector('.mark').getBoundingClientRect();
      const first = aside.querySelector('.nav-item').getBoundingClientRect();
      return { width: aside.getBoundingClientRect().width, top: toggle.top, gap: first.top - mark.bottom };
    });
    assert.ok(Math.abs(geometry.width * scale - Math.max(84, 72 * scale)) < 1);
    assert.ok(geometry.top * scale >= 30);
    assert.ok(geometry.gap >= 10 && geometry.gap <= 18);
  }
});
