import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
test('知识文件树可折叠、按正文检索并沿链接打开另一目录的同名文件', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { temp, git, gitdir } = fixture;
  const { page, app } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
  await button('知识库').click();
  await ready();

  const editor = path.join(temp, 'wiki-editor');
  await git('clone', '-q', gitdir, editor);
  const coast = '观测/海岸/notes.md';
  const inland = '观测/内陆/notes.md';
  for (const [file, body] of [
    [
      coast,
      '# 站点笔记\n\n潮位观测记录。\n\n![现场截图](sample.png)\n\n[外部手册](https://example.org/reference)\n\n[失效原文](missing.md)\n\n[内陆对照](../内陆/notes.md#河谷-1)\n' +
        '\n实测与复核记录。\n'.repeat(40),
    ],
    [
      '观测/海岸/sample.png',
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=',
        'base64',
      ),
    ],
    [inland, '# 站点笔记\n\n河谷观测记录。\n\n## 河谷\n\n## 河谷\n'],
    ['members/observer.md', '# 观测成员\n\n负责海况核验。\n\n[现场经验](../观测/海岸/notes.md)\n'],
  ]) {
    const target = path.join(editor, 'storefront', file);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, body);
  }
  await git('-C', editor, 'add', 'storefront');
  await git(
    '-C',
    editor,
    '-c',
    'user.name=Editor',
    '-c',
    'user.email=editor@example.invalid',
    'commit',
    '-qm',
    '增加两个站点的笔记',
  );
  await git('-C', editor, 'push', '-q', 'origin', 'HEAD:main');
  await page.evaluate(() => {
    const refresh = document.querySelector('.ide-tabtools button[title="刷新知识"]');
    const observer = new MutationObserver(() => {
      if (refresh.disabled && refresh.getAttribute('aria-busy') === 'true') {
        refresh.dataset.sawBusy = 'true';
        observer.disconnect();
      }
    });
    observer.observe(refresh, { attributes: true });
  });
  await button('刷新知识').click();
  await ready();

  assert.equal(await button('刷新知识').getAttribute('data-saw-busy'), 'true');
  assert.ok(await button('刷新知识').isEnabled());
  const tree = page.locator('[aria-label="知识文件"]');
  const folder = (name) => tree.locator('button[data-act="folder"][data-value="' + name + '"]');
  const file = (name) => tree.locator('button[data-act="article"][data-value="' + name + '"]');
  const article = page.locator('article.markdown');
  const expand = async (name) => {
    if ((await folder(name).getAttribute('aria-expanded')) === 'false') await folder(name).click();
    assert.equal(await folder(name).getAttribute('aria-expanded'), 'true');
  };
  assert.equal(await folder('skill').innerText(), 'skill');
  await expand('观测');
  await expand('观测/海岸');
  await file(coast).click();
  assert.match(await article.innerText(), /潮位观测记录/);
  await folder('观测').click();
  assert.equal(await folder('观测').getAttribute('aria-expanded'), 'false');
  assert.equal(await file(coast).isVisible(), false);

  const search = page.getByRole('searchbox');
  assert.equal(await search.getAttribute('placeholder'), '搜团队知识');
  for (const label of ['刷新知识', '编辑知识库']) {
    const tool = page.locator('.ide-tabtools').getByTitle(label);
    await tool.waitFor();
    assert.equal(await tool.innerText(), '');
    assert.equal(await tool.locator('svg').count(), 1);
  }
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
  assert.ok(await search.evaluate((field) => field === document.activeElement));
  await search.fill('notes.md');
  await search.press('ArrowDown');
  assert.equal(await tree.locator('button.file:focus').count(), 1);
  await search.fill('河谷观测记录');
  for (const key of ['ArrowDown', 'Enter', 'Escape']) {
    await search.dispatchEvent('keydown', { key, isComposing: true });
    assert.equal(await search.inputValue(), '河谷观测记录');
    assert.ok(await search.evaluate((field) => field === document.activeElement));
  }
  await search.press('ArrowDown');
  assert.equal(await tree.locator('button.file:focus').count(), 1);
  await page.keyboard.press('ArrowUp');
  assert.ok(await search.evaluate((el) => el === document.activeElement));
  await search.press('Enter');
  assert.equal(await search.inputValue(), '河谷观测记录');
  assert.equal(await page.locator('.detail .source').innerText(), inland);
  await search.fill('外部手册');
  const excerpt = file(coast).locator('.ide-snippet');
  assert.equal(await excerpt.locator('mark').innerText(), '外部手册');
  assert.doesNotMatch(await excerpt.innerText(), /\]\(|https?:\/\//);
  await search.fill('观测 潮位');
  assert.equal(await file(coast).isVisible(), true);
  assert.equal(await file(inland).count(), 0);
  assert.equal(await file(coast).locator('strong').innerText(), '站点笔记');
  assert.match(await file(coast).locator('span').last().innerText(), /^潮位观测记录/);
  assert.ok((await file(coast).innerText()).includes(coast));

  await page.waitForFunction(() => document.querySelector('img[alt="现场截图"]')?.naturalWidth === 1);
  await article.getByRole('link', { name: '外部手册' }).click();
  await button('复制地址').click();
  await page.getByText(/外部资料地址已复制/).waitFor();
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), 'https://example.org/reference');
  await article.getByRole('link', { name: '失效原文' }).click();
  await page.getByText(/当前快照中没有可阅读的页面：.*missing.md/).waitFor();
  await article.getByRole('link', { name: '内陆对照' }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'wiki-section-河谷-1');
  assert.equal(await search.inputValue(), '');
  assert.equal(await article.getByRole('navigation', { name: '本页目录' }).getByRole('button').count(), 2);
  assert.equal(await folder('观测/内陆').getAttribute('aria-expanded'), 'true');
  assert.match(await file(inland).getAttribute('aria-current'), /^(true|page)$/);
  assert.match(await article.innerText(), /河谷观测记录/);
  assert.equal(await page.locator('.detail .source').innerText(), inland);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const selectedBackground = () => file(inland).evaluate((el) => getComputedStyle(el).backgroundColor);
  const selectedColor = await selectedBackground();
  await file(inland).hover();
  assert.equal(await selectedBackground(), selectedColor);

  assert.equal(await button('成员目录').count(), 0);
  await search.fill('海况核验');
  assert.equal(await file('members/observer.md').getAttribute('aria-current'), 'page');
  await article.getByText('负责海况核验。').waitFor();
  await article.getByRole('link', { name: '现场经验' }).click();
  await page.getByRole('heading', { name: '知识库', level: 1 }).waitFor();
  assert.match(await article.innerText(), /潮位观测记录/);
  const setWidth = (width) =>
    app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setContentSize(w, 600), width);
  await setWidth(760);
  const directory = button('目录与搜索');
  await directory.waitFor();
  assert.equal(await tree.isVisible(), false);
  await directory.click();
  await search.fill('不存在的观测站');
  await page.getByText('没有匹配的条目').waitFor();
  await search.press('Escape');
  assert.ok(await directory.evaluate((node) => node === document.activeElement));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
  await search.fill('站点笔记');
  const results = tree.locator('button.file');
  assert.equal(await results.count(), 2);
  await file(coast).click();
  await article.getByText('潮位观测记录。').waitFor();
  await directory.click();
  assert.equal(await search.inputValue(), '站点笔记');
  assert.equal(await results.count(), 2);
  assert.equal(await file(coast).getAttribute('aria-current'), 'page');
  await file(coast).click();
  const reading = page.getByRole('region', { name: '阅读区' });
  const scroll = await reading.evaluate((el) => {
    el.scrollTop = 460;
    return el.scrollTop;
  });
  assert.ok(scroll > 0);
  await directory.click();
  await directory.click();
  assert.equal(await reading.evaluate((el) => el.scrollTop), scroll);
  await button('首页').click();
  await page.getByLabel('搜索团队知识').waitFor();
  await button('知识库').click();
  await article.getByText('潮位观测记录。').waitFor();
  assert.equal(await reading.evaluate((el) => el.scrollTop), scroll);
  await directory.click();
  assert.equal(await search.inputValue(), '站点笔记');
  assert.equal(await file(coast).getAttribute('aria-current'), 'page');
  await search.fill('河谷观测记录');
  await search.fill('');
  await directory.click();
  await article.getByText('潮位观测记录。').waitFor();
  await directory.click();
  await search.fill('潮位观测记录');
  await file(coast).click();
  assert.equal(await tree.isVisible(), false);
  await article.getByText('潮位观测记录。').waitFor();
  await setWidth(1150);
  await tree.waitFor();
  await button('隐藏资源管理器').click();
  await setWidth(760);
  await directory.click();
  await search.press('Escape');
  await setWidth(1150);
  await button('显示资源管理器').click();
  await rename(gitdir, gitdir + '.offline');
  try {
    await button('刷新知识').click();
    await page.getByText('查看同步失败原因').click();
    assert.ok(
      (await page.locator('details').filter({ hasText: '查看同步失败原因' }).innerText()).includes('git'),
    );
    assert.match(await article.innerText(), /潮位观测记录/);
  } finally {
    await rename(gitdir + '.offline', gitdir);
  }
  await button('刷新知识').click();
  await page.getByText('查看同步失败原因').waitFor({ state: 'detached' });
});

