import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { readFile, stat, writeFile } from 'node:fs/promises';

test('项目设置在源码运行和安装版中都显示应用更新', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture, { join: false });
  const { app, page } = await fixture.openProfile(fixture.data);
  const { version, packaged } = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));
  const updates = page.getByRole('region', { name: '应用更新', exact: true });
  await updates.getByText('SuperWiki ' + version, { exact: true }).waitFor();
  if (packaged && ['darwin', 'win32'].includes(process.platform)) {
    await updates.getByRole('button', { name: '检查更新', exact: true }).waitFor();
  } else {
    const reason = packaged ? '当前平台请手动更新' : '源码运行';
    await updates.getByText(reason, { exact: packaged }).waitFor();
    await updates.getByRole('button', { name: '查看发行版', exact: true }).waitFor();
  }
});

test('多检出和跨 Wiki 切换、移除与重新打开', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture, { notified: [fixture.repo + '#1'] });
  const { temp, project, repo, gitdir, git, env, openProfile } = fixture;
  const draft = path.join(project, '.superwiki/projects/example/team-wiki/storefront/drafts/sample.md');
  const last = '# 第一个检出的草稿\n';
  await writeFile(draft, last);
  const otherRepo = 'example/second-wiki';
  const otherDir = path.join(temp, 'second', path.basename(project));
  await git('init', '-q', otherDir);

  const profile = fixture.data;
  const session = await openProfile(profile);
  const page = session.page;
  const button = (name) => page.getByRole('button', { name, exact: true });
  const heading = (name) => page.getByRole('heading', { name, level: 1, exact: true }).waitFor();
  const addCheckout = async (dir, wiki) => {
    await button('切换项目').click();
    await button('添加项目').click();
    await button('选择知识库').click();
    await page.getByLabel('GitHub 仓库地址').fill(wiki);
    await button('使用此知识库').click();
    await session.app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, dir);
    await button('选择本地目录').click();
    await button('连接并同步').click();
    await heading('团队知识库').catch(async (error) => {
      const alert = page.locator('form [role="alert"]');
      if (await alert.isVisible()) assert.fail(await alert.innerText());
      throw error;
    });
  };
  const pick = async (wiki, dir) => {
    await page
      .getByRole('region', { name: wiki + ' / storefront', exact: true })
      .getByTitle(dir, { exact: true })
      .click();
    await heading('团队知识库');
  };
  await heading('团队知识库');
  const switcher = page.getByRole('complementary').getByRole('button', { name: '切换项目' });
  const popup = page.getByRole('dialog', { name: '切换项目' });
  for (const width of [1150, 780]) {
    await session.app.evaluate(
      ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 720),
      width,
    );
    await switcher.focus();
    await page.keyboard.press('Enter');
    await popup.waitFor();
    const selected = popup.getByTitle(project, { exact: true });
    assert.equal(await selected.locator('strong').innerText(), 'storefront');
    assert.deepEqual(await selected.locator('small').allTextContents(), [
      path.basename(project) + ' · ' + repo,
    ]);
    const trigger = await switcher.boundingBox();
    const panel = await popup.boundingBox();
    assert.ok(trigger.x < 24 && trigger.y > 600);
    assert.ok(panel.y >= 0 && panel.y + panel.height <= trigger.y);
    assert.ok(Math.abs(panel.x - trigger.x) <= 1);
    assert.equal(
      await popup.locator('button[aria-current="true"]').evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.equal(await switcher.evaluate((el) => el === document.activeElement), true);
    await heading('团队知识库');
  }
  await button('项目设置').click();
  await switcher.click();
  await button('添加项目').click();
  await button('创建团队知识库').click();
  await button('使用已有空仓库').click();
  await heading('初始化已有仓库');
  await button('返回').click();
  await heading('连接项目知识库');
  await button('返回当前项目').click();
  await heading('项目设置');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, project);
  const stored = JSON.parse(await readFile(path.join(profile, 'project-workspaces.json'), 'utf8'));
  assert.equal(stored.version, 3);
  assert.deepEqual(stored.teams[0].notified, [repo + '#1']);
  const filename = path.basename(draft);
  const oldPreview = await page.evaluate(
    async (file) => (await window.superwiki.preview(file)).token,
    filename,
  );
  await addCheckout(otherDir, repo);
  const secondDraft = path.join(
    otherDir,
    '.superwiki/projects/example/team-wiki/storefront/drafts',
    filename,
  );
  await writeFile(secondDraft, '# Second checkout\n');
  await button('待分享').click();
  const editor = page.getByLabel('草稿正文');
  await editor.waitFor();
  await writeFile(secondDraft, '# 其他进程的修改\n');
  await editor.fill('# 尚未保存');
  await button('切换项目').click();
  const projectChoices = popup.getByRole('region', { name: repo + ' / storefront' });
  const { parentLabels } = await page.evaluate(() => window.superwiki.home());
  for (const dir of [project, otherDir]) {
    await projectChoices
      .getByTitle(dir, { exact: true })
      .getByText(parentLabels[dir], { exact: true })
      .waitFor();
  }
  await projectChoices.getByTitle(project, { exact: true }).click();
  await page.getByText('编辑尚未保存', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await popup.waitFor({ state: 'hidden' });
  assert.equal(await editor.inputValue(), '# 尚未保存');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
  await button('复制我的编辑并载入磁盘版本').click();
  await page.waitForFunction(
    () => document.querySelector('textarea.draft-editor')?.value === '# 其他进程的修改\n',
  );
  await editor.fill('# 从第二个目录保存');
  await button('切换项目').click();
  await pick(repo, project);
  await assert.rejects(
    page.evaluate((token) => window.superwiki.startShare(token), oldPreview),
    /预览已过期/,
  );
  assert.equal(await readFile(secondDraft, 'utf8'), '# 从第二个目录保存');
  assert.equal(await readFile(draft, 'utf8'), last);
  const thirdDir = path.join(temp, 'third-project');
  await git('init', '-q', thirdDir);
  await git(
    'config',
    '--file',
    env.GIT_CONFIG_GLOBAL,
    '--add',
    'url.' + gitdir + '.insteadOf',
    'https://github.com/' + otherRepo + '.git',
  );
  await addCheckout(thirdDir, otherRepo);
  assert.equal(await button('维护工具').count(), 0);
  const home = await page.evaluate(() => window.superwiki.home());
  assert.deepEqual(home.teams, [
    { repo, projectId: 'storefront', dirs: [project, otherDir] },
    { repo: otherRepo, projectId: 'storefront', dirs: [thirdDir] },
  ]);
  await page.reload();
  await heading('团队知识库');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, thirdDir);

  // A delayed operation from this document must fail after a selection change.
  await page.evaluate(
    async (selection) => {
      await window.superwiki.switchProject(selection);
    },
    { repo, projectId: 'storefront', dir: project },
  );
  await assert.rejects(
    page.evaluate((file) => window.superwiki.save(file, 'wrong', ''), filename),
    /当前项目已切换/,
  );
  await page.reload();
  await heading('团队知识库');
  await button('项目设置').click();
  const remove = page
    .getByRole('region', { name: '移除本地项目' })
    .getByRole('button', { name: '从工作台移除', exact: true });
  const confirmation = page.getByRole('dialog', { name: '从工作台移除此项目？' });
  await remove.click();
  await confirmation.getByText(project, { exact: true }).waitFor();
  const cancel = confirmation.getByRole('button', { name: '取消', exact: true });
  assert.equal(await cancel.evaluate((element) => document.activeElement === element), true);
  await page.keyboard.press('Escape');
  await confirmation.waitFor({ state: 'hidden' });
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, project);
  await remove.click();
  await confirmation.getByRole('button', { name: '确认移除', exact: true }).click();
  await heading('团队知识库');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams[0].dirs, [otherDir]);
  assert.equal(await readFile(draft, 'utf8'), last);
  assert.equal(JSON.parse(await readFile(path.join(project, '.superwiki/config.json'), 'utf8')).repo, repo);
  await session.app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, project);
  await switcher.click();
  await button('添加项目').click();
  await button('选择知识库').click();
  await page.getByRole('dialog').getByRole('button', { name: otherRepo, exact: true }).click();
  await page.getByRole('button', { name: /^选择本地目录/ }).click();
  await page.getByText('主仓已连接其他知识库').waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
  await button('打开已绑定项目').click();
  await heading('团队知识库');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, project);
  for (const [wiki, dir] of [
    [repo, project],
    [repo, otherDir],
    [otherRepo, thirdDir],
  ]) {
    await button('项目设置').click();
    const connection = page.getByRole('region', { name: '项目连接' });
    await connection.getByRole('heading', { name: path.basename(dir), exact: true }).waitFor();
    await connection.getByRole('link', { name: wiki, exact: true }).waitFor();
    assert.match(
      await connection.getByRole('button', { name: '更换绑定项目' }).locator('..').innerText(),
      /storefront/,
    );
    await remove.click();
    await confirmation.getByRole('button', { name: '确认移除', exact: true }).click();
    if (dir !== thirdDir) await heading('团队知识库');
  }
  await heading('连接项目知识库');
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams, []);
  await session.app.close();
});
test('仅管理 Wiki 的项目可以接入检出，过期的并发操作不会覆盖选择', async (t) => {
  const fixture = await desktopFixture(t);
  const team = await prepareWorkspace(fixture, { join: false });
  const { temp, repo, git, openProfile } = fixture;

  const profile = fixture.data;
  // Simulate an installation guide update after the maintainer first registered the Wiki.
  const settingsFile = path.join(profile, 'project-workspaces.json');
  const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  settings.teams[0].prompt = '旧版团队安装包';
  settings.active = null; // Older workspaces could leave a team registered without an active selection.
  await writeFile(settingsFile, JSON.stringify(settings));
  const session = await openProfile(profile);
  await session.page.getByRole('heading', { name: '项目设置', level: 1 }).waitFor();
  await session.page.getByRole('tab', { name: '仅 CLI' }).click();
  assert.equal(await session.page.getByRole('textbox', { name: '成员接入说明' }).inputValue(), team.prompt);
  const publisher = path.join(temp, 'publisher');
  await git('clone', '-q', fixture.gitdir, publisher);
  const officialGuide = 'https://github.com/FangchengDou/superwiki#安装';
  const teamGuide = 'https://github.com/' + repo + '/blob/main/INSTALL.md';
  const readme = path.join(publisher, 'README.md');
  await writeFile(readme, (await readFile(readme, 'utf8')).replaceAll(officialGuide, teamGuide));
  await git(
    '-C',
    publisher,
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@localhost',
    'commit',
    '-qam',
    '更新团队安装指南',
  );
  await git('-C', publisher, 'push', '-q', 'origin', 'HEAD');
  const dirs = ['concurrent-a', 'concurrent-b'].map((name) => path.join(temp, name));
  for (const dir of dirs) await git('init', '-q', dir);
  const results = await session.page.evaluate(
    async ({ dirs, repo }) =>
      (await Promise.allSettled(dirs.map((dir) => window.superwiki.join(dir, repo, 'storefront')))).map(
        (item) => item.status,
      ),
    { dirs, repo },
  );
  assert.deepEqual([...results].sort(), ['fulfilled', 'rejected']);
  const stored = JSON.parse(await readFile(path.join(profile, 'project-workspaces.json'), 'utf8'));
  assert.deepEqual(stored.active, { dir: dirs[results.indexOf('fulfilled')], projectId: 'storefront', repo });
  await session.page.reload();
  assert.equal(
    await session.page.evaluate(() => window.superwiki.memberPrompt()),
    team.prompt.replace(officialGuide, teamGuide),
  );
  await assert.rejects(stat(path.join(dirs[results.indexOf('rejected')], '.superwiki')), { code: 'ENOENT' });
  await session.app.close();
});

