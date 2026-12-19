import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

function contrast(foreground, background) {
  const luminance = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).map((channel) => {
      const x = Number(channel) / 255;
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

test('深色模式下首页提示词、自动化开关和模型输入框占位文字清晰可辨', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page } = await fixture.openProfile(fixture.data);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  const panel = page.getByRole('tabpanel');
  const quote = await panel.locator('blockquote').evaluate((el) => getComputedStyle(el).color);
  const background = await panel
    .locator('.workflow-content')
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.ok(contrast(quote, background) >= 4.5);
  await page.getByRole('button', { name: '个人自动化', exact: true }).click();
  const tracks = page.locator('.assistant-switch-track');
  await tracks.first().waitFor();
  for (const track of await tracks.all()) {
    const [knob, rail] = await track.evaluate((el) => [
      getComputedStyle(el, '::before').backgroundColor,
      getComputedStyle(el).backgroundColor,
    ]);
    assert.ok(contrast(knob, rail) >= 3);
  }
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '本机', exact: true }).click();
  const [placeholder, input] = await page
    .locator('.collector-settings input[placeholder]')
    .first()
    .evaluate((el) => [getComputedStyle(el, '::placeholder').color, getComputedStyle(el).backgroundColor]);
  assert.ok(contrast(placeholder, input) >= 4.5);
});

test('最小窗口中长标题不遮挡草稿操作，清空搜索后可继续输入', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const file = path.join(fixture.project, '.superwiki/projects/example/team-wiki/storefront/drafts/long.md');
  const title = '订单确认后预览环境未刷新的排查步骤与处理记录'.repeat(10);
  await writeFile(file, '# ' + title + '\n\n检查缓存和版本。');
  const { page, app } = await fixture.openProfile(fixture.data);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
  const homePreview = page.locator('.home-inbox').getByRole('button', { name: '预览分享' });
  await homePreview.click();
  const confirmation = page.getByRole('dialog', { name: '确认分享草稿' });
  await confirmation.getByRole('button', { name: '确认分享并提交 PR' }).waitFor();
  await confirmation.getByRole('button', { name: '返回首页' }).click();
  await homePreview.waitFor();
  await page.getByRole('button', { name: '待分享', exact: true }).click();
  await page.getByRole('button', { name: /草稿列表/ }).click();
  const search = page.getByRole('searchbox', { name: '搜索草稿' });
  await search.fill('不存在的草稿');
  await page.getByRole('button', { name: '清空搜索' }).press('Enter');
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.press('ArrowDown');
  const first = page.locator('[data-act=draft]').first();
  assert.ok(
    await first.evaluate((row) => {
      const style = getComputedStyle(row);
      return (
        row.matches(':focus-visible') &&
        style.outlineStyle !== 'none' &&
        parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth) <= 0
      );
    }),
    '首行的焦点框要完整显示在滚动区内',
  );
  await page.keyboard.press('ArrowUp');
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  const detail = page.getByRole('region', { name: '草稿详情' });
  await page.locator('[data-act=draft]').filter({ hasText: title }).click();
  await detail.locator('.markdown').getByRole('heading', { name: title }).waitFor();
  await detail.getByRole('button', { name: '更多' }).click();
  await detail.getByRole('button', { name: '删除草稿' }).waitFor();
  await page.keyboard.press('Escape');
  const edit = detail.getByRole('button', { name: '编辑草稿' });
  const bounds = await detail.boundingBox();
  const action = await edit.boundingBox();
  assert.ok(action.y + action.height < bounds.y + bounds.height / 2);
  await edit.click();
  const editor = detail.getByLabel('草稿正文');
  await editor.waitFor();
  const box = await editor.boundingBox();
  assert.ok(box.y + 120 <= bounds.y + bounds.height);
  assert.ok((await editor.inputValue()).includes(title));
});