test('自动保存返回前撤销编辑，不切换文件也会将原文保存到工作区', { timeout: 45000 }, async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  await page.getByRole('button', { name: '知识库', exact: true }).click();
  await page.getByRole('button', { name: '编辑知识库', exact: true }).click();
  const surface = page.locator('.monaco-editor .view-lines');
  await surface.waitFor();
  const file = await page.locator('.ide-tab.current button').first().getAttribute('title');
  const read = () =>
    page.evaluate(async (file) => {
      const { revision } = await window.superwiki.wikiEditor();
      return (await window.superwiki.wikiFile(revision, file)).text;
    }, file);
  const original = await read();
  // 只拦截首个请求，转交真实的主进程保存，等撤销完成才把结果交还编辑器。
  const delayed = await app.evaluateHandle(({ BrowserWindow }) => {
    const start = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const { ipc } = BrowserWindow.getAllWindows()[0].webContents;
    ipc.handleOnce('superwiki:changeWikiFile', (_event, _session, revision, change) => {
      start.resolve({ revision, change });
      return reply.promise;
    });
    return { request: start.promise, finish: reply.resolve };
  });
  await surface.click({ position: { x: 8, y: 8 } });
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(modifier + '+a');
  // 单键替换是一条撤销记录，带空格的整句输入会被 Monaco 拆成多条。
  await page.keyboard.press('x');
  const request = await delayed.evaluate(({ request }) => request);
  const written = await page.evaluate(
    ({ revision, change }) => window.superwiki.changeWikiFile(revision, change),
    request,
  );
  assert.equal(await read(), 'x');
  await page.keyboard.press(modifier + '+z');
  await surface.getByText('storefront', { exact: false }).first().waitFor();
  const status = page.locator('.ide-save-status');
  assert.equal(await status.innerText(), '正在保存…');
  await delayed.evaluate(({ finish }, result) => finish(result), written);
  await status.filter({ hasText: '已保存到本地' }).waitFor();
  assert.equal(await read(), original);
});

