import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';

test('项目设置在源码运行和安装版中都显示应用更新', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  const { version, packaged } = await app.evaluate(({ app }) => ({
    version: app.getVersion(),
    packaged: app.isPackaged,
  }));
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '本机', exact: true }).click();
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

test('移除失效目录期间不能取消，写入失败后可返回项目菜单', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const config = path.join(fixture.data, 'project-workspaces.json');
  const settings = JSON.parse(await readFile(config, 'utf8'));
  const missing = path.join(fixture.temp, 'missing');
  settings.teams[0].dirs.push(missing);
  await writeFile(config, JSON.stringify(settings));
  const { page, app } = await fixture.openProfile(fixture.data);
  const release = await app.evaluateHandle(({ BrowserWindow }) => {
    const gate = Promise.withResolvers();
    BrowserWindow.getAllWindows()[0].webContents.ipc.handleOnce('superwiki:removeProject', async () => {
      await gate.promise;
      throw Error('模拟项目移除失败');
    });
    return gate.resolve;
  });
  await page.getByRole('button', { name: /^切换项目/ }).click();
  await page.getByTitle(missing, { exact: true }).click();
  const remove = page.getByRole('button', { name: '从工作台移除该记录' });
  await remove.click();
  const dialog = page.getByRole('dialog', { name: '从工作台移除此项目？' });
  await dialog.getByRole('button', { name: '确认移除' }).click();
  await dialog.getByRole('button', { name: '正在移除…', disabled: true }).waitFor();
  const cancel = dialog.getByRole('button', { name: '取消' });
  assert.ok(await cancel.isDisabled());
  await page.keyboard.press('Escape');
  assert.ok(await dialog.isVisible());
  await release.evaluate((finish) => finish());
  await dialog.getByRole('alert').filter({ hasText: '模拟项目移除失败' }).waitFor();
  await cancel.click();
  await remove.waitFor();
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
    await page.getByRole('button', { name: /^切换项目/ }).click();
    await button('添加项目').click();
    const status = (step, name) =>
      page.getByRole('region', { name: step, exact: true }).getByRole('img', { name });
    await status('选择团队知识库', '待选择').waitFor();
    assert.equal(await page.getByRole('region', { name: '选择要连接的项目' }).count(), 0);
    await button('填入已有 Wiki 地址').click();
    await page.getByLabel('GitHub 仓库地址').fill(wiki);
    await button('使用此知识库').click();
    await session.app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, dir);
    await status('选择团队知识库', '已完成').waitFor();
    await status('选择要连接的项目', '已完成').waitFor();
    await status('选择本地项目仓库', '待选择').waitFor();
    await button('选择本地仓库').click();
    await status('选择本地项目仓库', '已完成').waitFor();
    await button('连接并同步').click();
    await button('进入项目').click();
    await heading(/^团队知识库/).catch(async (error) => {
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
    await heading(/^团队知识库/);
  };
  await heading(/^团队知识库/);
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
    assert.ok(trigger.x < 24 && trigger.y >= 0 && trigger.y < 120);
    assert.ok(
      panel.y >= trigger.y + trigger.height &&
        panel.y + panel.height <= (await page.evaluate(() => innerHeight)),
    );
    assert.ok(Math.abs(panel.x - trigger.x) <= 1);
    assert.equal(
      await popup.locator('button[aria-current="true"]').evaluate((el) => el === document.activeElement),
      true,
    );
    await page.keyboard.press('Escape');
    await popup.waitFor({ state: 'hidden' });
    assert.equal(await switcher.evaluate((el) => el === document.activeElement), true);
    await heading(/^团队知识库/);
  }
  await button('设置').click();
  await switcher.click();
  await button('添加项目').click();
  await button('创建团队知识库').click();
  await page.getByRole('radio', { name: '使用已有仓库' }).check();
  await page.getByLabel('团队知识库地址').waitFor();
  await button('返回').click();
  await heading('连接项目');
  await button('返回当前项目').click();
  await heading('设置');
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, project);
  const stored = JSON.parse(await readFile(path.join(profile, 'project-workspaces.json'), 'utf8'));
  assert.equal(stored.version, 3);
  assert.deepEqual(stored.teams[0].notified, [repo + '#1']);
  const filename = path.basename(draft);
  const oldPreview = await page.evaluate(
    async (file) => (await window.superwiki.preview(file)).token,
    filename,
  );
  await button('Agent 助手').click();
  const chatInput = page.getByRole('textbox', { name: '给 Agent 的消息' });
  await chatInput.fill('第一个检出的未发送消息');
  await addCheckout(otherDir, repo);
  await button('Agent 助手').click();
  await page.getByText('这次想解决什么问题？').waitFor();
  assert.equal(await chatInput.inputValue(), '');
  const secondDraft = path.join(
    otherDir,
    '.superwiki/projects/example/team-wiki/storefront/drafts',
    filename,
  );
  await writeFile(secondDraft, '# Second checkout\n');
  await button('待分享').click();
  await button('编辑草稿').click();
  const editor = page.getByLabel('草稿正文');
  await editor.waitFor();
  await writeFile(secondDraft, '# 其他进程的修改\n');
  await editor.fill('# 尚未保存');
  await page.getByRole('button', { name: /^切换项目/ }).click();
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
  await button('复制我的修改，再打开最新内容').click();
  await page.waitForFunction(
    () => document.querySelector('textarea.draft-editor')?.value === '# 其他进程的修改\n',
  );
  await editor.fill('# 从第二个目录保存');
  await page.getByRole('button', { name: /^切换项目/ }).click();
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
    { repo, projectId: 'storefront', title: 'storefront', dirs: [project, otherDir] },
    { repo: otherRepo, projectId: 'storefront', title: 'storefront', dirs: [thirdDir] },
  ]);
  await page.reload();
  await heading(/^团队知识库/);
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
  await heading(/^团队知识库/);
  await button('设置').click();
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
  await heading(/^团队知识库/);
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams[0].dirs, [otherDir]);
  assert.equal(await readFile(draft, 'utf8'), last);
  assert.equal(JSON.parse(await readFile(path.join(project, '.superwiki/config.json'), 'utf8')).repo, repo);
  await session.app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, project);
  await switcher.click();
  await button('添加项目').click();
  await button('填入已有 Wiki 地址').click();
  await page.getByRole('dialog').getByRole('button', { name: repo, exact: true }).click();
  await page.getByRole('button', { name: /^选择本地仓库/ }).click();
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
  await button('打开已绑定项目').click();
  await heading(/^团队知识库/);
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, project);
  for (const [wiki, dir] of [
    [repo, project],
    [repo, otherDir],
    [otherRepo, thirdDir],
  ]) {
    await button('设置').click();
    const connection = page.getByRole('region', { name: '项目连接' });
    await connection.getByRole('heading', { name: path.basename(dir), exact: true }).waitFor();
    await connection.getByRole('link', { name: wiki, exact: true }).waitFor();
    await connection
      .getByRole('definition')
      .filter({ hasText: /^storefront$/ })
      .waitFor();
    await remove.click();
    await confirmation.getByRole('button', { name: '确认移除', exact: true }).click();
    if (dir !== thirdDir) await heading(/^团队知识库/);
  }
  await heading('连接项目');
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams, []);
  await session.app.close();
});
test('并发连接只登记一次，新连接使用同步版本中的成员接入说明', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture, { join: false });
  const { temp, repo, git, openProfile } = fixture;

  const profile = fixture.data;
  const session = await openProfile(profile);
  const publisher = path.join(temp, 'publisher');
  await git('clone', '-q', fixture.gitdir, publisher);
  const officialGuide = 'https://github.com/ARSI-LAB/superwiki#安装';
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
  const prompt = await session.page.evaluate(() => window.superwiki.memberPrompt());
  assert.ok(prompt.includes(teamGuide));
  assert.ok(
    prompt.includes('superwiki project join https://github.com/' + repo + ' --project-id storefront --json'),
  );
  await assert.rejects(stat(path.join(dirs[results.indexOf('rejected')], '.superwiki')), { code: 'ENOENT' });
  await session.app.close();
});

