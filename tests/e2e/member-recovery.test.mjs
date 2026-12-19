import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, cp, mkdir, rename, utimes } from 'node:fs/promises';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('搜索直接显示 Skill 时，确认删除会核对打开详情时的附件', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const drafts = path.join(f.project, '.superwiki/projects/example/team-wiki/storefront/drafts');
  const skill = path.join(drafts, 'review-ui');
  const attachment = path.join(skill, 'notes.md');
  await mkdir(skill);
  await writeFile(path.join(skill, 'SKILL.md'), '# 界面审查');
  await writeFile(attachment, '初版');
  await utimes(path.join(skill, 'SKILL.md'), new Date(0), new Date(0));
  await writeFile(path.join(drafts, 'other.md'), '# 另一份草稿');
  const { page, app } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const trash = path.join(f.temp, 'trash');
  await app.evaluate(({ shell }, trash) => {
    shell.trashItem = (file) => process.getBuiltinModule('node:fs/promises').rename(file, trash);
  }, trash);
  await button('待分享').click();
  const title = page.locator('.draft-detail h2:visible');
  await page.locator('.draft-paper').getByRole('heading', { name: '另一份草稿' }).waitFor();
  await page.getByLabel('搜索草稿').fill('界面审查');
  await title.filter({ hasText: '界面审查' }).first().waitFor();
  await button('更多').click();
  await button('删除草稿').click();
  await writeFile(attachment, '新版本');
  await button('确认删除').click();
  await page.getByRole('dialog').getByRole('alert').filter({ hasText: 'Skill 附件已变化' }).waitFor();
  assert.equal(await readFile(attachment, 'utf8'), '新版本');
  await button('取消').click();
  await button('刷新').click();
  await page.locator('#loading').waitFor({ state: 'hidden' });
  await title.filter({ hasText: '界面审查' }).first().waitFor();
  await button('更多').click();
  await button('删除草稿').click();
  await button('确认删除').click();
  await page.getByRole('status').filter({ hasText: '已移至系统废纸篓' }).waitFor();
  assert.equal(await readFile(path.join(trash, 'notes.md'), 'utf8'), '新版本');
});

test('进入项目时提示更新不一致的 Skill，确认后备份本地修改', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const skill = path.join(f.project, '.agents/skills/superwiki/SKILL.md');
  const original = await readFile(skill, 'utf8');
  const custom = original + '\n本地修改' + '很长的内容'.repeat(100);
  await writeFile(skill, custom);
  const { page, app } = await f.openProfile(f.data);
  const dialog = page.getByRole('dialog', { name: '更新项目 Skill？' });
  await dialog.waitFor();
  const before = await page.evaluate(() => window.superwiki.projectSkillStatus());
  await app.evaluate(({ BrowserWindow, nativeTheme }) => {
    const [win] = BrowserWindow.getAllWindows();
    win.setSize(...win.getMinimumSize());
    nativeTheme.themeSource = 'dark';
  });
  await dialog.getByText(/查看差异/).click();
  await dialog.getByText('SKILL.md', { exact: true }).click();
  await dialog.locator('.wiki-diff').filter({ hasText: '本地修改' }).waitFor();
  assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
  await dialog.getByRole('button', { name: '备份并更新' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await readFile(skill, 'utf8'), original);
  assert.equal(
    await readFile(
      path.join(f.project, '.superwiki/state/skill-backups', before.comparisons[0].hash, 'SKILL.md'),
      'utf8',
    ),
    custom,
  );
});

test('已安装的 Skill 缺少文件时提示更新，可稍后处理', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const template = path.join(f.project, '.agents/skills/superwiki/draft-template.md');
  await rename(template, template + '.old');
  const { page } = await f.openProfile(f.data);
  const dialog = page.getByRole('dialog', { name: '更新项目 Skill？' });
  await dialog.getByRole('button', { name: '稍后再说' }).click();
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '更新 Skill', exact: true }).waitFor();
  assert.equal(await dialog.count(), 0);
  await assert.rejects(readFile(template), { code: 'ENOENT' });
});