test('从已选主仓初始化知识库，确认连接后才写入绑定', async (t) => {
  const fixture = await desktopFixture(t);
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, fixture.project);
  await button('选择本地目录').click();
  await button('创建团队知识库').click();
  await button('使用已有空仓库').click();
  await page.getByLabel('团队知识库地址').fill(fixture.repo);
  await page.getByLabel('项目标识').fill('storefront');
  await page.getByLabel('项目名称').fill('商城');
  await button('初始化仓库').click();
  await page.getByText('可以连接', { exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).team, null);
  await button('切换项目').click();
  await page.getByRole('dialog', { name: '切换项目' }).getByText(fixture.repo, { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  const config = path.join(fixture.project, '.superwiki/config.json');
  await assert.rejects(stat(config), { code: 'ENOENT' });
  await button('连接并同步').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  const binding = JSON.parse(await readFile(config, 'utf8'));
  assert.equal(binding.repo, fixture.repo);
  assert.equal(binding.memberLogin, 'demo');
  await app.close();
});

test('从本地 Wiki 克隆选择 GitHub 知识库，在确认同步前保留当前绑定', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const clone = path.join(fixture.temp, 'local-team-wiki');
  await fixture.git('clone', '-q', fixture.gitdir, clone);
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('切换项目').click();
  await button('添加项目').click();
  await button('选择知识库').click();
  const modal = page.getByRole('dialog', { name: '选择团队知识库' });
  await modal.getByRole('textbox', { name: 'GitHub 仓库地址' }).fill('invalid');
  await button('使用此知识库').click();
  await modal.getByRole('alert').waitFor();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, clone);
  await button('从本地克隆选择').click();
  await modal.getByText(/没有可识别的 GitHub origin/).waitFor();
  await fixture.git('-C', clone, 'remote', 'set-url', 'origin', 'git@github.com:example/another-wiki.git');
  await button('从本地克隆选择').click();
  await page
    .getByRole('region', { name: '团队知识库', exact: true })
    .getByText('example/another-wiki', { exact: true })
    .waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).team.repo, fixture.repo);
  await button('更换知识库').click();
  assert.equal(await modal.getByRole('textbox').inputValue(), '');
  await modal.getByRole('button', { name: fixture.repo, exact: true }).click();
  await page
    .getByRole('region', { name: '团队知识库', exact: true })
    .getByText(fixture.repo, { exact: true })
    .waitFor();
  await fixture.git('remote', 'add', 'origin', 'https://github.com/example/code');
  await fixture.git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@localhost',
    'commit',
    '--allow-empty',
    '-qm',
    'code',
  );
  await assert.rejects(
    page.evaluate((dir) => window.superwiki.wikiFromCheckout(dir), fixture.project),
    /缺少根目录 format.md/,
  );
  await app.close();
});

test('在同一 Wiki 添加项目，切换本地绑定后草稿和整理开关各自保存', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => window.superwiki.createExampleDraft());
  const backToPicker = async () => {
    await button('项目设置').click();
    await button('更换绑定项目').click();
    await page.getByRole('combobox', { name: '绑定项目' }).waitFor();
  };
  await backToPicker();
  await button('在 Wiki 中添加项目').click();
  await page.getByLabel('项目标识').fill('merchant-console');
  await page.getByLabel('项目名称').fill('商家后台');
  await button('创建项目').click();
  const picker = page.getByLabel('绑定项目', { exact: true });
  await picker.selectOption({ label: '商家后台（merchant-console）' });
  await button('连接并同步').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1, exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.project())).projectId, 'merchant-console');
  assert.deepEqual(await page.evaluate(() => window.superwiki.drafts()), []);
  await page.evaluate((repo) => window.superwiki.setCuratorTask(repo, 'dreaming', true), f.repo);
  await backToPicker();
  await picker.selectOption('storefront');
  await button('连接并同步').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1, exact: true }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.drafts())).length, 1);
  assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), f.repo)).tasks.dreaming, false);
});