test('从已选主仓初始化知识库，确认连接后才写入绑定', async (t) => {
  const fixture = await desktopFixture(t);
  let { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, fixture.project);
  await button('选择本地仓库').click();
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(fixture.repo);
  await button('使用此知识库').click();
  await page.getByText(/这个仓库还没有提交/).waitFor();
  await button('初始化知识库').click();
  assert.equal(await page.getByLabel('团队知识库地址').inputValue(), fixture.repo);
  assert.equal((await fixture.git('--git-dir', fixture.gitdir, 'for-each-ref')).stdout, '');
  await button('返回').click();
  await button('初始化知识库').click();
  assert.equal(await page.getByLabel('项目标识').count(), 0);
  assert.equal(await page.getByLabel('项目名称').count(), 0);
  await button('初始化仓库').click();
  await button('添加项目').click();
  assert.equal(await page.getByLabel('项目名称').inputValue(), path.basename(fixture.project));
  await page.getByLabel('项目名称').fill('商城');
  await button('创建项目').click();
  await page.getByText(`将「${fixture.project}」连接到「商城」`, { exact: true }).waitFor();
  await app.close();
  await assert.rejects(stat(path.join(fixture.data, 'project-workspaces.json')), { code: 'ENOENT' });
  ({ app, page } = await fixture.openProfile(fixture.data));
  const home = await page.evaluate(() => window.superwiki.home());
  assert.deepEqual(home.teams, []);
  assert.deepEqual(home.wikis, []);
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(fixture.repo);
  await button('使用此知识库').click();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, fixture.project);
  await button('选择本地仓库').click();
  await page.getByText(`将「${fixture.project}」连接到「商城」`, { exact: true }).waitFor();
  const config = path.join(fixture.project, '.superwiki/config.json');
  await assert.rejects(stat(config), { code: 'ENOENT' });
  await button('连接并同步').click();
  await button('进入项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  const binding = JSON.parse(await readFile(config, 'utf8'));
  assert.equal(binding.repo, fixture.repo);
  assert.equal(binding.memberLogin, 'demo');
  const projects = await page.evaluate(
    async (repo) => (await window.superwiki.inspectWikiRepository(repo)).projects,
    fixture.repo,
  );
  assert.deepEqual(projects, [{ id: binding.projectId, title: '商城' }]);
  const identity = page.getByRole('button', { name: /^切换项目/ });
  assert.equal(await identity.locator('strong').innerText(), '商城');
  assert.equal(await identity.locator('small').innerText(), fixture.repo);
  await app.close();
});

