import { installGh } from '../integration/fixtures/install-gh.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { launchDesktop } from './desktop-demo.mjs';

const run = promisify(execFile);
const source = fileURLToPath(new URL('../../', import.meta.url));

test(
  '实际 Electron 接入、Markdown 浏览、草稿外部变更保护，以及退出时自动保存',
  { timeout: 180_000 },
  async (t) => {
    const temp = await realpath(await mkdtemp(path.join(tmpdir(), 'superwiki-window-')));
    const openApps = new Set();
    let curatorPid;
    t.after(async () => {
      if (curatorPid) {
        try {
          process.kill(curatorPid, 'SIGTERM');
        } catch (err) {
          if (err.code !== 'ESRCH') throw err;
        }
        for (let i = 0; i < 60; i++) {
          try {
            process.kill(curatorPid, 0);
          } catch {
            break;
          }
          await delay(100);
        }
      }
      for (const app of openApps) {
        await app.evaluate(({ BrowserWindow }) => {
          for (const window of BrowserWindow.getAllWindows()) window.destroy();
        }).catch(() => {});
        await app.close().catch(() => {});
      }
      await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
    });
    const project = path.join(temp, 'client');
    const gitdir = path.join(temp, 'wiki.git');
    const bin = path.join(temp, 'bin');
    await Promise.all([mkdir(project), mkdir(bin)]);
    await installGh(bin, new URL('../integration/fixtures/desktop-gh.mjs', import.meta.url));
    const repo = 'example/team-wiki';
    const data = path.join(temp, 'profile');
    const env = {
      ...process.env,
      SUPERWIKI_TEST_BACKGROUND: process.env.SUPERWIKI_TEST_BACKGROUND ?? '1',
      PATH: bin + path.delimiter + process.env.PATH,
      SUPERWIKI_MEMBER_HOME: path.join(temp, 'assistants'),
      SUPERWIKI_CURATOR_HOME: path.join(temp, 'curator'),
      SUPERWIKI_CURATOR_INTERVAL_MS: '1000',
      GH_STATE: path.join(temp, 'github.json'),
      GH_BARE: gitdir,
      SUPERWIKI_TEST_REPO: repo,
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_CONFIG_GLOBAL: path.join(temp, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1'
    };
    await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [] }));
    const git = (...args) => run('git', args, { env, cwd: project });
    await git('init', '-q', '-b', 'main');
    await git('init', '-q', '--bare', '-b', 'main', gitdir);
    await git(
      'config',
      '--file',
      env.GIT_CONFIG_GLOBAL,
      'url.' + gitdir + '.insteadOf',
      'https://github.com/' + repo + '.git'
    );
    async function openProfile(profile) {
      const session = await launchDesktop({ env, data: profile, executable: process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE });
      openApps.add(session.app);
      session.app.once('close', () => openApps.delete(session.app));
      if (env.SUPERWIKI_TEST_BACKGROUND === '1') {
        const state = await session.app.evaluate(({ app, BrowserWindow }) => {
          app.emit('second-instance');
          const [window] = BrowserWindow.getAllWindows();
          return { visible: window.isVisible(), focused: window.isFocused() };
        });
        assert.deepEqual(state, { visible: false, focused: false });
      }
      return session;
    }
    const { app, page } = await openProfile(data);
    if (process.platform === 'win32') {
      await page.keyboard.press('Alt');
      assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()), null);
    }
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
    const position = locator => locator.evaluate(element => {
      const { x, y, width } = element.getBoundingClientRect();
      return { x, y, width };
    });
    // GitHub login is a suggestion; the empty-repo action is available while it loads.
    await writeFile(env.GH_STATE + '.delay-login', '1');
    await page.getByRole('button', { name: /^创建团队知识库/ }).click();
    await button('使用已有空仓库').click();
    await page.getByLabel('团队知识库地址').fill(repo);
    await rm(env.GH_STATE + '.delay-login');
    await button('初始化仓库').click();
    await page.getByRole('heading', { name: '项目设置', level: 1 }).waitFor();
    await ready();
    assert.equal(await page.getByRole('link', { name: repo }).getAttribute('href'), 'https://github.com/' + repo);
    const onboarding = page.getByRole('textbox', { name: '成员接入说明' });
    const configured = await page.evaluate(() => window.superwiki.home());
    assert.ok(!('adminMode' in configured));
    assert.equal(await button('配置团队助手').count(), 0);
    const curatorNav = page.getByRole('navigation', { name: '团队知识' }).getByRole('button', { name: '团队助手', exact: true });
    const assistantNav = page.getByRole('navigation', { name: '我的工作' }).getByRole('button', { name: '个人助手', exact: true });
    const navStatus = async (entry, running, description) => {
      await entry.locator(`.nav-status[data-running="${running}"]`).waitFor();
      assert.equal(await entry.getAttribute('aria-description'), description);
    };
    await navStatus(curatorNav, false, '本机尚未运行');
    await curatorNav.click();
    await page.getByRole('heading', {name:'团队助手',level:1}).waitFor();
    assert.equal(await curatorNav.getAttribute('aria-current'), 'page');
    await page.getByText(/只由一位维护者/).waitFor();
    await button('在本机启动团队助手').waitFor();
    await button('项目设置').click();
    await ready();
    assert.equal(await onboarding.inputValue(), configured.team.prompt);
    assert.equal(await onboarding.isEditable(), false);
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (text) => { globalThis.desktopTestClipboard = text; };
    });
    const onboardingRegion = page.getByRole('region', { name: '成员接入' });
    await onboardingRegion.getByRole('button', { name: '复制提示词' }).click();
    await onboardingRegion.getByRole('button', { name: '已复制提示词' }).waitFor();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), configured.team.prompt);
    const otherDir = path.join(temp, 'second-project');
    await git('init', '-q', '-b', 'main', otherDir);
    const otherRepo = 'example/second-wiki';
    await button('加入本地代码项目').click();
    assert.equal(await page.getByLabel('团队知识库地址').inputValue(), repo);
    assert.equal(await page.getByLabel('团队知识库地址').isEditable(), false);
    const projectPath = page.getByRole('textbox', { name: '本地代码项目' });
    await app.evaluate(({ dialog }) => {
      const original = dialog.showOpenDialog;
      globalThis.restoreDirectoryPicker = () => { dialog.showOpenDialog = original; };
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    try {
      await button('选择目录').click();
      await ready();
      assert.equal(await projectPath.inputValue(), '');
      await app.evaluate(({ dialog }, dir) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      }, project);
      await button('选择目录').click();
      await ready();
      assert.equal(await projectPath.inputValue(), project);
    } finally {
      await app.evaluate(() => globalThis.restoreDirectoryPicker());
    }
    const joinDetails = page.getByRole('region', { name: '加入时会执行的操作' });
    await joinDetails.getByText('.agents/skills/superwiki/SKILL.md', { exact: true }).waitFor();
    const beforeReader = await readFile(env.GH_STATE, 'utf8');
    const question = { number: 81, title: '只读团队问题', body: '验证日志', state: 'OPEN',
      labels: [{ name: 'bounty' }], comments: [{ author: { login: 'curator' }, authorAssociation: 'COLLABORATOR',
        body: '请复查日志。\n\n<!-- superwiki:curator ' + JSON.stringify({
          v: 1, kind: 'bounty', status: 'unclaimed', input: 'a'.repeat(64) }) + ' -->' }],
      author: { login: 'demo' }, assignees: [],
      url: 'https://github.com/' + repo + '/issues/81', updatedAt: new Date().toISOString() };
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(beforeReader), issues: [question] }));
    await writeFile(env.GH_STATE + '.no-account', '');
    await page.getByRole('checkbox', { name: /只读接入/ }).check();
    await button('加入并同步').click();
    const homeHeading = page.getByRole('heading', { name: '团队知识库', level: 1 });
    await homeHeading.waitFor();
    await ready();
    const readerBinding = await page.evaluate(() => window.superwiki.project());
    assert.equal(readerBinding.memberLogin, undefined);
    assert.ok(readerBinding.snapshot.commit);
    await navStatus(assistantNav, false, '未设置个人目录');
    await button('团队求证').click();
    await page.getByRole('button', { name: /只读团队问题/ }).click();
    await page.getByRole('dialog').getByText('验证日志', { exact: true }).waitFor();
    const detail = await page.evaluate(() => window.superwiki.getBounty(81));
    assert.equal(detail.author, 'demo');
    assert.equal(detail.state, 'unclaimed');
    await page.getByRole('dialog').getByText('待认领', { exact: true }).waitFor();
    question.assignees = [{ login: 'volunteer' }];
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(beforeReader), issues: [question] }));
    assert.equal((await page.evaluate(() => window.superwiki.getBounty(81))).state, 'assigned');
    for (const field of ['authoredByMe', 'assignedToMe', 'myAction']) assert.ok(!(field in detail));
    await button('关闭详情').click();
    await button('项目设置').click();
    await button('设置个人目录').waitFor();
    assert.equal(await readFile(env.GH_STATE + '.no-account', 'utf8'), '');
    await rm(env.GH_STATE + '.no-account');
    await writeFile(env.GH_STATE, beforeReader);
    await button('设置个人目录').click();
    await homeHeading.waitFor();
    await ready();
    await navStatus(assistantNav, false, '本机已关闭');
    await button('个人助手').click();
    await ready();
    await page.getByRole('heading', { name: '待确认的提问回复', exact: false }).waitFor();
    assert.equal(await page.getByRole('region', { name: '团队助手', exact: true }).count(), 0);
    assert.equal(await button('管理团队助手').count(), 0);
    assert.equal(await page.getByLabel('整理触发方式', {exact:true}).isVisible(), true);
    const reviewTrigger = page.getByRole('region', { name: '整理经验', exact: true }).getByRole('button', { name: '立即整理', exact: true });
    const bountyPanel = page.getByRole('region', { name: '回复团队提问', exact: true });
    const questionTrigger = bountyPanel.getByRole('button', { name: '立即检查', exact: true });
    assert.equal(await reviewTrigger.isEnabled(), true);
    await questionTrigger.click();
    await ready();
    await bountyPanel.locator('time[datetime]').first().waitFor();
    assert.equal(await button('开启个人助手').isVisible(), true);
    const reviewSwitch = page.getByRole('switch', { name:'自动整理经验' });
    const scanSwitch = page.getByRole('switch', { name:'自动跟进提问' });
    const assistantState = () => page.evaluate(() => window.superwiki.assistant());
    assert.equal(await reviewSwitch.isChecked(), false);
    assert.equal(await scanSwitch.isChecked(), false);
    assert.equal(await page.getByRole('option', { name:'仅手动' }).count(), 0);
    await page.getByLabel('整理触发方式').selectOption('daily');
    await page.getByLabel('本机时间').fill('21:35');
    await page.getByLabel('轮询间隔（分钟）').fill('45');
    await button('保存提问设置').click();
    await ready();
    assert.equal((await assistantState()).config.frequency, 'weekdays');
    assert.equal(await reviewSwitch.isChecked(), false);
    await reviewSwitch.focus();
    const reviewSwitchPosition = await position(reviewSwitch);
    const scanSwitchPosition = await position(scanSwitch);
    await page.keyboard.press('Space');
    await ready();
    const reviewOnly = await assistantState();
    assert.equal(reviewOnly.config.time, '21:35');
    assert.equal(reviewOnly.config.frequency, 'daily');
    assert.deepEqual(reviewOnly.workers, { review:true, scan:false });
    assert.deepEqual(await position(reviewSwitch), reviewSwitchPosition);
    assert.deepEqual(await position(scanSwitch), scanSwitchPosition);
    await navStatus(assistantNav, true, '本机运行中');
    await scanSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review:true, scan:true });
    await button('关闭个人助手').click();
    await ready();
    await navStatus(assistantNav, false, '本机已关闭');
    assert.equal(await reviewSwitch.isChecked(), false);
    assert.equal(await scanSwitch.isChecked(), false);
    await button('开启个人助手').click();
    await ready();
    assert.equal(await reviewSwitch.isChecked(), true);
    assert.equal(await scanSwitch.isChecked(), true);
    await reviewSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review:false, scan:true });
    await scanSwitch.click();
    await ready();
    const stopped = await assistantState();
    assert.deepEqual(stopped.workers, { review:false, scan:false });
    assert.equal(stopped.config.enabled, false);
    assert.equal(stopped.config.frequency, 'daily');
    assert.equal(stopped.config.pollMinutes, 45);
    assert.equal(await reviewTrigger.isEnabled(), true);
    assert.equal(await questionTrigger.isEnabled(), true);
    await scanSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review:false, scan:true });
    await scanSwitch.click();
    await ready();
    await button('预览 PR').click();
    await page.getByRole('heading', { name:'待分享', level:1 }).waitFor();
    await button('首页').click();
    await homeHeading.waitFor();
    const scenarios = [
      ['第一次提交改动', '看项目约定', '知识库'],
      ['记下这次管用的办法', '打开草稿', '待分享'],
      ['我试出来的和原文不一样', '打开原文', '知识库'],
      ['请同事帮我试试', '写下我的问题', '团队求证'],
      ['有哪些问题等我回答', '看分给我的问题', '团队求证'],
      ['把经验用在手头的事上', '找相关经验', '知识库'],
    ];
    await page.getByRole('heading', { name: '快速开始', level: 2 }).waitFor();
    await button('浏览知识库').click();
    await page.getByRole('heading', { name: '知识库', level: 1, exact: true }).waitFor();
    await button('首页').click();
    await homeHeading.waitFor();
    const workflows = page.locator('.home-workflow');
    assert.equal(await workflows.count(), 3);
    const toggles = workflows.locator('.workflow-toggle');
    assert.deepEqual(await toggles.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['查团队经验', '分享我的做法', '向同事提问']);
    assert.equal(await workflows.getByRole('region').count(), 0);
    await t.test('宽屏和最小窗口中切换快速开始入口时，页头、导航和三个入口位置稳定', async () => {
      for (const width of [1150, 760]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 520), width);
        await page.waitForFunction(w => innerWidth === w, width);
        const anchors = [homeHeading, button('切换项目'), ...await toggles.all()];
        const positions = () => Promise.all(anchors.map(position));
        const before = await positions();
        for (const i of [0, 1, 2, 2]) {
          await toggles.nth(i).click();
          assert.deepEqual(await positions(), before);
        }
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1150, 800));
      await page.waitForFunction(() => innerWidth === 1150 && innerHeight > 520);
    });
    await toggles.nth(0).press('Enter');
    assert.equal(await workflows.nth(0).getByRole('listitem').count(), 2);
    await toggles.nth(1).press('Space');
    assert.equal(await toggles.nth(1).getAttribute('aria-expanded'), 'true');
    assert.equal(await workflows.getByRole('region').count(), 1);
    await toggles.nth(1).press('Enter');
    assert.equal(await workflows.getByRole('region').count(), 0);
    for (const [step, destination, detail] of [
      ['按关键词查找经验', '知识库', ''], ['读原文，确认这次能不能用', '知识库', ' · 核对原文'],
      ['复制提示词，让 Agent 整理草稿', '待分享', ' · 整理经验提示词'], ['选中草稿，预览后提交', '待分享', ' · 草稿列表'], ['查看投稿的审阅进度', '我的投稿', ''],
      ['先搜一搜有没有人问过', '团队求证', ' · 全部'], ['没找到答案，就写下问题', '团队求证', ' · 提问表单'], ['收到回复后，照着试一遍', '团队求证', ' · 我发起的'],
    ]) {
      const flow = workflows.filter({ has: page.locator('.workflow-steps button').filter({ hasText: step }) });
      await flow.locator('.workflow-toggle').click();
      await flow.getByRole('heading', { name: '在 Agent 中使用', exact: true }).waitFor();
      await flow.getByRole('list').getByRole('button', { name: step + ' 转到' + destination + detail, exact: true }).click();
      await page.getByRole('heading', { name: destination, level: 1, exact: true }).waitFor();
      if (step === '复制提示词，让 Agent 整理草稿' || step === '没找到答案，就写下问题') {
        await page.getByRole('dialog').waitFor();
        await page.keyboard.press('Escape');
      }
      if (step === '收到回复后，照着试一遍') assert.equal(await button('我发起的').getAttribute('aria-pressed'), 'true');
      await button('首页').click();
      await homeHeading.waitFor();
    }
    for (const [name, action, destination] of scenarios) {
      const flow = workflows.filter({ has: page.locator('select').getByText(name, { exact: true }) });
      await flow.locator('.workflow-toggle').click();
      await flow.getByRole('combobox').selectOption({ label: name });
      const scenario = page.getByRole('article', { name, exact: true });
      await scenario.getByRole('button', { name: '复制提示词' }).click();
      await scenario.getByText('已复制提示词').waitFor();
      const copied = await app.evaluate(() => globalThis.desktopTestClipboard);
      assert.equal(copied, await scenario.locator('p').innerText());
      assert.match(copied, /^用 SuperWiki 帮我/);
      assert.doesNotMatch(copied, /SKILL\.md|\.agents\//i);
      await scenario.getByRole('button', { name: action, exact: true }).click();
      await page.getByRole('heading', { name: destination, level: 1, exact: true }).waitFor();
      if (action === '看项目约定') assert.equal(await page.locator('.detail .source').innerText(), 'project/index.md');
      if (action === '打开原文') await page.getByText('搜索条目或粘贴原文链接，核对适用条件和实测结果。', { exact: false }).waitFor();
      if (action === '写下我的问题') {
        await page.getByRole('dialog', { name: '向团队提问' }).waitFor();
        await page.keyboard.press('Escape');
      }
      if (action === '看分给我的问题') assert.ok(await page.getByLabel('仅看开放问题').isChecked());
      if (action !== '找相关经验') {
        await button('首页').click();
        await homeHeading.waitFor();
      }
    }
    await page.getByRole('heading', { name: '知识库', level: 1, exact: true }).waitFor();
    await ready();
    const knowledgeHeader = page.locator('.knowledge-header');
    const citationSearch = knowledgeHeader.getByRole('searchbox', { name: '搜索团队知识' });
    const refreshKnowledge = knowledgeHeader.getByRole('button', { name: '刷新知识', exact: true });
    const knowledgeWindowSize = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const size = window.getContentSize();
      window.setContentSize(760, 720);
      return size;
    });
    try {
      await page.waitForFunction(() => innerWidth === 760);
      const titlebar = await page.locator('.workbench-bar').boundingBox();
      for (const control of [citationSearch, refreshKnowledge]) {
        const bounds = await control.boundingBox();
        assert.ok(titlebar && bounds && bounds.y >= titlebar.y + titlebar.height);
        assert.ok(bounds.x + bounds.width <= 760);
      }
      await citationSearch.click();
      assert.ok(await citationSearch.evaluate(element => element === document.activeElement));
    } finally {
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, height);
      }, knowledgeWindowSize);
    }
    assert.match(await page.getByRole('group', { name: '当前项目' }).innerText(), /client/);
    const firstLookup = page.getByRole('region', { name: '首次查阅团队经验' });
    const citationPosition = await position(button('核对 Codex 引用'));
    await firstLookup.getByRole('button', { name: '复制提示词' }).click();
    await firstLookup.getByText('已复制提示词').waitFor();
    assert.deepEqual(await position(button('核对 Codex 引用')), citationPosition);
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), await firstLookup.locator('blockquote').innerText());
    await button('核对 Codex 引用').click();
    await firstLookup.waitFor({ state: 'detached' });
    assert.ok(await citationSearch.evaluate(element => element === document.activeElement));
    await refreshKnowledge.click();
    await ready();
    await page.getByText('把 Codex 回复中的条目链接粘贴到上方搜索框', { exact: false }).waitFor();
    const wiki = (await page.evaluate(() => window.superwiki.project())).snapshot;
    const pinned = 'https://github.com/' + repo + '/blob/' + wiki.commit + '/wiki/project/index.md';
    await citationSearch.fill(pinned);
    assert.equal(await page.locator('.detail .source').innerText(), 'project/index.md');
    const oldLink = pinned.replace(wiki.commit, 'a'.repeat(40));
    await citationSearch.fill(oldLink);
    await page.getByRole('heading', { name: '引用与本地快照的版本不同' }).waitFor();
    assert.equal(await button('打开引用版本').getAttribute('data-value'), oldLink);
    await button('清除搜索').click();
    await button('项目设置').click();
    const connection = page.getByRole('region', { name: '项目连接' });
    await connection.getByText(project, { exact: true }).waitFor();
    await connection.getByText('已同步', { exact: true }).waitFor();
    const memberDir = path.join(project, '.superwiki', 'members', 'demo');
    assert.equal(await connection.getByText('个人目录', { exact: true }).count(), 0);
    assert.equal(await connection.getByText(memberDir, { exact: true }).count(), 0);
    assert.equal(await button('预览个人首页').count(), 0);
    assert.ok((await stat(path.join(memberDir, 'index.md'))).isFile());
    assert.ok((await stat(path.join(memberDir, 'inbox'))).isDirectory());
    const { snapshot } = await page.evaluate(() => window.superwiki.project());
    assert.equal(await connection.locator('time').getAttribute('datetime'), snapshot.syncedAt);
    assert.equal(await connection.getByTitle(snapshot.commit).textContent(), snapshot.commit.slice(0, 12));
    await connection.getByText('@' + await page.evaluate(() => window.superwiki.login()), { exact: true }).waitFor();
    await button('知识库').click();
    await ready();
    await page.locator('article.markdown a').first().click();
    assert.notEqual(await page.locator('.detail .source').innerText(), 'index.md');
    const missing = '没有这一项 C++ & #42';
    await page.getByRole('searchbox').fill(missing);
    await page.getByText('没有匹配的条目').waitFor();
    await button('向团队提问').click();
    const questionDialog = page.getByRole('dialog', { name: '向团队提问' });
    // The search empty state is centered. Its form must keep its own alignment
    // and expose the submit button even at the minimum desktop window size.
    const initialSize = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      const size = window.getContentSize();
      window.setContentSize(760, 520);
      return size;
    });
    try {
      await page.waitForFunction(() => innerWidth === 760);
      const title = questionDialog.getByLabel('问题标题');
      assert.notEqual(await title.evaluate(field => getComputedStyle(field.parentElement).textAlign), 'center');
      assert.ok(await questionDialog.getByRole('button', { name: '提交团队问题' }).evaluate(button => {
        const rect = button.getBoundingClientRect();
        return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
      }));
    } finally {
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, height);
      }, initialSize);
    }
    const checked = await questionDialog.getByLabel('已查阅的知识').inputValue();
    assert.ok(checked.includes(missing));
    await questionDialog.getByRole('button', { name: '取消' }).click();
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).issues ?? [], []);
    await button('清除搜索').click();
    assert.equal(await page.getByRole('searchbox').inputValue(), '');
    await page.getByRole('searchbox').fill('approved project rules');
    assert.equal(await page.locator('.detail .source').innerText(), 'project/index.md');
    await page.getByRole('searchbox').fill('');

    await t.test('从待分享复制提示词，刷新并预览 Agent 留下的完整 Skill', async () => {
      await button('待分享').click();
      await page.getByRole('heading', { name: '还没有待分享的内容' }).waitFor();
      await button('让 Agent 整理本次经验').click();
      const prompt = page.getByRole('textbox', { name: '整理经验提示词' });
      await button('复制提示词').click();
      await button('已复制提示词').waitFor();
      assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), await prompt.inputValue());
      const skill = path.join(project,'.superwiki','drafts','review-ui');
      await mkdir(path.join(skill,'references'),{recursive:true});
      await writeFile(path.join(skill,'SKILL.md'),'# Review UI\n');
      await writeFile(path.join(skill,'references','layout.md'),'# Layout checklist\n');
      await button('返回并刷新草稿').click();
      await ready();
      assert.ok(await button('让 Agent 整理本次经验').isVisible());
      await button('预览分享').click();
      await page.getByRole('dialog').waitFor();
      const preview = await page.getByTestId('preview-body').textContent();
      assert.match(preview,/SKILL.md/);
      assert.match(preview,/references\/layout.md/);
      assert.match(preview,/Layout checklist/);
      await button('继续编辑').click();
      await button('知识库').click();
      await ready();
      await rm(skill,{recursive:true});
    });

    await t.test('一键生成本地示例经验，编辑后可以预览', async () => {
      await button('待分享').click();
      await button('生成示例经验').click();
      const editor = page.getByRole('textbox', { name: '草稿正文' });
      await editor.waitFor();
      const body = await editor.inputValue();
      assert.match(body, /演示用模拟记录/);
      const file = await page.locator('button[data-act="draft"][aria-current="true"]').getAttribute('data-value');
      assert.equal(path.dirname(file), path.join(project, '.superwiki', 'drafts'));
      assert.equal(await readFile(file, 'utf8'), body);
      const edited = body + '\n试用者补充的观察。\n';
      await editor.fill(edited);
      await button('预览分享').click();
      assert.equal(await page.getByTestId('preview-body').textContent(), edited);
      assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
      await button('继续编辑').click();
      await button('知识库').click();
      await ready();
      await rm(file);
    });

    await t.test('知识文件树可折叠、按正文检索并沿链接打开另一目录的同名文件', async () => {
      const editor = path.join(temp, 'wiki-editor');
      await git('clone', '-q', gitdir, editor);
      const coast = '观测/海岸/notes.md';
      const inland = '观测/内陆/notes.md';
      for (const [file, body] of [
        [coast, '# 站点笔记\n\n潮位观测记录。\n\n[内陆对照](../内陆/notes.md)\n'],
        [inland, '# 站点笔记\n\n河谷观测记录。\n'],
        ['members/observer.md', '# 观测成员\n\n负责海况核验。\n\n[现场经验](../观测/海岸/notes.md)\n']
      ]) {
        const target = path.join(editor, 'wiki', file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, body);
      }
      await git('-C', editor, 'add', 'wiki');
      await git('-C', editor, '-c', 'user.name=Editor', '-c', 'user.email=editor@example.invalid',
        'commit', '-qm', '增加两个站点的笔记');
      await git('-C', editor, 'push', '-q', 'origin', 'HEAD:main');
      await button('刷新知识').click();
      await ready();

      const tree = page.locator('[aria-label="知识文件"]');
      const folder = (name) => tree.locator('button[data-act="folder"][data-value="' + name + '"]');
      const file = (name) => tree.locator('button[data-act="article"][data-value="' + name + '"]');
      const article = page.locator('article.markdown');
      const expand = async (name) => {
        if (await folder(name).getAttribute('aria-expanded') === 'false') await folder(name).click();
        assert.equal(await folder(name).getAttribute('aria-expanded'), 'true');
      };
      await expand('观测');
      await expand('观测/海岸');
      await file(coast).click();
      assert.match(await article.innerText(), /潮位观测记录/);
      await folder('观测').click();
      assert.equal(await folder('观测').getAttribute('aria-expanded'), 'false');
      assert.equal(await file(coast).isVisible(), false);

      const search = page.getByRole('searchbox');
      await search.fill('潮位观测');
      assert.equal(await folder('观测').getAttribute('aria-expanded'), 'true');
      assert.equal(await folder('观测/海岸').getAttribute('aria-expanded'), 'true');
      assert.equal(await file(coast).isVisible(), true);
      assert.equal(await folder('观测/内陆').isVisible(), false);

      await article.getByRole('link', { name: '内陆对照' }).click();
      assert.equal(await search.inputValue(), '');
      assert.equal(await folder('观测/内陆').getAttribute('aria-expanded'), 'true');
      assert.match(await file(inland).getAttribute('aria-current'), /^(true|page)$/);
      assert.match(await article.innerText(), /河谷观测记录/);
      assert.equal(await page.locator('.detail .source').innerText(), inland);

      assert.equal(await button('成员目录').count(), 0);
      await search.fill('海况核验');
      assert.equal(await file('members/observer.md').getAttribute('aria-current'), 'page');
      await article.getByText('负责海况核验。').waitFor();
      await article.getByRole('link', { name: '现场经验' }).click();
      await page.getByRole('heading', { name: '知识库', level: 1 }).waitFor();
      assert.match(await article.innerText(), /潮位观测记录/);
    });

    await t.test('从文章直接编辑两份文件，保存、预览差异并创建普通 PR', async () => {
      const originalHost = await readFile(env.GH_STATE, 'utf8');
      const base = (await git('--git-dir', gitdir, 'rev-parse', 'main')).stdout.trim();
      const name = await page.locator('.detail .source').innerText();
      await button('编辑此页').click();
      const surface = page.locator('.monaco-editor .view-lines');
      const replaceText = async value => {
        await surface.click({position:{x:8,y:8}});
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
        await page.keyboard.insertText(value);
      };
      const updated = (await git('--git-dir',gitdir,'show',base+':wiki/'+name)).stdout + '\n补充交接记录。\n';
      await replaceText(updated);
      await button('新建文件').click();
      await page.getByLabel('仓库相对路径').fill('wiki/domains/编辑验收.md');
      await button('保存文件路径').click();
      await ready();
      await replaceText('# 交接说明\n\n请附上恢复轮次。\n');
      await button('保存').click();
      await ready();
      const editorSearch = page.getByLabel('筛选工作区文件');
      const editorSearchPosition = await position(editorSearch);
      await button('隐藏资源管理器').click();
      await page.getByRole('region', { name: '资源管理器' }).waitFor({ state: 'hidden' });
      assert.deepEqual(await position(editorSearch), editorSearchPosition);
      await button('显示资源管理器').click();
      await page.getByRole('region', { name: '资源管理器' }).waitFor();
      if (await button('预览 Markdown').getAttribute('aria-pressed') !== 'true') await button('预览 Markdown').click();
      await page.getByRole('heading', { name: '交接说明' }).waitFor();
      await button('关闭预览').click();
      await page.getByRole('region', { name: 'Markdown 预览' }).waitFor({ state: 'hidden' });
      await button('预览 Markdown').click();
      await page.getByRole('region', { name: 'Markdown 预览' }).waitFor();
      const tabs = page.getByLabel('已打开的文件');
      await tabs.getByTitle('wiki/'+name,{exact:true}).click();
      await surface.getByText(/补充交接记录/).first().waitFor();
      await tabs.getByTitle('wiki/domains/编辑验收.md',{exact:true}).click();
      await page.getByRole('heading', { name: '交接说明' }).waitFor();
      const separator = page.getByRole('separator',{name:'调整资源管理器宽度'});
      const width = Number(await separator.getAttribute('aria-valuenow'));
      await separator.press('ArrowRight');
      assert.equal(Number(await separator.getAttribute('aria-valuenow')),Math.round(width+12));
      await page.keyboard.press(process.platform==='darwin'?'Meta+p':'Control+p');
      const filter=page.getByLabel('筛选工作区文件');
      assert.ok(await filter.evaluate(input=>input===document.activeElement));
      await filter.fill('编辑验收');
      assert.equal(await page.getByRole('navigation',{name:'编辑工作区文件'}).locator('button[aria-current=page]').count(),1);
      await filter.press('Escape');
      await button('删除文件').click();
      await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
      await tabs.getByTitle('wiki/domains/编辑验收.md',{exact:true}).waitFor();
      await button('移动或重命名').click();
      await page.getByLabel('仓库相对路径').fill('wiki/project/交接验收.md');
      await button('保存文件路径').click();
      await ready();
      const disposable = 'wiki/domains/delete-check.md';
      await button('新建文件').click();
      await page.getByLabel('仓库相对路径').fill(disposable);
      await button('保存文件路径').click();
      await tabs.getByTitle(disposable, { exact: true }).waitFor();
      await button('删除文件').click();
      await button('确认删除').click();
      await tabs.getByTitle(disposable, { exact: true }).waitFor({ state: 'detached' });
      await button('返回正式知识').click();
      await ready();
      assert.doesNotMatch(await page.locator('article').innerText(), /补充交接记录/);
      await button('编辑此页').click();
      await ready();
      await surface.getByText(/补充交接记录/).first().waitFor();
      await button('查看改动').click();
      const diff = await page.locator('.wiki-diff').innerText();
      assert.ok(diff.includes('wiki/'+name));
      assert.ok(diff.includes('wiki/project/交接验收.md'));
      assert.ok(!diff.includes('wiki/domains/编辑验收.md'));
      const revision = await page.evaluate(async () => (await window.superwiki.wikiEditor()).revision);
      await page.getByLabel('PR 标题').fill('更新交接文件');
      await writeFile(env.GH_STATE,JSON.stringify({...JSON.parse(originalHost),failNextCreate:true}));
      await button('推送并创建 PR').click();
      await page.getByRole('alert').filter({hasText:/PR 暂时无法创建/}).waitFor();
      const pushed = (await git('--git-dir',gitdir,'for-each-ref','--format=%(objectname)','refs/heads/wiki-edit')).stdout.trim();
      assert.match(pushed,/^[a-f0-9]{40}$/);
      await button('推送并创建 PR').click();
      await button('在 GitHub 查看 PR').waitFor();
      const host = JSON.parse(await readFile(env.GH_STATE,'utf8'));
      const [branch, pr] = Object.entries(host.pulls)[0];
      assert.match(branch, /^wiki-edit\//);
      assert.deepEqual(pr.labels, []);
      assert.equal((await git('--git-dir',gitdir,'rev-parse',branch)).stdout.trim(),pushed);
      assert.equal((await git('--git-dir',gitdir,'rev-parse','main')).stdout.trim(),base);
      assert.equal((await git('--git-dir',gitdir,'show',branch+':wiki/'+name)).stdout,updated);
      assert.match((await git('--git-dir',gitdir,'show',branch+':wiki/project/交接验收.md')).stdout,/恢复轮次/);
      const retried = await page.evaluate(([rev,repo]) => window.superwiki.publishWikiEdit(rev,'更新交接文件',repo),[revision,repo]);
      assert.equal(retried.url,pr.url);
      await writeFile(env.GH_STATE,originalHost);
      await button('返回正式知识').click();
      await ready();
    });

    await t.test('待办随团队提问交接更新，投稿、团队提问和审阅队列分别可查', async () => {
      const baseline = await readFile(env.GH_STATE, 'utf8');
      const host = JSON.parse(baseline);
      const label = name => ({ name });
      const receipt = (kind, status, body) => ({ authorAssociation: 'OWNER', author: { login: 'curator' },
        body: body + '\n<!-- superwiki:curator ' + JSON.stringify({ v: 1, kind, status, input: 'a'.repeat(64) }) + ' -->' });
      const issue = (number, title, author, assignee, state = 'OPEN') => ({ number, title, state, author: { login: author },
        url: `https://github.com/${repo}/issues/${number}`, body: '问题的现场条件与验证要求。',
        assignees: [{ login: assignee }], labels: [label('bounty')], updatedAt: new Date().toISOString(),
        comments: [receipt('bounty', 'assigned', '请核验现场证据。')] });
      const pull = (number, title, author, flags, reviewDecision) => ({ number, title, author: { login: author },
        url: `https://github.com/${repo}/pull/${number}`, state: 'OPEN', headRefName: `submissions/item-${number}`,
        labels: ['superwiki-submission', ...flags].map(label), files: [{ path: 'wiki/project/rules.md' }],
        comments: [receipt('submission', 'review', '需要维护者确认规则适用范围。')], updatedAt: new Date().toISOString(),
        isCrossRepository: false, mergeCommit: null, reviewDecision });
      host.issues = [issue(11, '我发起、同事在查证', 'demo', 'worker'), issue(12, '分派给我的验证', 'worker', 'demo'),
        issue(13, '我发起且曾分派给我', 'demo', 'demo', 'CLOSED'), issue(14, '团队其他问题', 'worker', 'another')];
      host.pulls.mine = pull(21, '我的投稿收到修改请求', 'demo', [], 'CHANGES_REQUESTED');
      host.pulls.review = pull(22, '团队规则待审', 'worker', ['superwiki-review'], 'REVIEW_REQUIRED');
      const items = page.locator('[data-act="activity-item"]');
      const item = (title) => items.filter({ hasText: title });
      const refreshing = page.getByText('正在刷新列表…', { exact: true });
      const go = async (name) => {
        await button(name).click();
        await ready();
      };
      try {
        await app.evaluate(({ Notification, shell }) => {
          const { isSupported } = Notification;
          const { show } = Notification.prototype;
          const { openExternal } = shell;
          globalThis.restoreReminderMocks = () => {
            Notification.isSupported = isSupported;
            Notification.prototype.show = show;
            shell.openExternal = openExternal;
          };
          globalThis.testReminders = [];
          globalThis.openedReminderUrls = [];
          shell.openExternal = async url => { globalThis.openedReminderUrls.push(url); };
          Notification.isSupported = () => false;
          Notification.prototype.show = function () {
            if (this.title === '我的投稿收到修改请求' && !globalThis.failedReminder) {
              globalThis.failedReminder = true;
              setImmediate(() => this.emit('failed', {}, '暂时无法投递'));
              return;
            }
            globalThis.testReminders.push(this.title);
            const confirm = () => {
              this.emit('show');
              this.emit('click');
            };
            if (this.title === '分派给我的验证') globalThis.confirmAssignment = confirm;
            else setImmediate(confirm);
          };
        });
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await go('我的待办');
        await item('分派给我的验证').waitFor();
        assert.equal(await items.count(), 2);
        assert.equal(await item('我发起、同事在查证').count(), 0);
        assert.equal(await button('我的待办').locator('.nav-count').innerText(), '2');
        await item('分派给我的验证').click();
        assert.equal(await button('打开团队问题').getAttribute('data-value'), host.issues[1].url);
        assert.match(await page.getByRole('dialog').innerText(), /问题的现场条件/);
        await go('关闭详情');

        assert.equal(await button('消息').count(), 0);
        await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
        assert.deepEqual(await app.evaluate(() => globalThis.testReminders), []);
        if (process.platform === 'darwin') {
          assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '2');
        }
        await app.evaluate(({ Notification }) => { Notification.isSupported = () => true; });
        await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
        assert.deepEqual(await app.evaluate(() => globalThis.testReminders), ['分派给我的验证']);
        await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
        await app.evaluate(() => globalThis.confirmAssignment());
        await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
        assert.deepEqual((await app.evaluate(() => globalThis.testReminders)).sort(),
          ['分派给我的验证', '我的投稿收到修改请求'].sort());
        assert.deepEqual((await app.evaluate(() => globalThis.openedReminderUrls)).sort(),
          [host.issues[1].url, host.pulls.mine.url].sort());
        const receipts = async () => JSON.parse(await readFile(path.join(data, 'workspaces.json'), 'utf8'))
          .teams.find(team => team.repo === repo).notified;
        assert.deepEqual((await receipts()).sort(), [repo + '#user:demo:12:assigned', repo + '#user:demo:21:changes-requested']);

        await page.clock.install();
        await go('团队求证');
        await item('团队其他问题').waitFor();
        assert.equal(await items.count(), 4);
        await go('知识库');
        await writeFile(env.GH_STATE + '.hold-issues', '1');
        try {
          host.issues[3].title = '团队其他问题已更新';
          await writeFile(env.GH_STATE, JSON.stringify(host));
          await go('团队求证');
          await refreshing.waitFor();
          await item('团队其他问题').waitFor();
          assert.equal(await item('团队其他问题已更新').count(), 0);
          assert.equal(await page.locator('#loading').isVisible(), false);
        } finally {
          await rm(env.GH_STATE + '.hold-issues', { force: true });
        }
        await item('团队其他问题已更新').waitFor();
        host.issues[3].title = '团队其他问题定时更新';
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await page.clock.fastForward(60_000);
        await item('团队其他问题定时更新').waitFor();
        const searchIssues = page.getByRole('searchbox', { name: '搜索团队问题' });
        await searchIssues.fill('团队其他问题定时更新');
        assert.equal(await items.count(), 1);
        await searchIssues.fill('如何验证 #42');
        await page.getByRole('heading', { name: '当前列表没有匹配的问题' }).waitFor();
        await button('向团队提问').click();
        assert.match(await questionDialog.getByLabel('已查阅的知识').inputValue(), /如何验证 #42/);
        await questionDialog.getByLabel('问题标题').fill('如何验证 #42？');
        await questionDialog.getByLabel('需要解决的问题').fill('恢复后需要核对 C++ 输出。');
        await questionDialog.getByLabel('已查阅的知识').fill('读过交接说明。');
        await questionDialog.getByLabel('需要的验证依据').fill('请提供对照记录。');
        const dialogHeading = questionDialog.getByRole('heading').first();
        const dialogPosition = await position(dialogHeading);
        await writeFile(env.GH_STATE, JSON.stringify({ ...host, offline: true }));
        await button('提交团队问题').click();
        await questionDialog.getByRole('alert').filter({ hasText: 'GitHub 暂时无法连接' }).waitFor();
        assert.deepEqual(await position(dialogHeading), dialogPosition);
        assert.equal(await questionDialog.getByLabel('问题标题').inputValue(), '如何验证 #42？');
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await button('提交团队问题').click();
        const receiptDialog = page.getByRole('dialog', { name: '问题已提交' });
        await receiptDialog.waitFor();
        const { issues } = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
        assert.equal(issues.length, 5);
        const created = issues.at(-1);
        assert.deepEqual(created.labels, [label('bounty')]);
        assert.equal(created.title, '[团队提问] 如何验证 #42？');
        assert.equal(created.body, '### 需要解决的问题\n\n恢复后需要核对 C++ 输出。\n\n### 已查阅的知识\n\n读过交接说明。\n\n### 需要的验证依据\n\n请提供对照记录。');
        assert.equal(await receiptDialog.getByRole('button', { name: '打开团队问题' }).getAttribute('data-value'), created.url);
        const indexedLater = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
        await writeFile(env.GH_STATE, JSON.stringify({ ...indexedLater, unindexedIssue: created.number }));
        await receiptDialog.getByRole('button', { name: '跟踪这个问题' }).click();
        const tracked = page.getByRole('dialog', { name: created.title });
        await tracked.waitFor();
        assert.equal(await button('我发起的').getAttribute('aria-pressed'), 'true');
        assert.equal(await tracked.getByRole('button', { name: '打开团队问题' }).getAttribute('data-value'), created.url);
        await button('关闭详情').click();
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await go('刷新');
        await refreshing.waitFor({ state: 'hidden' });
        await item('我发起、同事在查证').waitFor();
        assert.equal(await items.count(), 2);
        assert.equal(await item('分派给我的验证').count(), 0);
        const searchPosition = await position(searchIssues);
        const refreshPosition = await position(button('刷新'));
        await go('分派给我');
        await item('分派给我的验证').waitFor();
        assert.deepEqual(await position(searchIssues), searchPosition);
        assert.deepEqual(await position(button('刷新')), refreshPosition);
        assert.equal(await items.count(), 2);
        assert.equal(await item('我发起且曾分派给我').count(), 1);
        await go('首页');
        await button('向同事提问').click();
        await page.getByRole('combobox', {name: '向同事提问的示例'}).selectOption({label:'有哪些问题等我回答'});
        await go('看分给我的问题');
        await item('分派给我的验证').waitFor();
        assert.ok(await page.getByLabel('仅看开放问题').isChecked());
        assert.equal(await item('我发起且曾分派给我').count(), 0);
        await page.getByLabel('仅看开放问题').uncheck();
        await item('我发起且曾分派给我').waitFor();
        await refreshing.waitFor({ state: 'hidden' });
        await go('知识库');

        host.issues[0].comments.push({ author: { login: 'worker' }, body: '原始复测记录：日志逐字节一致。' });
        host.issues[0].comments.push(receipt('bounty', 'reviewed', '请提问方验证复核结果。'));
        host.issues[1].comments.push({ author: { login: 'demo' }, authorAssociation: 'COLLABORATOR', body: '实测证据已补充。' });
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await writeFile(env.GH_STATE + '.hold-prs', '1');
        try {
          await go('我的待办');
          await refreshing.waitFor();
          await item('分派给我的验证').waitFor();
          assert.equal(await item('我发起、同事在查证').count(), 0);
        } finally {
          await rm(env.GH_STATE + '.hold-prs', { force: true });
        }
        await item('我发起、同事在查证').waitFor();
        assert.equal(await item('分派给我的验证').count(), 0);
        await item('我发起、同事在查证').click();
        assert.equal(await button('打开团队问题').getAttribute('data-value'), host.issues[0].url);
        assert.match(await page.getByRole('dialog').innerText(), /验证复核结果/);
        await button('复制给 Codex').click();
        await button('已复制提示词').waitFor();
        assert.match(await app.evaluate(() => globalThis.desktopTestClipboard), /原始复测记录：日志逐字节一致/);
        await go('关闭详情');

        await go('我的投稿');
        await item('我的投稿收到修改请求').waitFor();
        assert.equal(await items.count(), 1);
        assert.match(await items.innerText(), /我的投稿收到修改请求/);
        assert.equal(await button('维护工具').count(), 0);
        await go('审阅投稿');
        await item('团队规则待审').waitFor();
        assert.equal(await button('查看仓库全部 PR').getAttribute('data-value'), 'https://github.com/' + repo + '/pulls');
        assert.equal(await items.count(), 1);
        await item('团队规则待审').click();
        assert.equal(await button('打开 PR 讨论').getAttribute('data-value'), host.pulls.review.url);
        assert.equal(await button('在 GitHub 查看改动').getAttribute('data-value'), host.pulls.review.url + '/files');
        assert.match(await page.getByRole('dialog').innerText(), /需要维护者确认规则适用范围/);
        await go('关闭详情');
        host.issues[0].state = 'CLOSED';
        host.pulls.mine.reviewDecision = 'APPROVED';
        await writeFile(env.GH_STATE, JSON.stringify(host));
        await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
        assert.deepEqual(await receipts(), []);
        if (process.platform === 'darwin') {
          assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '');
        }
      } finally {
        await writeFile(env.GH_STATE, baseline);
        await app.evaluate(() => globalThis.restoreReminderMocks?.());
      }
    });

    const curatorDir = path.join(env.SUPERWIKI_CURATOR_HOME, repo);
    await mkdir(curatorDir, { recursive: true });
    const assignedAt = '2026-01-03T10:01:00Z';
    await writeFile(path.join(curatorDir, 'status.json'), JSON.stringify({ recent: [{
      kind: 'bounty', number: 42, url: `https://github.com/${repo}/issues/42`,
      status: 'clarification', summary: '请补充运行环境。', at: '2026-01-03T11:00:00Z',
      assignments: [{ id: 8, action: 'assigned', login: 'demo', at: assignedAt }],
    }] }));
    await curatorNav.click();
    await ready();
    await page.getByRole('heading', { name: '团队助手', level: 1 }).waitFor();
    await page.getByText('启动后会在 ' + repo + ' 的原 PR 中整理投稿', { exact: false }).waitFor();
    const recentBounty = page.getByRole('region', { name: '最近处理' }).getByRole('button', { name: /团队提问 #42/ });
    await recentBounty.getByText('请补充运行环境。').waitFor();
    assert.equal(await recentBounty.getByText(/指派给 @demo/).locator('time').getAttribute('datetime'), assignedAt);
    assert.equal(await button('切换项目').count(), 1);
    const curatorHost = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...curatorHost, viewerPermission: 'WRITE' }));
    await t.test('在团队助手中保存 Webhook 配置、验证投递并切回轮询', async () => {
      const { createServer } = await import('node:net');
      const { createHmac } = await import('node:crypto');
      const probe = createServer();
      await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
      const { port } = probe.address();
      await new Promise(resolve => probe.close(resolve));

      const mode = page.getByLabel('触发方式');
      assert.equal(await mode.inputValue(), 'poll');
      await page.getByText('后续轮询间隔为 1 秒。', { exact: false }).waitFor();
      await mode.selectOption('webhook');
      await page.getByLabel('公网 HTTPS 回调地址').fill('https://wiki.example.org/github');
      await page.getByLabel('本机监听端口').fill(String(port));
      const secret = 'desktop-test-key';
      await page.getByLabel('签名密钥').fill(secret);
      await button('保存配置').click();
      await ready();
      await button('项目设置').click();
      await page.getByRole('heading', { name: '项目设置', level: 1 }).waitFor();
      await ready();
      await curatorNav.click();
      await ready();
      assert.equal(await mode.inputValue(), 'webhook');
      assert.equal(await page.getByLabel('签名密钥').inputValue(), '');
      await button('在本机启动团队助手').click();
      await page.getByText('等待首次签名投递（含 ping）').waitFor();
      await navStatus(curatorNav, true, '本机运行中');
      curatorPid = (await page.evaluate(repo => window.superwiki.status(repo), repo)).pid;
      const body = JSON.stringify({ repository: { full_name: repo } });
      const response = await fetch('http://127.0.0.1:' + port + '/github', {
        method: 'POST', body, headers: {
          'x-github-event': 'ping', 'x-github-delivery': 'desktop-ping',
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(body).digest('hex'),
        },
      });
      assert.equal(response.status, 202);
      await page.getByText(/连接已验证 · ping/).waitFor();
      assert.equal(await page.getByText('轮询间隔', { exact: true }).count(), 0);
      const diagnostics = page.getByText('诊断信息', { exact: true });
      const diagnosticsPosition = await position(diagnostics);
      const scanPosition = await position(button('立即补扫'));
      await diagnostics.click();
      assert.deepEqual(await position(diagnostics), diagnosticsPosition);
      assert.deepEqual(await position(button('立即补扫')), scanPosition);
      await page.getByText('desktop-ping', { exact: true }).waitFor();
      await button('立即补扫').click();
      await ready();
      await button('停止本机自动处理').click();
      await button('在本机启动团队助手').waitFor();
      await navStatus(curatorNav, false, '本机尚未运行');
      await mode.selectOption('poll');
    });
    await button('在本机启动团队助手').click();
    await ready();
    await page.getByText('正在运行', { exact: true }).waitFor();
    const status = await page.evaluate((repo) => window.superwiki.status(repo), repo);
    assert.ok(status.pid);
    curatorPid = status.pid;
    const runtime = page.getByRole('region', { name: '本机运行状态' });
    await runtime.getByText('1 秒', { exact: true }).waitFor();
    await runtime.locator('time').waitFor();

    const draft = path.join(project, '.superwiki', 'drafts', 'sample.md');
    const original = '# 实验草稿\r\n\r\n本机确认的内容。\r\n';
    await writeFile(draft, original);
    await button('待分享').click();
    await ready();
    await navStatus(curatorNav, true, '本机运行中');
    const editor = page.getByRole('textbox', { name: '草稿正文' });
    await button('预览分享').click();
    await page.getByRole('dialog').waitFor();
    assert.equal(await page.getByTestId('preview-body').textContent(), original);
    assert.equal(await readFile(draft, 'utf8'), original);
    await button('继续编辑').click();
    await ready();
    await writeFile(env.GH_STATE + '.hold-prs', '1');
    try {
      await button('我的投稿').click();
      await page.getByRole('heading', { name: '我的投稿', level: 1 }).waitFor();
      await page.getByText('正在刷新列表…', { exact: true }).waitFor();
      await ready();
      assert.equal(await editor.count(), 0);
      assert.equal(await readFile(draft, 'utf8'), original);
    } finally {
      await rm(env.GH_STATE + '.hold-prs', { force: true });
    }
    await button('待分享').click();
    await ready();
    await editor.fill(original + '\n第一份编辑。\n');
    await button('预览分享').click();
    await page.getByRole('dialog').waitFor();
    const preview = await page.getByTestId('preview-body').textContent();
    assert.equal(preview, await readFile(draft, 'utf8'));
    assert.equal(preview, original + '\r\n第一份编辑。\r\n');
    const external = '# 另一位编辑者的更新\n\n这是其他进程改过的正文。\n';
    await writeFile(draft, external);
    await button('确认分享并提交 PR').click();
    await ready();
    await button('投稿失败').click();
    assert.match(await page.locator('#share-panel').getByRole('alert').innerText(), /预览|变更|变化/);
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
    await button('返回草稿').click();
    await ready();
    assert.equal(await editor.inputValue(), external);
    // When a writer races the editor, the recover action preserves the typed copy.
    const diskVersion = external + '外部编辑。\n';
    await writeFile(draft, diskVersion);
    const localVersion = external + '尚未保存的输入。\n';
    await editor.fill(localVersion);
    await button('复制我的编辑并载入磁盘版本').click();
    await ready();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), localVersion);
    assert.equal(await editor.inputValue(), diskVersion);
    await t.test('分享在后台继续，跨页面显示实际阶段和投稿回执', async () => {
      await button('生成示例经验').click();
      await ready();
      await button('预览分享').click();
      const knowledgeSearch = page.getByRole('searchbox', { name: '搜索团队知识' });
      let searchPosition;
      await writeFile(env.GH_STATE + '.hold-prs', '1');
      try {
        await button('确认分享并提交 PR').click();
        await button('正在查询投稿 PR 和分支…').waitFor();
        assert.equal(await page.getByRole('dialog', { name: '确认分享草稿' }).count(), 0);
        assert.equal(await button('预览分享').isDisabled(), true);
        if (process.platform === 'win32') {
          const toast = page.locator('.share-toast-trigger');
          assert.equal(await toast.locator('small').innerText(), await page.locator('.list-button[aria-current="true"] strong').innerText());
          await toast.click();
          const panel = await page.locator('#share-panel').boundingBox();
          const bounds = await toast.boundingBox();
          assert.ok(panel && bounds && panel.y + panel.height <= bounds.y);
          await page.keyboard.press('Escape');
        }
        await button('知识库').click();
        await page.getByRole('heading', { name: '知识库', exact: true }).waitFor();
        assert.equal(await button('正在查询投稿 PR 和分支…').isVisible(), true);
        searchPosition = await position(knowledgeSearch);
      } finally {
        await rm(env.GH_STATE + '.hold-prs', { force: true });
      }
      const submissionReceipt = button('已提交 PR #1');
      await submissionReceipt.waitFor();
      assert.deepEqual(await position(knowledgeSearch), searchPosition);
      await submissionReceipt.click();
      const pulls = Object.values(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls);
      assert.equal(pulls.length, 1);
      assert.equal(await button('打开投稿 PR').getAttribute('data-value'), pulls[0].url);
      assert.equal(await page.getByRole('heading', { name: '知识库', exact: true }).isVisible(), true);
      await page.keyboard.press('Escape');
      await button('待分享').click();
      await ready();
      assert.equal(await editor.inputValue(), diskVersion);
      await button('跟踪这篇投稿').click();
      await page.getByRole('dialog', { name: pulls[0].title }).waitFor();
      assert.equal(await button('打开投稿 PR').getAttribute('data-value'), pulls[0].url);
      await button('关闭详情').click();
      await button('待分享').click();
      await ready();
    });
    await t.test('旧主进程缺少助手接口时提示重启，仍可返回草稿', async () => {
      await app.evaluate(({ ipcMain }) => ipcMain.removeHandler('superwiki:assistant'));
      await button('个人助手').click();
      await page.getByRole('heading', { name: '请重新启动 SuperWiki' }).waitFor();
      await button('待分享').click();
      await ready();
      assert.equal(await editor.inputValue(), diskVersion);
    });
    const last = diskVersion + '关闭前最后一次编辑。\n';
    await editor.fill(last);
    const mainPid = await app.evaluate(() => process.pid);
    await app.evaluate(({ BrowserWindow }) => {
      setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    });
    // Playwright waits for its launcher's stdio to close. On Windows a detached
    // Curator can retain those pipes after the desktop process has exited.
    const deadline = Date.now() + 10_000;
    for (;;) {
      try { process.kill(mainPid, 0); }
      catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      assert.ok(Date.now() < deadline, '关闭窗口后 Electron 主进程仍在运行');
      await delay(50);
    }
    openApps.delete(app);
    assert.equal(await readFile(draft, 'utf8'), last);
    assert.doesNotThrow(() => process.kill(curatorPid, 0), '窗口关闭后 Curator 仍独立运行');

    await t.test('重启后回到当前项目的首页，保留接入说明和本地草稿', async () => {
      const session = await openProfile(data);
      await session.page.getByRole('heading', { name: '团队知识库', level: 1, exact: true }).waitFor();
      await session.page.getByRole('button', { name: '知识库', exact: true }).click();
      assert.equal(await session.page.locator('.detail .source').innerText(), 'index.md');
      const home = await session.page.evaluate(() => window.superwiki.home());
      assert.deepEqual(home.project, { dir: project, repo, personal: true });
      assert.deepEqual(home.team, configured.team);
      assert.equal(await readFile(draft, 'utf8'), last);
      await writeFile(env.GH_STATE + '.offline-prs', '1');
      try {
        await session.page.getByRole('button', { name: '审阅投稿', exact: true }).click();
        await session.page.getByText(/GitHub 暂时不可读 · 上次刷新/).waitFor();
        await session.page.getByRole('button', { name: /团队规则待审/ }).waitFor();
      } finally {
        await rm(env.GH_STATE + '.offline-prs', { force: true });
      }
      await session.app.close();
    });

    await t.test('仅管理 Wiki 的旧配置可以接入检出，过期的并发操作不会覆盖选择', async () => {
      const profile = path.join(temp, 'admin');
      await mkdir(profile);
      await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify({
        project: null, team: configured.team, notified: []
      }));
      const session = await openProfile(profile);
      await session.page.getByRole('heading', { name: '项目设置', level: 1 }).waitFor();
      const dirs = ['concurrent-a', 'concurrent-b'].map(name => path.join(temp, name));
      for (const dir of dirs) await git('init', '-q', dir);
      const results = await session.page.evaluate(async ({ dirs, repo }) =>
        (await Promise.allSettled(dirs.map(dir => window.superwiki.join(dir, repo)))).map(item => item.status),
        { dirs, repo });
      assert.deepEqual([...results].sort(), ['fulfilled', 'rejected']);
      const stored = JSON.parse(await readFile(path.join(profile, 'workspaces.json'), 'utf8'));
      assert.deepEqual(stored.active, { dir: dirs[results.indexOf('fulfilled')], repo });
      await assert.rejects(stat(path.join(dirs[results.indexOf('rejected')], '.superwiki')), { code: 'ENOENT' });
      const closed = session.app.waitForEvent('close');
      await session.app.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].destroy()); });
      await closed;
    });

    await t.test('旧配置升级、多检出和跨 Wiki 切换、移除与重新打开', async () => {
      const profile = path.join(temp, 'multi');
      await mkdir(profile);
      await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify({
        project: { dir: project, repo }, team: configured.team, adminMode: true, notified: [repo + '#1']
      }));
      const session = await openProfile(profile);
      const page = session.page;
      const button = name => page.getByRole('button', { name, exact: true });
      const heading = name => page.getByRole('heading', { name, level: 1, exact: true }).waitFor();
      const addCheckout = async (dir, wiki) => {
        await button('切换项目').click();
        await button('添加项目').click();
        await page.getByRole('button', { name: /^加入已有知识库/ }).click();
        await page.getByLabel('团队知识库地址').fill(wiki);
        await page.getByLabel('本地代码项目').fill(dir);
        await button('加入并同步').click();
        await heading('团队知识库');
      };
      const pick = async (wiki, dir) => {
        await page.getByRole('region', { name: wiki, exact: true }).getByRole('button').filter({ hasText: dir }).click();
        await heading('团队知识库');
      };
      await heading('团队知识库');
      const switcher = page.getByRole('complementary').getByRole('button', { name: '切换项目' });
      const popup = page.getByRole('dialog', { name: '切换项目' });
      for (const width of [1150, 780]) {
        await session.app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 720), width);
        await switcher.focus();
        await page.keyboard.press('Enter');
        await popup.waitFor();
        const trigger = await switcher.boundingBox();
        const panel = await popup.boundingBox();
        assert.ok(trigger.x < 24 && trigger.y > 600);
        assert.ok(panel.y >= 0 && panel.y + panel.height <= trigger.y);
        assert.ok(Math.abs(panel.x - trigger.x) <= 1);
        assert.equal(await popup.locator('button[aria-current="true"]').evaluate(el => el === document.activeElement), true);
        await page.keyboard.press('Escape');
        await popup.waitFor({ state: 'hidden' });
        assert.equal(await switcher.evaluate(el => el === document.activeElement), true);
        await heading('团队知识库');
      }
      const stored = JSON.parse(await readFile(path.join(profile, 'workspaces.json'), 'utf8'));
      assert.equal(stored.version, 2);
      assert.deepEqual(stored.teams[0].notified, [repo + '#1']);
      const filename = path.basename(draft);
      const oldPreview = await page.evaluate(async file => (await window.superwiki.preview(file)).token, filename);
      await addCheckout(otherDir, repo);
      const secondDraft = path.join(otherDir, '.superwiki/drafts', filename);
      await writeFile(secondDraft, '# Second checkout\n');
      await button('待分享').click();
      const editor = page.getByLabel('草稿正文');
      await editor.waitFor();
      await writeFile(secondDraft, '# 其他进程的修改\n');
      await editor.fill('# 尚未保存');
      await button('切换项目').click();
      await popup.getByRole('region', { name: repo }).getByRole('button').filter({ hasText: project }).click();
      await page.getByText('编辑尚未保存', { exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await popup.waitFor({ state: 'hidden' });
      assert.equal(await editor.inputValue(), '# 尚未保存');
      assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, otherDir);
      await button('复制我的编辑并载入磁盘版本').click();
      await page.waitForFunction(() => document.querySelector('textarea.draft-editor')?.value === '# 其他进程的修改\n');
      await editor.fill('# 从第二个目录保存');
      await button('切换项目').click();
      await pick(repo, project);
      await assert.rejects(page.evaluate(token => window.superwiki.publish(token), oldPreview), /预览已过期/);
      assert.equal(await readFile(secondDraft, 'utf8'), '# 从第二个目录保存');
      assert.equal(await readFile(draft, 'utf8'), last);
      const thirdDir = path.join(temp, 'third-project');
      await git('init', '-q', thirdDir);
      await git('config', '--file', env.GIT_CONFIG_GLOBAL, '--add', 'url.' + gitdir + '.insteadOf', 'https://github.com/' + otherRepo + '.git');
      await addCheckout(thirdDir, otherRepo);
      assert.equal(await button('维护工具').count(), 0);
      const home = await page.evaluate(() => window.superwiki.home());
      assert.deepEqual(home.teams, [{ repo, dirs: [project, otherDir] }, { repo: otherRepo, dirs: [thirdDir] }]);
      await page.reload();
      await heading('团队知识库');
      assert.equal((await page.evaluate(() => window.superwiki.home())).project.dir, thirdDir);

      // A delayed operation from this document must fail after a selection change.
      await page.evaluate(async selection => { await window.superwiki.switchProject(selection); }, { repo, dir: project });
      await assert.rejects(page.evaluate(file => window.superwiki.save(file, 'wrong', ''), filename), /当前项目已切换/);
      await page.reload();
      await heading('团队知识库');
      await button('项目设置').click();
      const remove = page.getByRole('region', { name: '移除本地项目' }).getByRole('button', { name: '从工作台移除', exact: true });
      const confirmation = page.getByRole('dialog', { name: '从工作台移除此项目？' });
      await remove.click();
      await confirmation.getByText(project, { exact: true }).waitFor();
      const cancel = confirmation.getByRole('button', { name: '取消', exact: true });
      assert.equal(await cancel.evaluate(element => document.activeElement === element), true);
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
      for (const [wiki, dir] of [[repo, project], [repo, otherDir], [otherRepo, thirdDir]]) {
        await button('项目设置').click();
        assert.match(await page.getByRole('region', { name: '项目连接' }).innerText(), new RegExp(wiki));
        await remove.click();
        await confirmation.getByRole('button', { name: '确认移除', exact: true }).click();
        if (dir === project) await pick(repo, otherDir);
        if (dir === otherDir) await pick(otherRepo, thirdDir);
      }
      await heading('SuperWiki');
      assert.deepEqual((await page.evaluate(() => window.superwiki.home())).teams, []);
      await session.app.close();
    });

    await t.test('重启后可从侧边栏打开审阅投稿和团队助手', async () => {
      await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [], viewerPermission: 'WRITE' }));
      const session = await openProfile(data);
      const page = session.page;
      await page.getByRole('button', { name: '审阅投稿', exact: true }).click();
      await page.getByRole('heading', { name: '暂无待审阅投稿' }).waitFor();
      await page.locator('#loading').waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('navigation', { name: '我的工作' }).count(), 1);
      const curator = page.getByRole('navigation', { name: '团队知识' }).getByRole('button', { name: '团队助手', exact: true });
      await navStatus(curator, true, '本机运行中');
      await curator.press('Enter');
      await page.getByRole('heading', { name: '团队助手', level: 1 }).waitFor();
      await page.getByText('正在运行', { exact: true }).waitFor();
      assert.equal((await page.evaluate(repo => window.superwiki.start(repo), repo)).pid, curatorPid);
      await assert.rejects(page.evaluate(repo => window.superwiki.start(repo), otherRepo), /已绑定/);
      await session.app.close();
    });
  }
);
