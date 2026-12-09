import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('搜索提问与未发送消息按上下文恢复，当前项目的 Markdown 可核对后导入并按正文查找', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const file = path.join(f.project, '.superwiki/projects/example/team-wiki/storefront/drafts/夜航手册.md');
  await writeFile(file, '# 航行手册\n\n星云是正文关键词。');
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('知识库').click();
  const search = page.getByLabel('搜索团队知识');
  await search.fill('红船XYZ');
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
  await suggestion.click();
  assert.equal(await input.inputValue(), once);
  await page.reload();
  await button('Agent 助手').click();
  assert.equal(await input.inputValue(), once);
  assert.ok(await button('新对话').isDisabled());
  await button('待分享').click();
  await page.getByText(/可导入的 Markdown/).click();
  await button('预览导入').click();
  const modal = page.getByRole('dialog');
  await modal.getByText(/星云是正文关键词/).waitFor();
  await button('导入当前项目').click();
  await button('编辑草稿').waitFor();
  await page.getByLabel('搜索草稿').fill('星云');
  await page.locator('[data-act=draft]').getByText('航行手册', { exact: true }).waitFor();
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
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector('.monaco-editor-background')).backgroundColor ===
      'rgb(35, 40, 49)',
  );
});