test('初始化覆盖不兼容的模板路径，连接成功后覆盖本地绑定', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const repo = 'example/existing-wiki';
  const remote = path.join(f.temp, 'existing.git');
  const checkout = path.join(f.temp, 'existing');
  await f.git('init', '-q', '--bare', '-b', 'trunk', remote);
  await f.git('clone', '-q', remote, checkout);
  const git = (...args) =>
    f.git('-C', checkout, '-c', 'user.name=Test', '-c', 'user.email=test@localhost', ...args);
  await writeFile(path.join(checkout, 'README.md'), '# 团队原有的介绍\n');
  await writeFile(path.join(checkout, 'templates'), '旧文件\n');
  await mkdir(path.join(checkout, 'storefront'));
  await writeFile(path.join(checkout, 'storefront/PROJECT.md'), '# 商城知识\n');
  await git('add', '.');
  await git('commit', '-qm', '原始内容');
  await git('push', '-q', 'origin', 'HEAD');
  await f.git(
    'config',
    '--file',
    f.env.GIT_CONFIG_GLOBAL,
    'url.' + remote + '.insteadOf',
    'https://github.com/' + repo + '.git',
  );
  const head = async () => (await f.git('--git-dir', remote, 'rev-parse', 'HEAD')).stdout.trim();
  const original = await head();
  const config = path.join(f.project, '.superwiki/config.json');
  const binding = await readFile(config, 'utf8');
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: /^切换项目/ }).click();
  await button('添加项目').click();
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(repo);
  await button('使用此知识库').click();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, f.project);
  await button('选择本地仓库').click();
  await page.getByText(/连接后会覆盖此目录原有的/).waitFor();
  await page.getByText(/缺少根目录 format.md/).waitFor();
  await button('初始化知识库').click();
  await button('初始化仓库').click();
  const existingProject = page
    .getByRole('region', { name: '选择要连接的项目' })
    .getByText('商城知识', { exact: true });
  await existingProject.waitFor().catch(async (cause) => {
    throw new Error(await page.locator('main').innerText(), { cause });
  });
  assert.equal((await f.git('--git-dir', remote, 'rev-parse', 'HEAD^')).stdout.trim(), original);
  assert.equal((await f.git('--git-dir', remote, 'show', 'HEAD:README.md')).stdout, '# 团队原有的介绍\n');
  await f.git('--git-dir', remote, 'cat-file', '-e', 'HEAD:templates/member/index.md');
  assert.equal(await readFile(config, 'utf8'), binding);
  await button('切换并同步').click();
  await button('进入项目').waitFor();
  assert.equal(JSON.parse(await readFile(config, 'utf8')).repo, repo);
});