test('首页搜索可以带入提问，已有草稿时只在明确追加后合并内容', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const search = page.getByLabel('搜索团队知识');
  const input = page.getByLabel('给 Agent 的消息');
  const question = '如何验证 CI 的缓存命中？';
  await search.fill(question);
  await button('问 Agent 助手').click();
  assert.equal(await input.inputValue(), question);
  await input.fill('未发送的分析');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  assert.equal(await search.inputValue(), question);
  await button('向团队提问').click();
  const title = page.getByLabel('问题标题');
  assert.equal(await title.inputValue(), question);
  assert.ok((await page.getByLabel('问题正文').inputValue()).includes(question));
  await title.fill('补充过的标题');
  await button('取消').click();
  await button('向团队提问').click();
  assert.equal(await title.inputValue(), '补充过的标题');
  await button('取消').click();
  await button('问 Agent 助手').click();
  assert.equal(await input.inputValue(), '未发送的分析');
  await button('追加搜索内容').click();
  const combined = '未发送的分析\n' + question;
  assert.equal(await input.inputValue(), combined);
  assert.equal(await button('追加搜索内容').count(), 0);
  await button('向团队提问').click();
  assert.equal(await title.inputValue(), '未发送的分析');
  assert.ok((await page.getByLabel('问题正文').inputValue()).includes(combined));
  await button('取消').click();
  await button('搜索知识库').click();
  assert.equal(await search.inputValue(), question);
  await button('Agent 助手').click();
  assert.equal(await input.inputValue(), combined);
});

test('搜索提问与未发送消息按上下文恢复，当前项目的 Markdown 可核对后导入并按正文查找', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const file = path.join(f.project, '.superwiki/projects/example/team-wiki/storefront/drafts/夜航手册.md');
  await writeFile(file, '# 航行手册\n\n星云是正文关键词。');
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const search = page.getByLabel('搜索团队知识');
  await search.fill('红船XYZ');
  await search.press('Enter');
  await page.locator('.ide-tree').waitFor();
  assert.equal(await search.inputValue(), '红船XYZ');
  await button('向团队提问').click();
  await page.getByLabel('问题标题').fill('红船的旧提问');
  await button('取消').click();
  await search.fill('蓝船ABC');
  await button('向团队提问').click();
  assert.equal(await page.getByLabel('问题标题').inputValue(), '蓝船ABC');
  assert.match(await page.getByLabel('问题正文').inputValue(), /蓝船ABC/);
  await page.getByLabel('继续其他未提交的问题').selectOption({ label: '红船的旧提问' });
  assert.equal(await page.getByLabel('问题标题').inputValue(), '红船的旧提问');
  await button('取消').click();
  await button('Agent 助手').click();
  const input = page.getByLabel('给 Agent 的消息');
  await input.fill('下次接着写');
  const suggestion = button('查知识库');
  await suggestion.click();
  const once = await input.inputValue();
  assert.equal(once, '帮我查查知识库：下次接着写');
  await suggestion.click();
  assert.equal(await input.inputValue(), once);
  await page.reload();
  await button('Agent 助手').click();
  assert.equal(await input.inputValue(), once);
  assert.equal(await button('新对话').count(), 0);
  await button('待分享').click();
  await page.getByText(/可导入的 Markdown/).click();
  await button('预览导入').click();
  const modal = page.getByRole('dialog');
  await modal.getByText(/星云是正文关键词/).waitFor();
  await button('导入当前项目').click();
  await button('编辑草稿').waitFor();
  await page.getByLabel('搜索草稿').fill('星云');
  await page.locator('[data-act=draft]').getByText('航行手册', { exact: true }).waitFor();
  await page.getByLabel('搜索草稿').press('ArrowDown');
  assert.ok(
    await page
      .locator('[data-act=draft]')
      .first()
      .evaluate((node) => document.activeElement === node),
  );
  assert.equal(await readFile(file, 'utf8'), '# 航行手册\n\n星云是正文关键词。');
  await button('知识库').click();
  await button('编辑知识库').click();
  await page.getByRole('heading', { name: '编辑知识库', level: 1 }).waitFor();
  const find = page.getByPlaceholder('查找文件');
  await find.fill('index');
  const folder = page.locator('.ide-tree button[aria-expanded]').first();
  await folder.click();
  assert.equal(await folder.getAttribute('aria-expanded'), 'false');
  await folder.click();
  await find.press('Enter');
  assert.ok(await page.locator('.ide-tree button.file:focus').count());
  await page.locator('.monaco-editor-background').first().waitFor();
  const colors = [];
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction((theme) => {
      const frame = getComputedStyle(document.querySelector('.surface'));
      const editor = getComputedStyle(document.querySelector('.monaco-editor-background'));
      return frame.colorScheme === theme && editor.backgroundColor === frame.backgroundColor;
    }, colorScheme);
    colors.push(await page.locator('.surface').evaluate((node) => getComputedStyle(node).backgroundColor));
  }
  assert.notEqual(colors[0], colors[1]);
});
