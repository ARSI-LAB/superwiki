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
    await updates.getByRole('button').waitFor();
  } else {
    const reason = packaged ? '当前平台请手动更新' : '源码运行';
    await updates.getByText(reason, { exact: packaged }).waitFor();
    await updates.getByRole('button', { name: '查看发行版', exact: true }).waitFor();
  }
});

test('Mac 更新在工作台提示下载；校验后提示使用 Finder 安装', async (t) => {
  const fixture = await desktopFixture(t);
  const { app, page } = await fixture.openProfile(fixture.data);
  const banner = page.getByRole('region', { name: '新版提示' });
  const send = (phase) =>
    app.evaluate(({ BrowserWindow }, phase) => {
      BrowserWindow.getAllWindows()[0].webContents.send('superwiki:desktop-update', {
        version: '1.0.0',
        nextVersion: '2.0.0',
        phase,
      });
    }, phase);
  await send('available');
  await banner.getByRole('button', { name: '下载更新' }).waitFor();
  await banner.getByRole('button', { name: '稍后' }).click();
  await banner.waitFor({ state: 'hidden' });
  await send('manual');
  await banner.getByRole('button', { name: '在 Finder 中显示' }).waitFor();
  await banner.getByText(/退出 SuperWiki，解压 ZIP/).waitFor();
  assert.equal(await banner.getByRole('button', { name: '安装并重启' }).count(), 0);
});

test('多检出和跨 Wiki 切换、移除与重新打开', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture, { notified: [fixture.repo + '#1'] });
  const { temp, project, repo, gitdir, git, env, openProfile } = fixture;
  const draft = path.join(project, '.superwiki/drafts/sample.md');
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
    await page.getByRole('button', { name: /^加入已有知识库/ }).click();
    await page.getByLabel('团队知识库地址').fill(wiki);
    await page.getByLabel('本地代码项目').fill(dir);
    await button('加入并同步').click();
    await heading('团队知识库').catch(async (error) => {
      const alert = page.locator('form [role="alert"]');
      if (await alert.isVisible()) assert.fail(await alert.innerText());
      throw error;
    });
  };
  const pick = async (wiki, dir) => {
    await page.getByRole('region', { name: wiki, exact: true }).getByTitle(dir, { exact: true }).click();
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
    assert.equal(await selected.locator('strong').innerText(), path.basename(project));
    assert.deepEqual(await selected.locator('small').allTextContents(), ['团队 Wiki · ' + repo]);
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
  const stored = JSON.parse(await readFile(path.join(profile, 'workspaces.json'), 'utf8'));
  assert.equal(stored.version, 2);
  assert.deepEqual(stored.teams[0].notified, [repo + '#1']);
  const filename = path.basename(draft);
  const oldPreview = await page.evaluate(
    async (file) => (await window.superwiki.preview(file)).token,
    filename,
  );
  await addCheckout(otherDir, repo);
  const secondDraft = path.join(otherDir, '.superwiki/drafts', filename);
  await writeFile(secondDraft, '# Second checkout\n');
  await button('待分享').click();
  const editor = page.getByLabel('草稿正文');
  await editor.waitFor();
  await writeFile(secondDraft, '# 其他进程的修改\n');
  await editor.fill('# 尚未保存');
  await button('切换项目').click();
  const projectChoices = popup.getByRole('region', { name: repo });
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
    { repo, dirs: [project, otherDir] },
    { repo: otherRepo, dirs: [thirdDir] },
  ]);
  await page.reload();
  await heading('团队知识库');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, thirdDir);

  // A delayed operation from this document must fail after a selection change.
  await page.evaluate(
    async (selection) => {
      await window.superwiki.switchProject(selection);
    },
    { repo, dir: project },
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
  await heading('切换项目');
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams[0].dirs, [otherDir]);
  assert.equal(await readFile(draft, 'utf8'), last);
  assert.equal(JSON.parse(await readFile(path.join(project, '.superwiki/config.json'), 'utf8')).repo, repo);
  await session.app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, project);
  await button('添加项目').click();
  await page.getByRole('button', { name: /^打开本地项目/ }).click();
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
    await remove.click();
    await confirmation.getByRole('button', { name: '确认移除', exact: true }).click();
    if (dir === project) await pick(repo, otherDir);
    if (dir === otherDir) await pick(otherRepo, thirdDir);
  }
  await heading('SuperWiki');
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams, []);
  await session.app.close();
});
test('仅管理 Wiki 的项目可以接入检出，过期的并发操作不会覆盖选择', async (t) => {
  const fixture = await desktopFixture(t);
  const team = await prepareWorkspace(fixture, { join: false });
  const { temp, repo, git, openProfile } = fixture;

  const profile = fixture.data;
  // Simulate an installation guide update after the maintainer first registered the Wiki.
  const settingsFile = path.join(profile, 'workspaces.json');
  const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  settings.teams[0].prompt = '旧版团队安装包';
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
      (await Promise.allSettled(dirs.map((dir) => window.superwiki.join(dir, repo)))).map(
        (item) => item.status,
      ),
    { dirs, repo },
  );
  assert.deepEqual([...results].sort(), ['fulfilled', 'rejected']);
  const stored = JSON.parse(await readFile(path.join(profile, 'workspaces.json'), 'utf8'));
  assert.deepEqual(stored.active, { dir: dirs[results.indexOf('fulfilled')], repo });
  await session.page.reload();
  assert.equal(
    await session.page.evaluate(() => window.superwiki.memberPrompt()),
    team.prompt.replace(officialGuide, teamGuide),
  );
  await assert.rejects(stat(path.join(dirs[results.indexOf('rejected')], '.superwiki')), { code: 'ENOENT' });
  await session.app.close();
});