test('创建空知识库后重启需重新选择，添加远端项目后仍停留在连接页', async (t) => {
  const f = await desktopFixture(t);
  let { app, page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '创建团队知识库' }).click();
  const title = page.getByLabel('项目名称');
  const owner = page.getByLabel('GitHub 账号或组织');
  const repo = page.getByLabel('仓库名称');
  const visibility = page.getByLabel('仓库可见性');
  assert.equal(await page.getByLabel('项目标识').count(), 0);
  await page.waitForFunction(() => document.querySelector('input[name=owner]')?.value === 'demo');
  assert.equal(await visibility.inputValue(), 'private');
  assert.equal(await title.count(), 0);
  await owner.fill('example');
  await repo.fill('team-wiki');
  await visibility.selectOption('public');
  await page.getByRole('radio', { name: '使用已有仓库' }).check();
  await page.getByLabel('团队知识库地址').fill(f.repo);
  assert.equal(await title.count(), 0);
  await page.getByRole('radio', { name: '新建 GitHub 仓库' }).check();
  assert.equal(await visibility.inputValue(), 'public');
  assert.equal(await owner.inputValue(), 'example');
  await page.getByRole('button', { name: '创建知识库', exact: true }).click();
  await page.getByText('知识库中还没有项目').waitFor();
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams, []);
  assert.doesNotMatch(await readFile(f.env.GH_STATE + '.setup', 'utf8'), /label create project:/);
  assert.equal(await page.getByRole('button', { name: '创建团队知识库' }).count(), 0);
  await page.getByRole('button', { name: '更换知识库' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '创建团队知识库' }).waitFor();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await app.close();
  ({ page } = await f.openProfile(f.data));
  await page.getByRole('heading', { name: '连接项目', level: 1 }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.superwiki.home())).wikis, []);
  await page.getByRole('button', { name: '填入已有 Wiki 地址', exact: true }).click();
  await page.getByLabel('GitHub 仓库地址').fill(f.repo);
  await page.getByRole('button', { name: '使用此知识库' }).click();
  await page.getByText('知识库中还没有项目').waitFor();
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.getByText('知识库中还没有项目').waitFor();
  await page.getByRole('button', { name: '添加项目', exact: true }).click();
  await page.getByLabel('项目名称').fill('研发平台');
  await page.getByRole('button', { name: '创建项目', exact: true }).click();
  await page
    .getByRole('region', { name: '选择要连接的项目' })
    .getByText('研发平台', { exact: true })
    .waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).team, null);
  assert.equal(await page.getByRole('navigation', { name: '团队知识' }).count(), 0);
  const [team] = await page.evaluate(
    async (repo) => (await window.superwiki.inspectWikiRepository(repo)).projects,
    f.repo,
  );
  assert.match(await readFile(f.env.GH_STATE + '.setup', 'utf8'), /repo create example\/team-wiki --public/);
  const { stdout } = await f.git('--git-dir', f.gitdir, 'show', 'HEAD:' + team.id + '/PROJECT.md');
  assert.match(stdout, /^# 研发平台$/m);
  const readme = await f.git('--git-dir', f.gitdir, 'show', 'HEAD:README.md');
  assert.ok(readme.stdout.includes('[研发平台](' + team.id + '/PROJECT.md)'));
});