test('工作区并发更新时可复制未保存的文字并退出编辑，保留最新文件', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { page, app } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('知识库').click();
  await button('编辑知识库').click();
  const surface = page.locator('.monaco-editor .view-lines');
  await surface.waitFor();
  const file = await page.locator('.ide-tab.current button').first().getAttribute('title');
  const parallel = '# 其他写入者的新版本';
  await page.evaluate(
    async ({ file, parallel }) => {
      const workspace = await window.superwiki.wikiEditor();
      await window.superwiki.changeWikiFile(workspace.revision, { kind: 'save', path: file, text: parallel });
    },
    { file, parallel },
  );
  await surface.click({ position: { x: 8, y: 8 } });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  const text = '# 我的未保存版本';
  await page.keyboard.insertText(text);
  const recovery = button('复制我的修改并退出编辑');
  await recovery.waitFor();
  await button('返回正式知识').click();
  await page.locator('#notice').filter({ hasText: '工作区已更新' }).waitFor();
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = () => {
      throw Error('剪贴板暂时不可用');
    };
  });
  await recovery.click();
  await page.locator('#notice').filter({ hasText: '剪贴板暂时不可用' }).waitFor();
  await surface.waitFor();
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (value) => {
      globalThis.copiedWikiText = value;
    };
  });
  await recovery.click();
  await button('编辑知识库').waitFor();
  assert.equal(await app.evaluate(() => globalThis.copiedWikiText), text);
  const current = await page.evaluate(async (file) => {
    const { revision } = await window.superwiki.wikiEditor();
    return window.superwiki.wikiFile(revision, file);
  }, file);
  assert.equal(current.text, parallel);
});