test('老成员比较 Skill 并找回草稿，按修改时间选择和搜索，深色窗口可放大阅读', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const skill = path.join(f.project, '.agents/skills/superwiki/SKILL.md');
  const original = await readFile(skill, 'utf8'),
    custom = original + '\n我的本地附注\n';
  await writeFile(skill, custom);
  const drafts = path.join(f.project, '.superwiki/projects/example/team-wiki/storefront/drafts');
  await writeFile(path.join(drafts, 'bad.md'), Buffer.from([0xff, 0xfe, 65, 0]));
  await writeFile(path.join(drafts, '中文.md'), '# 中文');
  await writeFile(path.join(drafts, 'older.md'), '# 更早的草稿');
  await utimes(path.join(drafts, 'older.md'), new Date(0), new Date(0));
  await writeFile(path.join(drafts, 'newer.md'), '# 最近的草稿');
  const { page, app } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.getByRole('dialog', { name: '更新项目 Skill？' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await readFile(skill, 'utf8'), custom);
  await button('设置').click();
  await button('备份并更新').waitFor();
  const settings = page.getByRole('tabpanel', { name: '当前项目' });
  await settings.getByText('已保留 1 个本地修改的文件 · 查看差异').click();
  await settings.getByText('SKILL.md', { exact: true }).click();
  await settings
    .locator('.wiki-diff')
    .filter({ hasText: /我的本地附注/ })
    .waitFor();
  const before = await page.evaluate(() => window.superwiki.projectSkillStatus());
  await button('备份并更新').click();
  await page.getByText('已安装', { exact: true }).waitFor();
  assert.equal(await button('备份并更新').count(), 0);
  assert.equal(await readFile(skill, 'utf8'), original);
  assert.equal(
    await readFile(
      path.join(f.project, '.superwiki/state/skill-backups', before.comparisons[0].hash, 'SKILL.md'),
      'utf8',
    ),
    custom,
  );
  await button('待分享').click();
  await page.getByText(/bad.md.*UTF-8/).waitFor();
  await page.getByText(/中文.md.*命名/).waitFor();
  await page.locator('[data-act="draft"][aria-current=true]').filter({ hasText: '最近的草稿' }).waitFor();
  await page.getByLabel('搜索草稿').fill('不存在的标题');
  await page.getByText('没有匹配的草稿').waitFor();
  assert.equal(await button('预览分享').count(), 0);
  await button('清空搜索').click();
  await page.locator('.draft-paper').getByRole('heading', { name: '最近的草稿' }).waitFor();
  await page.getByLabel('搜索草稿').fill('更早');
  assert.equal(await page.locator('[data-act="draft"]').count(), 1);
  await page.locator('[data-act="draft"]').click();
  await button('编辑草稿').click();
  await page.getByLabel('草稿正文').fill('# 可继续编辑');
  await page.locator('#save-status[data-saved=true]').waitFor();
  await button('知识库').click();
  for (const section of ['rule', 'workflow', 'memory', 'skill']) {
    const file = section + '/index.md';
    await page.getByRole('searchbox', { name: '搜索团队知识' }).fill(file);
    await page.locator('[data-act=article][data-value="' + file + '"]').click();
    await page.locator('article .knowledge-path').filter({ hasText: file }).waitFor();
    await page.locator('article .knowledge-title').waitFor();
    assert.equal(await page.getByText('这个栏目还没有团队条目。').count(), 0);
    assert.equal(await button('向团队提问').count(), 0);
    assert.equal(await button('贡献第一份经验').count(), 0);
    await button('编辑知识库').waitFor();
  }
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), 'dark');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 520));
  const zoomKey = (keyCode) =>
    app.evaluate(({ BrowserWindow }, key) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.focus();
      for (const type of ['keyDown', 'keyUp'])
        win.webContents.sendInputEvent({
          type,
          keyCode: key,
          modifiers: [process.platform === 'darwin' ? 'meta' : 'control'],
        });
    }, keyCode);
  const zoom = () =>
    app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const initialZoom = await zoom();
  await zoomKey('=');
  for (let i = 0; i < 30 && (await zoom()) <= initialZoom; i++)
    await new Promise((done) => setTimeout(done, 50));
  assert.ok((await zoom()) > initialZoom, '原生快捷键应放大页面');
  await button('编辑知识库').scrollIntoViewIfNeeded();
  await button('编辑知识库').click();
  await page.locator('.ide').waitFor();
  await zoomKey('0');
  assert.equal(await zoom(), 1);
});