test('首次连接遇到无效目录和本地 Skill 修改时就地恢复，完成后进入项目工作台', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f, { join: false });
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(f.repo);
  await button('使用此知识库').click();
  const choose = async (dir) => {
    await app.evaluate(({ dialog }, target) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    }, dir);
    await button('选择本地仓库').click();
  };
  await choose(f.temp);
  await page.getByRole('alert').getByText('无法使用这个目录').waitFor();
  assert.equal(await page.locator('.access-status-problem').innerText(), '请重新选择本地项目仓库');
  assert.equal(await button('连接并同步').isDisabled(), true);

  const skill = path.join(f.project, '.agents/skills/superwiki/SKILL.md');
  await mkdir(path.dirname(skill), { recursive: true });
  const custom = '# 团队定制的 SuperWiki 使用说明\n';
  await writeFile(skill, custom);
  await choose(f.project);
  await button('连接并同步').click();
  const changes = page.locator('.skill-changes > summary');
  await changes.waitFor();
  const file = page.getByText('SKILL.md', { exact: true });
  assert.equal(await file.isVisible(), false);
  await changes.focus();
  await page.keyboard.press('Enter');
  await file.waitFor();
  await button('安装 Skill').click();
  await page.getByText('使用本地版本', { exact: true }).waitFor();
  await button('进入项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  await page.getByRole('navigation', { name: '我的工作' }).getByRole('button', { name: '待分享' }).waitFor();
  const binding = await page.evaluate(() => window.superwiki.project());
  assert.equal(binding.repo, f.repo);
  assert.equal(binding.projectDir, f.project);
  assert.equal(await readFile(skill, 'utf8'), custom);
  await page.reload();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
});

test('通过 GitHub 地址或使用记录选择知识库，在确认同步前保留当前绑定', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const otherRepo = 'example/another-wiki';
  await fixture.git(
    'config',
    '--file',
    fixture.env.GIT_CONFIG_GLOBAL,
    '--add',
    'url.' + fixture.gitdir + '.insteadOf',
    'https://github.com/' + otherRepo + '.git',
  );
  const { app, page } = await fixture.openProfile(fixture.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.getByRole('button', { name: /^切换项目/ }).click();
  await button('添加项目').click();
  await button('填入已有 Wiki 地址').click();
  const modal = page.getByRole('dialog', { name: '选择团队知识库' });
  assert.equal(await modal.getByRole('button', { name: '从本地克隆选择' }).count(), 0);
  await modal.getByRole('textbox', { name: 'GitHub 仓库地址' }).fill('invalid');
  await button('使用此知识库').click();
  await modal.getByRole('alert').waitFor();
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await button('填入已有 Wiki 地址').evaluate((el) => document.activeElement === el), true);
  await page.keyboard.press('Enter');
  await modal.waitFor();
  assert.equal(await modal.getByRole('alert').count(), 0);
  await modal.getByRole('textbox', { name: 'GitHub 仓库地址' }).fill('https://github.com/' + otherRepo);
  await modal.getByRole('button', { name: '使用此知识库' }).click();
  await page
    .getByRole('region', { name: '选择团队知识库', exact: true })
    .getByText(otherRepo, { exact: true })
    .waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).team.repo, fixture.repo);
  await button('更换知识库').click();
  assert.equal(await modal.getByRole('textbox').inputValue(), '');
  await modal.getByRole('button', { name: fixture.repo, exact: true }).click();
  await page
    .getByRole('region', { name: '选择团队知识库', exact: true })
    .getByText(fixture.repo, { exact: true })
    .waitFor();
  await app.close();
});