test('从文章直接编辑两份文件，保存、预览差异并创建普通 PR', async (t) => {
  const fixture = await desktopFixture(t, { interactive: true });
  await prepareWorkspace(fixture);
  const { env, git, gitdir, repo } = fixture;
  const { page, app } = await fixture.openProfile(fixture.data);
  // Keep the editor and live preview side by side on smaller runner desktops.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1150, 800));
  await page.waitForFunction(() => innerWidth >= 1050);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
  await button('知识库').click();
  await ready();
  const originalHost = await readFile(env.GH_STATE, 'utf8');
  const base = (await git('--git-dir', gitdir, 'rev-parse', 'main')).stdout.trim();
  const name = await page.locator('.detail .source').innerText();
  const divider = page.getByRole('separator', { name: '调整资源管理器宽度' });
  await divider.press('ArrowRight');
  const layout = () => page.locator('.ide-stage').boundingBox();
  const previewBounds = await layout();
  await page.locator('.ide-preview article').waitFor();
  assert.equal(await button('新建文件').count(), 0);
  assert.equal(await page.locator('.monaco-editor').count(), 0);
  await button('编辑知识库').click();
  await button('新建文件').waitFor();
  assert.deepEqual(await layout(), previewBounds);
  assert.equal(
    await page.locator('.ide-tab.current button').first().getAttribute('title'),
    'storefront/' + name,
  );
  const surface = page.locator('.monaco-editor .view-lines');
  const replaceText = async (value) => {
    await surface.click({ position: { x: 8, y: 8 } });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(value);
  };
  const updated =
    (await git('--git-dir', gitdir, 'show', base + ':storefront/' + name)).stdout + '\n补充交接记录。\n';
  const saveStatus = page.locator('.ide-save-status');
  const savedWidth = (await saveStatus.boundingBox()).width;
  await replaceText(updated);
  await saveStatus.filter({ hasText: '正在保存…' }).waitFor();
  assert.equal((await saveStatus.boundingBox()).width, savedWidth);
  await button('新建文件').click();
  await page.getByLabel('仓库相对路径').fill('storefront/workflow/editor/编辑验收.md');
  await button('保存文件路径').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await replaceText('# 交接说明\n\n请附上恢复轮次。\n');
  await button('保存').click();
  await ready();
  const explorer = page.getByRole('region', { name: '资源管理器' });
  const editorSearch = explorer.getByLabel('筛选工作区文件');
  await editorSearch.waitFor();
  assert.equal(await page.locator('.workbench-bar input').count(), 0);
  await button('隐藏资源管理器').click();
  await explorer.waitFor({ state: 'hidden' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
  await editorSearch.waitFor();
  assert.ok(await editorSearch.evaluate((input) => input === document.activeElement));
  if ((await button('预览 Markdown').getAttribute('aria-pressed')) !== 'true')
    await button('预览 Markdown').click();
  await page.getByRole('heading', { name: '交接说明' }).waitFor();
  await button('关闭预览').click();
  await page.getByRole('region', { name: 'Markdown 预览' }).waitFor({ state: 'hidden' });
  await button('预览 Markdown').click();
  await page.getByRole('region', { name: 'Markdown 预览' }).waitFor();
  const tabs = page.getByLabel('已打开的文件');
  await tabs.getByTitle('storefront/' + name, { exact: true }).click();
  await surface
    .getByText(/补充交接记录/)
    .first()
    .waitFor();
  await tabs.getByTitle('storefront/workflow/editor/编辑验收.md', { exact: true }).click();
  await page.getByRole('heading', { name: '交接说明' }).waitFor();
  await replaceText('# 交接说明\n\n请附上恢复轮次。\n\n## 关闭标签前的补充\n');
  await tabs.getByRole('button', { name: '关闭 storefront/workflow/editor/编辑验收.md' }).click();
  await tabs
    .getByTitle('storefront/workflow/editor/编辑验收.md', { exact: true })
    .waitFor({ state: 'detached' });
  await surface
    .getByText(/补充交接记录/)
    .first()
    .waitFor();
  await editorSearch.fill('编辑验收');
  await editorSearch.press('Enter');
  await page.getByRole('heading', { name: '关闭标签前的补充' }).waitFor();
  await button('查看改动').click();
  await button('关闭改动视图').waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
  await page.waitForFunction(() => {
    const strip = document.querySelector('.ide-tabscroll');
    const active = strip.querySelector('.current').getBoundingClientRect();
    const bounds = strip.getBoundingClientRect();
    return innerWidth <= 760 && active.left >= bounds.left - 1 && active.right <= bounds.right + 1;
  });
  await button('关闭改动视图').click();
  await page.locator('.ide-code').waitFor();
  assert.equal(await button('预览 Markdown').getAttribute('aria-pressed'), 'false');
  await button('预览 Markdown').click();
  await page.getByRole('region', { name: 'Markdown 预览' }).waitFor();
  assert.equal(await page.locator('.ide-code').isVisible(), false);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
  await page.locator('.ide-code').waitFor();
  await page.getByRole('heading', { name: '关闭标签前的补充' }).waitFor();
  const separator = page.getByRole('separator', { name: '调整资源管理器宽度' });
  const width = Number(await separator.getAttribute('aria-valuenow'));
  await separator.press('ArrowRight');
  assert.equal(Number(await separator.getAttribute('aria-valuenow')), Math.round(width + 12));
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+p' : 'Control+p');
  const filter = page.getByLabel('筛选工作区文件');
  assert.ok(await filter.evaluate((input) => input === document.activeElement));
  await filter.fill('编辑验收');
  assert.equal(
    await page
      .getByRole('navigation', { name: '编辑工作区文件' })
      .locator('button[aria-current=page]')
      .count(),
    1,
  );
  await filter.press('Escape');
  await button('删除文件').click();
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  await tabs.getByTitle('storefront/workflow/editor/编辑验收.md', { exact: true }).waitFor();
  async function checkPendingChange(removing) {
    const release = await app.evaluateHandle(({ BrowserWindow }) => {
      const gate = Promise.withResolvers();
      BrowserWindow.getAllWindows()[0].webContents.ipc.handleOnce('superwiki:changeWikiFile', async () => {
        await gate.promise;
        throw Error('模拟文件操作失败');
      });
      return gate.resolve;
    });
    const dialog = page.getByRole('dialog');
    await button(removing ? '确认删除' : '保存文件路径').press('Enter');
    const pending = dialog.getByRole('button', {
      name: removing ? '正在删除…' : '正在保存…',
      disabled: true,
    });
    await pending.waitFor();
    assert.ok(await dialog.getByRole('button', { name: '取消' }).isDisabled());
    assert.equal(await page.locator('#loading').isVisible(), false);
    const input = dialog.getByLabel('仓库相对路径');
    if (!removing) assert.equal(await input.isEditable(), false);
    await page.keyboard.press('Escape');
    assert.ok(await dialog.isVisible());
    // Chromium can retain focus on the disabled button until the next paint.
    // Exercise the lost-focus case without racing the IPC response.
    await pending.blur();
    await release.evaluate((finish) => finish());
    const error = dialog.getByRole('alert').filter({ hasText: '模拟文件操作失败' });
    await error.waitFor();
    assert.ok(await error.evaluate((el) => el === document.activeElement));
    if (!removing) assert.ok(await input.isEditable());
  }
  await button('移动或重命名').click();
  await page.getByLabel('仓库相对路径').fill('storefront/rule/交接验收.md');
  await checkPendingChange(false);
  await button('保存文件路径').click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  const disposable = 'storefront/workflow/editor/delete-check.md';
  await button('新建文件').click();
  await page.getByLabel('仓库相对路径').fill(disposable);
  await button('保存文件路径').click();
  await tabs.getByTitle(disposable, { exact: true }).waitFor();
  await button('删除文件').click();
  await checkPendingChange(true);
  await button('确认删除').click();
  await tabs.getByTitle(disposable, { exact: true }).waitFor({ state: 'detached' });
  await button('返回正式知识').click();
  await ready();
  assert.doesNotMatch(await page.locator('article').innerText(), /补充交接记录/);
  await button('编辑知识库').click();
  await ready();
  await surface
    .getByText(/补充交接记录/)
    .first()
    .waitFor();
  await button('查看改动').click();
  await page.emulateMedia({ colorScheme: 'dark' });
  const diff = await page.locator('.wiki-diff').innerText();
  for (const kind of ['added', 'removed']) {
    const color = await page
      .locator('.wiki-diff .' + kind)
      .first()
      .evaluate((line) => getComputedStyle(line).backgroundColor);
    assert.ok(
      color
        .match(/\d+/g)
        .slice(0, 3)
        .every((c) => Number(c) < 128),
      '深色差异行背景：' + color,
    );
  }
  assert.ok(diff.includes('storefront/' + name));
  assert.ok(diff.includes('storefront/rule/交接验收.md'));
  assert.ok(!diff.includes('storefront/workflow/editor/编辑验收.md'));
  const revision = await page.evaluate(async () => (await window.superwiki.wikiEditor()).revision);
  await page.getByLabel('PR 标题').fill('更新交接文件');
  const fromFork = page.getByRole('checkbox', { name: '从 fork 提交' });
  const forkRepo = page.getByRole('textbox', { name: 'Fork 仓库' });
  const publish = button('推送并创建 PR');
  assert.equal(await fromFork.isChecked(), false);
  assert.equal(await forkRepo.count(), 0);
  await fromFork.check();
  assert.equal(await forkRepo.isVisible(), true);
  assert.equal(await publish.isEnabled(), false);
  await forkRepo.fill('contributor/wiki');
  assert.equal(await publish.isEnabled(), true);
  await fromFork.uncheck();
  assert.equal(await forkRepo.count(), 0);
  await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(originalHost), failNextCreate: true }));
  await publish.click();
  await page
    .getByRole('alert')
    .filter({ hasText: /PR 暂时无法创建/ })
    .waitFor();
  const pushed = (
    await git('--git-dir', gitdir, 'for-each-ref', '--format=%(objectname)', 'refs/heads/wiki-edit')
  ).stdout.trim();
  assert.match(pushed, /^[a-f0-9]{40}$/);
  await publish.click();
  await button('在 GitHub 查看 PR').waitFor();
  const host = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
  const [branch, pr] = Object.entries(host.pulls)[0];
  assert.match(branch, /^wiki-edit\//);
  assert.deepEqual(pr.labels, [{ name: 'needs-human' }, { name: 'project:storefront' }]);
  assert.equal((await git('--git-dir', gitdir, 'rev-parse', branch)).stdout.trim(), pushed);
  assert.equal((await git('--git-dir', gitdir, 'rev-parse', 'main')).stdout.trim(), base);
  assert.equal((await git('--git-dir', gitdir, 'show', branch + ':storefront/' + name)).stdout, updated);
  assert.match(
    (await git('--git-dir', gitdir, 'show', branch + ':storefront/rule/交接验收.md')).stdout,
    /恢复轮次[\s\S]*关闭标签前的补充/,
  );
  const retried = await page.evaluate(
    ([rev, repo]) => window.superwiki.publishWikiEdit(rev, '更新交接文件', repo),
    [revision, repo],
  );
  assert.equal(retried.url, pr.url);
  await writeFile(env.GH_STATE, originalHost);
  await button('返回正式知识').click();
  await ready();
});