test('目录搬迁时可取消移除并重新定位到原来的绑定', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const old = path.join(f.temp, 'old-' + 'x'.repeat(120)),
    moved = path.join(f.temp, 'moved');
  await cp(f.project, old, { recursive: true });
  await rename(old, moved);
  const configFile = path.join(f.data, 'project-workspaces.json');
  const settings = JSON.parse(await readFile(configFile, 'utf8'));
  settings.teams[0].dirs.push(old);
  await writeFile(configFile, JSON.stringify(settings));
  const { page, app } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(760, 520));
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.getByRole('button', { name: /^切换项目/ }).click();
  await page.getByTitle(old, { exact: true }).click();
  await button('从工作台移除该记录').click();
  const modal = page.getByRole('dialog', { name: '从工作台移除此项目？' });
  await modal.getByText(old, { exact: true }).waitFor();
  assert.ok(
    await modal.evaluate((node) => {
      const description = node.querySelector('.modal-body > p');
      const path = node.querySelector('.modal-body code');
      const footer = node.querySelector('footer');
      const bounds = node.getBoundingClientRect();
      return (
        getComputedStyle(description).color === getComputedStyle(node).color &&
        path.scrollWidth <= path.clientWidth &&
        bounds.top >= 0 &&
        footer.getBoundingClientRect().bottom <= window.innerHeight &&
        node.contains(document.activeElement)
      );
    }),
  );
  await modal.getByRole('button', { name: '取消' }).click();
  await modal.waitFor({ state: 'hidden' });
  await page.locator('#project-popup:popover-open').waitFor();
  assert.ok((await page.evaluate(() => window.superwiki.home())).teams[0].dirs.includes(old));
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, moved);
  await button('重新选择代码文件夹').click();
  await page.waitForFunction((dir) => document.querySelector('.project-trigger')?.title.endsWith(dir), moved);
  await page.waitForFunction(async (dir) => (await window.superwiki.home()).project?.dir === dir, moved);
  const home = await page.evaluate(() => window.superwiki.home());
  assert.deepEqual(home.teams[0].dirs, [f.project, moved]);
});

test('个人历史和团队历史保留项目范围，按编号可打开更早的问题', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const host = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  host.issues = Array.from({ length: 101 }, (_, i) => ({
    number: 101 - i,
    title: '历史项目问题 ' + (101 - i),
    body: '来源项目的历史',
    state: 'CLOSED',
    author: { login: 'demo' },
    labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
    assignees: [],
    comments: [],
    updatedAt: new Date(1e12 - i * 1000).toISOString(),
    url: 'https://github.com/' + f.repo + '/issues/' + (101 - i),
  }));
  host.issues.push({
    ...host.issues[0],
    number: 200,
    title: '其他项目问题',
    labels: [{ name: 'bounty' }, { name: 'project:other' }],
  });
  await writeFile(f.env.GH_STATE, JSON.stringify(host));
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('团队问答').click();
  const history = button('在 GitHub 查看列表');
  await history.waitFor();
  assert.match(decodeURIComponent(await history.getAttribute('data-value')), /label:project:storefront/);
  await button('我发起的').click();
  await page.waitForFunction(() =>
    decodeURIComponent(
      document.querySelector('button[data-value*="issues?q="]')?.dataset.value ?? '',
    ).includes('author:@me'),
  );
  await page.getByRole('searchbox', { name: '搜索团队问题' }).fill('#1');
  assert.equal(await page.getByText('其他项目问题', { exact: true }).count(), 0);
  await button('按编号打开团队问题').click();
  await page.getByRole('dialog', { name: '历史项目问题 1', exact: true }).waitFor();
});