test('在同一 Wiki 添加项目，切换本地绑定后草稿和整理开关各自保存', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => window.superwiki.createExampleDraft());
  const backToPicker = async (id) => {
    await button('设置').click();
    const instructions = page.getByRole('textbox', { name: '成员接入说明' });
    for (const name of ['桌面客户端 + CLI', '仅 CLI']) {
      await page.getByRole('tab', { name, exact: true }).click();
      const prompt = await instructions.inputValue();
      assert.ok(
        prompt.includes(
          'superwiki project join https://github.com/' + f.repo + ' --project-id ' + id + ' --json',
        ),
      );
      assert.doesNotMatch(prompt, /wiki projects|PROJECT_ID/);
    }
    const connection = page.getByRole('region', { name: '项目连接' });
    await connection.locator('header').getByRole('button', { name: '配置项目连接' }).click();
    await button('添加项目').waitFor();
  };
  await backToPicker('storefront');
  await button('添加项目').click();
  await page.getByLabel('项目名称').fill('storefront');
  await button('创建项目').click();
  await page
    .getByRole('dialog')
    .getByRole('alert')
    .getByText(/此项目已存在/)
    .waitFor();
  await page.getByLabel('项目名称').fill('商家后台');
  await button('创建项目').click();
  const picker = page.getByRole('combobox', { name: '选择要连接的项目' });
  assert.equal(await picker.locator('option:checked').innerText(), '商家后台');
  const selectedId = await picker.inputValue();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, f.project);
  await button('更换仓库').click();
  await page
    .getByRole('status')
    .getByText(/切换到「商家后台」/)
    .waitFor();
  assert.equal(await picker.inputValue(), selectedId);
  await button('切换并同步').click();
  await button('进入项目').click();
  await page.getByRole('heading', { name: /^团队知识库/, level: 1 }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.project())).projectId, selectedId);
  const registered = await page.evaluate(() => window.superwiki.home());
  assert.deepEqual(
    registered.teams.map(({ projectId, dirs }) => ({ projectId, dirs })),
    [{ projectId: selectedId, dirs: [f.project] }],
  );
  assert.deepEqual(await page.evaluate(async () => (await window.superwiki.draftListing()).drafts), []);
  await page.evaluate((repo) => window.superwiki.setCuratorTask(repo, 'dreaming', true), f.repo);
  await page.evaluate((repo) => window.superwiki.controlCurator(repo, 'stop'), f.repo);
  await t.waitFor(async () =>
    assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), f.repo)).running, false),
  );
  await backToPicker(selectedId);
  await picker.click();
  assert.equal(
    await picker.evaluate((el) => getComputedStyle(el, '::picker(select)').appearance),
    'base-select',
  );
  await picker.locator('option[value="storefront"]').waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  assert.equal(await picker.inputValue(), selectedId);
  await picker.click();
  await picker.locator('option[value="storefront"]').click();
  await button('切换并同步').click();
  await button('进入项目').click();
  await page.getByRole('heading', { name: /^团队知识库/, level: 1 }).waitFor();
  assert.equal(await page.evaluate(async () => (await window.superwiki.draftListing()).drafts.length), 1);
  assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), f.repo)).tasks.dreaming, false);
});

test('旧配置中的无目录记录不能进入工作台或出现在项目列表', async (t) => {
  const f = await desktopFixture(t);
  await mkdir(f.data, { recursive: true });
  await writeFile(
    path.join(f.data, 'project-workspaces.json'),
    JSON.stringify({
      version: 3,
      active: { repo: f.repo, projectId: 'storefront', dir: null },
      teams: [{ repo: f.repo, projectId: 'storefront', dirs: [] }],
    }),
  );
  const { page } = await f.openProfile(f.data);
  await page.getByRole('heading', { name: '连接项目', level: 1 }).waitFor();
  const home = await page.evaluate(() => window.superwiki.home());
  assert.equal(home.project, null);
  assert.deepEqual(home.teams, []);
  assert.deepEqual(home.wikis, []);
  assert.equal(await page.getByRole('button', { name: '设置' }).count(), 0);
});

test('连接页阻止只读成员接入，仓库授权后刷新即可连接', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f, { join: false });
  const host = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...host, viewerPermission: 'READ' }));
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, f.project);
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(f.repo);
  await button('使用此知识库').click();
  const permissionMessage = page.getByRole('alert').getByText(/连接知识库需要 GitHub 仓库的 Write 权限/);
  await permissionMessage.waitFor();
  const blocker = page.locator('.access-status-problem');
  assert.equal(await blocker.innerText(), '需要知识库的 Write 权限');
  await button('选择本地仓库').click();
  assert.equal(await button('连接并同步').isDisabled(), true);
  assert.equal(await button('添加项目').isDisabled(), true);
  await assert.rejects(stat(path.join(f.project, '.superwiki/config.json')), { code: 'ENOENT' });
  for (const size of [
    [1150, 800],
    [760, 520],
  ]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), size);
    const backgrounds = new Set();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      assert.ok(await permissionMessage.isVisible());
      assert.ok(await permissionMessage.evaluate((message) => message.scrollWidth <= message.clientWidth));
      assert.ok(await blocker.isVisible());
      const [background, footerBackground, hasOverflow] = await blocker.evaluate((message) => {
        const footer = message.closest('footer');
        return [
          getComputedStyle(message).backgroundColor,
          getComputedStyle(footer).backgroundColor,
          footer.scrollWidth > footer.clientWidth,
        ];
      });
      assert.notEqual(background, footerBackground);
      assert.equal(hasOverflow, false);
      backgrounds.add(background);
    }
    assert.equal(backgrounds.size, 2);
  }

  await writeFile(f.env.GH_STATE, JSON.stringify({ ...host, viewerPermission: 'WRITE' }));
  await button('刷新项目').focus();
  await page.keyboard.press('Enter');
  await blocker.waitFor({ state: 'hidden' });
  await button('连接并同步').click();
  await button('进入项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
});

test('已接入的成员先选知识库再选本地目录，离线也能打开同一项目和草稿', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { app, page } = await f.openProfile(path.join(f.temp, 'offline'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  await rename(f.gitdir, f.gitdir + '.offline');
  await button('填入已有 Wiki 地址').click();
  await page.getByLabel('GitHub 仓库地址').fill(f.repo);
  await button('使用此知识库').click();
  await page
    .getByRole('alert')
    .getByText(/无法读取项目/)
    .waitFor();
  await page
    .getByRole('region', { name: '选择团队知识库', exact: true })
    .getByRole('img', { name: '无法读取' })
    .waitFor();
  assert.equal(await button('初始化知识库').count(), 0);
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, f.project);
  await button('选择本地仓库').click();
  await button('打开已绑定项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.project())).projectId, 'storefront');
  await button('待分享').click();
  await page.getByRole('heading', { name: '待分享', level: 1 }).waitFor();
});

test('工作台登记的仓库与本地绑定仅大小写不同时仍能看到分享回执', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const settingsFile = path.join(f.data, 'project-workspaces.json');
  const settings = JSON.parse(await readFile(settingsFile, 'utf8'));
  settings.teams[0].repo = f.repo.toUpperCase();
  await writeFile(settingsFile, JSON.stringify(settings));
  const { page } = await f.openProfile(f.data);
  assert.equal((await page.evaluate(() => window.superwiki.home())).team.repo, f.repo.toUpperCase());
  const preview = await page.evaluate(async () => {
    const file = await window.superwiki.createExampleDraft();
    const draft = await window.superwiki.draft(file);
    await window.superwiki.save(file, '# 同一仓库的分享\n核对回执。', draft.body);
    return window.superwiki.preview(file);
  });
  assert.equal(preview.repo, f.repo);
  await page.evaluate((token) => window.superwiki.startShare(token), preview.token);
  await page.getByRole('button', { name: '已提交 PR #1', exact: true }).click();
  await page.getByRole('button', { name: '打开分享 PR', exact: true }).waitFor();
});

test('同一目录由外部改绑后，旧会话无法更改新成员的自动分享设置', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page } = await f.openProfile(f.data);
  const config = path.join(f.project, '.superwiki/config.json');
  const binding = JSON.parse(await readFile(config, 'utf8'));
  const draft = page.getByRole('textbox', { name: '给 Agent 的消息' });
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
  await draft.fill('原成员尚未发送的问题');
  await writeFile(config, JSON.stringify({ ...binding, memberLogin: 'bob' }));
  await page.evaluate(() => window.superwiki.setAppearance('light'));
  const configure = () =>
    page.evaluate(() => window.superwiki.configureAssistant(undefined, { autoShare: true }));
  await assert.rejects(configure(), /绑定已变化/);
  assert.equal((await page.evaluate(() => window.superwiki.home())).project, null);
  await page.evaluate((dir) => window.superwiki.openDirectory(dir.dir, dir.repo, dir.projectId), {
    ...binding,
    dir: f.project,
  });
  await assert.rejects(configure(), /当前项目已切换/);
  await page.reload();
  await page.getByRole('button', { name: '问 Agent 助手', exact: true }).click();
  assert.equal(await draft.inputValue(), '');
  const { config: member } = await page.evaluate(() => window.superwiki.assistant());
  assert.equal(member.login, 'bob');
  assert.equal(member.autoShare, false);
});

test('切换 GitHub 账号后可从项目设置确认并重新接入原项目', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const host = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...host, login: 'bob' }));
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('设置').click();
  await page
    .locator('[data-login]')
    .filter({ hasText: /@bob.*本地绑定 @demo/ })
    .waitFor();
  await button('配置项目连接').click();
  const rejoin = button('以 @bob 重新接入');
  await rejoin.waitFor();
  const config = path.join(f.project, '.superwiki/config.json');
  assert.equal(JSON.parse(await readFile(config, 'utf8')).memberLogin, 'demo');
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...host, login: 'chris' }));
  await rejoin.click();
  const accountError = page.getByRole('alert').filter({ hasText: 'GitHub 账号已变化' });
  await accountError.waitFor();
  assert.equal(JSON.parse(await readFile(config, 'utf8')).memberLogin, 'demo');
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...host, login: 'bob' }));
  await button('刷新项目').click();
  await accountError.waitFor({ state: 'hidden' });
  await rejoin.click();
  await button('进入项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).project.memberLogin, 'bob');
  assert.equal(JSON.parse(await readFile(config, 'utf8')).memberLogin, 'bob');
});

test('已登记项目缺少成员身份时回到连接页，完成接入后才能进入工作台', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const config = path.join(f.project, '.superwiki/config.json');
  const binding = JSON.parse(await readFile(config, 'utf8'));
  delete binding.memberLogin;
  await writeFile(config, JSON.stringify(binding));
  const { app, page } = await f.openProfile(f.data);
  await page.getByRole('heading', { name: '连接项目' }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.home())).project, null);
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, f.project);
  await page.getByRole('button', { name: '选择本地仓库' }).click();
  await page.getByRole('button', { name: '连接并同步' }).click();
  await page.getByRole('button', { name: '进入项目' }).click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  assert.equal(JSON.parse(await readFile(config, 'utf8')).memberLogin, 'demo');
});

test('老用户移动代码目录后能看到原路径，从新位置打开同一份个人草稿', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const moved = f.project + '-moved';
  const first = await f.openProfile(f.data);
  await first.page.getByRole('button', { name: '待分享', exact: true }).click();
  await first.page.getByRole('button', { name: '新建经验草稿', exact: true }).click();
  await first.page.getByLabel('草稿正文').fill('# 移动前的草稿\n');
  await first.page.locator('#save-status[data-saved=true]').waitFor();
  await first.app.close();
  await rename(f.project, moved);
  const { app, page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await page.getByRole('heading', { name: '连接项目', level: 1 }).waitFor();
  await page.getByText(/需要重新连接/).waitFor();
  await page.getByText('上次的目录：' + f.project, { exact: true }).waitFor();
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  }, moved);
  await button('选择本地仓库').click();
  await button('打开已绑定项目').click();
  await page.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
  assert.equal((await page.evaluate(() => window.superwiki.project())).projectDir, moved);
  await button('待分享').click();
  await button('编辑草稿').click();
  assert.equal(await page.getByLabel('草稿正文').inputValue(), '# 移动前的草稿\n');
});
