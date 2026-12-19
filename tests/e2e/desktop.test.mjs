import { desktopFixture } from './desktop-fixture.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';

const runShell = promisify(exec);

test(
  '实际 Electron 接入、Markdown 浏览、草稿外部变更保护，以及退出时自动保存',
  { timeout: 600_000 },
  async (t) => {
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
    });
    const { temp, git, repo, env, data, project, openProfile, openApps } = await desktopFixture(t);
    const { app, page } = await openProfile(data);
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate;
      Menu.buildFromTemplate = function (template) {
        const menu = build.call(this, template);
        if (template.some((item) => item.label === '打开 SuperWiki')) globalThis.testAssistantMenu = menu;
        return menu;
      };
    });
    if (process.platform === 'win32') {
      await page.keyboard.press('Alt');
      assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()), null);
    }
    const button = (name) => page.getByRole('button', { name, exact: true });
    const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
    const settingsSaved = () => page.getByText('正在保存设置…', { exact: true }).waitFor({ state: 'hidden' });
    const position = (locator) =>
      locator.evaluate((element) => {
        const { x, y, width } = element.getBoundingClientRect();
        return { x, y, width };
      });
    await page.getByText('本机环境与更新', { exact: true }).click();
    await page.getByText(/gh version .*demo/).waitFor();
    const diagnostics = await page.evaluate(() => window.superwiki.diagnostics());
    assert.ok(path.isAbsolute(diagnostics.find((tool) => tool.tool === 'git').path));
    assert.equal(diagnostics.find((tool) => tool.tool === 'gh').login, 'demo');
    const loginError = env.GH_STATE + '.login-error';
    for (const [failure, expected] of [
      ['gh: API rate limit exceeded for user (HTTP 403)', /GitHub API 请求已达限额/],
      ['gh: Bad credentials (HTTP 401)', /请在终端运行 gh auth login/],
      ['error connecting to api.github.com', /请在终端运行 gh api user/],
    ]) {
      await writeFile(loginError, failure);
      await button('检查本机环境').click();
      await page.getByText(expected).waitFor();
      assert.equal(await button('连接并同步').isDisabled(), true);
    }
    await rm(loginError);
    await button('检查本机环境').click();
    await page.getByText(/gh version .*demo/).waitFor();
    // The empty-repo form is available while diagnostics run.
    await writeFile(env.GH_STATE + '.delay-login', '1');
    await page.getByRole('button', { name: /^创建团队知识库/ }).click();
    await page.getByRole('radio', { name: '使用已有仓库' }).check();
    await page.getByLabel('团队知识库地址').fill(repo);
    await rm(env.GH_STATE + '.delay-login');
    await button('初始化仓库').click();
    await button('添加项目').click();
    await page.getByLabel('项目名称').fill('storefront');
    await button('创建项目').click();
    await page.getByText('下一步：选择本地项目仓库').waitFor();
    if (process.platform === 'darwin') {
      await page.getByText('本机环境与更新', { exact: true }).click();
      const size = await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0];
        const previous = window.getContentSize();
        window.setContentSize(760, 520);
        return previous;
      });
      await page.waitForFunction(() => innerHeight === 520);
      const scrolled = await page.locator('.welcome').evaluate((form) => {
        form.scrollTop = form.scrollHeight;
        return form.scrollTop;
      });
      assert.ok(scrolled > 0);
      assert.equal((await page.locator('.welcome > .chrome').boundingBox()).y, 0);
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        size,
      );
    }
    await app.evaluate(({ dialog }) => {
      const original = dialog.showOpenDialog;
      globalThis.restoreDirectoryPicker = () => {
        dialog.showOpenDialog = original;
      };
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    try {
      await button('选择本地仓库').click();
      await ready();
      assert.equal(await button('连接并同步').isDisabled(), true);
      await app.evaluate(({ dialog }, dir) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
      }, project);
      await button('选择本地仓库').click();
      await ready();
      await page.getByText(project, { exact: true }).waitFor();
    } finally {
      await app.evaluate(() => globalThis.restoreDirectoryPicker());
    }
    // An unusable Skill destination must never block connecting or entering the project.
    const skillDir = path.join(project, '.agents', 'skills', 'superwiki');
    await mkdir(path.dirname(skillDir), { recursive: true });
    await writeFile(skillDir, 'occupied');
    await button('连接并同步').click();
    await button('安装 Skill').click();
    await page.locator('.skill-setup [role="alert"]').waitFor();
    await button('进入项目').click();
    await button('设置').click();
    await page.getByRole('heading', { name: '设置', level: 1 }).waitFor();
    await ready();
    assert.equal(
      await page.getByRole('link', { name: repo }).getAttribute('href'),
      'https://github.com/' + repo,
    );
    // Let Chromium report Electron's native theme instead of Playwright's default light scheme.
    await page.emulateMedia({ colorScheme: null });
    await page.getByRole('tab', { name: '本机', exact: true }).click();
    const appearance = page.getByRole('combobox', { name: '外观' });
    assert.equal(await appearance.inputValue(), 'system');
    for (const value of ['dark', 'system', 'light']) {
      await appearance.selectOption(value);
      await page.waitForFunction(
        (value) => window.superwiki.appearance().then((mode) => mode === value),
        value,
      );
      // The settings value can be visible before the main process finishes
      // applying the theme. The controlled select is enabled again after IPC.
      await appearance.and(page.locator(':enabled')).waitFor();
      assert.equal(await appearance.inputValue(), value);
      assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), value);
      if (value !== 'system')
        await page.waitForFunction(
          (value) => getComputedStyle(document.documentElement).colorScheme === value,
          value,
        );
    }
    await page.getByRole('tab', { name: '当前项目', exact: true }).click();
    await rm(skillDir);
    assert.equal((await page.evaluate(() => window.superwiki.projectSkillStatus())).needsInstall, true);
    await button('安装 Skill').click();
    await page.getByText('已安装', { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.superwiki.projectSkillStatus())).needsInstall, false);
    const onboarding = page.getByRole('textbox', { name: '成员接入说明' });
    const configured = await page.evaluate(() => window.superwiki.home());
    assert.equal(await button('配置团队自动化').count(), 0);
    const curatorNav = page
      .getByRole('navigation', { name: '团队维护' })
      .getByRole('button', { name: '团队自动化', exact: true });
    const assistantNav = page
      .getByRole('navigation', { name: '我的工作' })
      .getByRole('button', { name: '个人自动化', exact: true });
    const navStatus = async (entry, running, description) => {
      await entry
        .and(entry.page().locator(`[aria-description=${JSON.stringify(description)}]`))
        .locator(`.nav-status[data-running="${running}"]`)
        .waitFor();
    };
    await navStatus(curatorNav, false, '团队自动化已关闭');
    await curatorNav.click();
    await page.getByRole('heading', { name: '团队自动化', level: 1 }).waitFor();
    assert.equal(await curatorNav.getAttribute('aria-current'), 'page');
    await page.getByText(/只由一位维护者/).waitFor();
    await page.getByRole('switch', { name: '自动合入成员 PR', checked: false }).waitFor();
    await button('设置').click();
    await ready();
    const desktopInstructions = await onboarding.inputValue();
    assert.ok(desktopInstructions.includes('https://github.com/ARSI-LAB/superwiki#安装'));
    assert.ok(desktopInstructions.includes('选择本地项目仓库'));
    const cliPrompt = await page.evaluate(() => window.superwiki.memberPrompt());
    assert.ok(desktopInstructions.includes(cliPrompt));
    assert.equal(await onboarding.isEditable(), false);
    await app.evaluate(({ clipboard }) => {
      clipboard.writeText = (text) => {
        globalThis.desktopTestClipboard = text;
      };
    });
    const onboardingRegion = page.getByRole('region', { name: '成员接入' });
    await onboardingRegion.getByRole('button', { name: '复制提示词' }).click();
    await onboardingRegion.getByRole('button', { name: '已复制提示词' }).waitFor();
    const copiedPrompt = await app.evaluate(() => globalThis.desktopTestClipboard);
    assert.equal(copiedPrompt, desktopInstructions);
    const modes = onboardingRegion.getByRole('tablist', { name: '接入方式' });
    const desktopTab = modes.getByRole('tab', { name: '桌面客户端 + CLI' });
    const cliTab = modes.getByRole('tab', { name: '仅 CLI' });
    assert.equal(await desktopTab.getAttribute('aria-selected'), 'true');
    await desktopTab.press('ArrowRight');
    assert.equal(await cliTab.getAttribute('aria-selected'), 'true');
    assert.ok(await onboardingRegion.getByRole('tabpanel', { name: '仅 CLI' }).isVisible());
    assert.equal(await onboarding.inputValue(), cliPrompt);
    assert.doesNotMatch(cliPrompt, /桌面客户端/);
    await onboardingRegion.getByRole('button', { name: '复制提示词' }).click();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), cliPrompt);
    await desktopTab.click();
    assert.equal(await onboarding.inputValue(), desktopInstructions);
    assert.ok(await onboarding.evaluate((element) => element.scrollHeight <= element.clientHeight + 1));
    await t.test('从复制的提示词接入，验证成员 Skill 并用桌面打开同一检出', async () => {
      const checkout = path.join(temp, 'member via prompt');
      const download = path.join(temp, 'member-download');
      await mkdir(download);
      await git('init', '-q', checkout);
      const prefix = path.join(temp, 'member-prefix');
      const windows = process.platform === 'win32';
      const memberEnv = {
        ...env,
        npm_config_prefix: prefix,
        npm_config_cache: path.join(temp, 'npm-cache'),
        PATH: path.join(prefix, windows ? '' : 'bin') + path.delimiter + env.PATH,
      };
      const joinCommand = copiedPrompt.split('\n').find((line) => line.startsWith('superwiki project join '));
      assert.ok(joinCommand);
      const invoke = async (command, cwd = checkout) =>
        (await runShell(command, { env: memberEnv, cwd })).stdout.trim();
      assert.equal(await realpath(await invoke('git rev-parse --show-toplevel')), await realpath(checkout));
      await invoke('gh auth status --active --hostname github.com');
      await invoke('gh repo view ' + repo);
      const cliDir = fileURLToPath(new URL('../../apps/cli', import.meta.url));
      const [archive] = JSON.parse(
        await invoke(`npm pack --offline --ignore-scripts --json "${cliDir}"`, download),
      );
      await invoke(`npm install --global --offline --ignore-scripts "./${archive.filename}"`, download);
      const joined = JSON.parse(await invoke(joinCommand));
      const snapshot = joined.snapshot;
      assert.equal(joined.projectDir, await realpath(checkout));
      assert.equal(joined.repo, repo);
      assert.equal(
        joined.memberDir,
        path.join(
          joined.projectDir,
          '.superwiki',
          'projects',
          'example',
          'team-wiki',
          'storefront',
          'members',
          'demo',
        ),
      );
      assert.equal(
        joined.skillPath,
        path.join(joined.projectDir, '.agents', 'skills', 'superwiki', 'SKILL.md'),
      );
      assert.match(await readFile(path.join(joined.memberDir, 'index.md'), 'utf8'), /@demo/);
      const skill = await readFile(joined.skillPath, 'utf8');
      assert.match(skill, /name: superwiki/);
      assert.match(skill, /superwiki wiki sync --json/);
      assert.match(
        await readFile(path.join(path.dirname(joined.skillPath), 'draft-template.md'), 'utf8'),
        /\S/,
      );
      assert.equal(snapshot.stale, false);
      for (const index of ['PROJECT.md', 'rule/index.md'])
        assert.match(await readFile(path.join(snapshot.root, index), 'utf8'), /^# /m);

      const { app: client, page: memberPage } = await openProfile(path.join(temp, 'member-from-prompt'));
      try {
        await client.evaluate(({ dialog }, dir) => {
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
        }, checkout);
        await memberPage.getByRole('button', { name: /^选择本地仓库/ }).click();
        await memberPage.getByRole('heading', { name: '团队知识库', level: 1 }).waitFor();
        const desktopProject = await memberPage.evaluate(() => window.superwiki.project());
        assert.equal(desktopProject.projectDir, joined.projectDir);
        assert.equal(desktopProject.repo, joined.repo);
        assert.equal(desktopProject.snapshot.commit, snapshot.commit);
        await memberPage.getByRole('button', { name: '知识库', exact: true }).click();
        assert.equal(await memberPage.locator('.detail .source').innerText(), 'PROJECT.md');
        await memberPage.getByRole('button', { name: '设置', exact: true }).click();
        const memberPrompt = memberPage.getByRole('textbox', { name: '成员接入说明' });
        await memberPrompt.waitFor();
        assert.equal(await memberPrompt.inputValue(), copiedPrompt);
        assert.ok(await memberPrompt.evaluate((element) => element.scrollHeight <= element.clientHeight + 1));
      } finally {
        await client.close();
      }
    });
    const otherRepo = 'example/second-wiki';
    const beforeReader = await readFile(env.GH_STATE, 'utf8');
    const question = {
      number: 81,
      title: '只读团队问题',
      body: '验证日志',
      state: 'OPEN',
      labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
      comments: [
        {
          author: { login: 'curator' },
          authorAssociation: 'COLLABORATOR',
          body:
            '请复查日志。\n\n<!-- superwiki:curator ' +
            JSON.stringify({
              v: 1,
              kind: 'bounty',
              status: 'unclaimed',
              input: 'a'.repeat(64),
            }) +
            ' -->',
        },
      ],
      author: { login: 'demo' },
      assignees: [],
      url: 'https://github.com/' + repo + '/issues/81',
      updatedAt: new Date().toISOString(),
    };
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(beforeReader), issues: [question] }));
    await button('首页').click();
    const homeHeading = page.getByRole('heading', { name: '团队知识库', level: 1 });
    await homeHeading.waitFor();
    await ready();
    const readerBinding = await page.evaluate(() => window.superwiki.project());
    assert.equal(readerBinding.memberLogin, 'demo');
    assert.ok(readerBinding.snapshot.commit);

    await button('团队问答').click();
    await page.getByRole('button', { name: /只读团队问题/ }).click();
    await page.getByRole('dialog').getByText('验证日志', { exact: true }).waitFor();
    const detail = await page.evaluate(() => window.superwiki.getBounty(81));
    assert.equal(detail.author, 'demo');
    assert.equal(detail.state, 'unassigned');
    await page.getByRole('dialog').getByText('未分派', { exact: true }).waitFor();
    question.assignees = [{ login: 'volunteer' }];
    await writeFile(env.GH_STATE, JSON.stringify({ ...JSON.parse(beforeReader), issues: [question] }));
    assert.equal((await page.evaluate(() => window.superwiki.getBounty(81))).state, 'assigned');
    for (const field of ['authoredByMe', 'assignedToMe', 'myAction']) assert.ok(!(field in detail));
    await button('关闭详情').click();
    await writeFile(env.GH_STATE, beforeReader);
    await navStatus(assistantNav, false, '个人自动化已关闭');
    await button('个人自动化').click();
    await ready();
    await button('运行记录').waitFor();
    assert.equal(await page.getByRole('heading', { name: '任务运行历史' }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: /待确认回复/ }).count(), 0);
    assert.equal(await page.getByRole('region', { name: '团队自动化', exact: true }).count(), 0);
    assert.equal(await button('管理团队自动化').count(), 0);
    assert.equal(await page.getByRole('region', { name: '同步记忆', exact: true }).count(), 0);
    const dreamingPanel = page.getByRole('region', { name: '从 Agent 会话整理经验', exact: true });
    const reviewTrigger = button('整理单个会话');
    const previousClipboard = await app.evaluate(() => globalThis.desktopTestClipboard);
    await reviewTrigger.click();
    const promptDialog = page.getByRole('dialog', { name: '整理单个会话' });
    await promptDialog.getByRole('button', { name: '发给原 Agent 整理' }).click();
    const previewText = await promptDialog.getByRole('textbox', { name: '总结会话提示词' }).inputValue();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), previousClipboard);
    await promptDialog.getByRole('button', { name: '复制提示词' }).click();
    await promptDialog.getByRole('button', { name: '已复制提示词' }).waitFor();
    const dreamPrompt = await app.evaluate(() => globalThis.desktopTestClipboard);
    assert.equal(dreamPrompt, previewText);
    await promptDialog.getByRole('button', { name: '关闭' }).click();
    await promptDialog.waitFor({ state: 'detached' });
    assert.ok(dreamPrompt.includes(project));
    assert.match(dreamPrompt, /当前会话/);
    assert.match(dreamPrompt, /superwiki project status --json.*draftDir/);
    const bountyPanel = page.getByRole('region', { name: '跟进 Issue 和 PR', exact: true });
    const [dreamingBounds, bountyBounds] = await Promise.all([
      dreamingPanel.boundingBox(),
      bountyPanel.boundingBox(),
    ]);
    assert.ok(dreamingBounds && bountyBounds);
    assert.equal(bountyBounds.x, dreamingBounds.x);
    assert.ok(bountyBounds.y >= dreamingBounds.y + dreamingBounds.height);
    assert.equal(await page.getByRole('group', { name: '运行频率' }).count(), 0);
    await dreamingPanel.getByRole('button', { expanded: false }).press('Enter');
    await bountyPanel.getByRole('button', { expanded: false }).click();
    const questionTrigger = bountyPanel.getByRole('button', { name: '运行一次', exact: true });
    await writeFile(loginError, 'gh: Bad credentials (HTTP 401)');
    await questionTrigger.click();
    const lastFailure = page.locator('.automation-error summary').filter({ hasText: '跟进分派事项失败' });
    await lastFailure.waitFor();
    await lastFailure.click();
    assert.match(await page.locator('.automation-error p').innerText(), /gh|账号|登录/i);
    assert.equal(await page.locator('.assistant-feedback [role="alert"]').count(), 1);
    await rm(loginError);
    await page.locator('.assistant-feedback').getByRole('button', { name: '重试' }).click();
    await ready();
    await lastFailure.waitFor({ state: 'detached' });
    await button('运行记录').click();
    const history = page.getByRole('region', { name: '任务运行历史' });
    await history.locator('summary').filter({ hasText: '已完成' }).first().waitFor();
    const failedRun = history
      .locator('details')
      .filter({ has: page.locator('summary', { hasText: '失败' }) })
      .first();
    await failedRun.locator('summary').click();
    assert.doesNotMatch(await failedRun.locator('summary').innerText(), /Bad credentials/i);
    assert.match(await failedRun.locator('.assistant-run-detail').innerText(), /gh|账号|登录/i);
    await button('收起记录').click();
    await bountyPanel.locator('time[datetime]').first().waitFor();
    assert.equal(await button('开启个人自动化').isVisible(), true);
    const dreamingSwitch = dreamingPanel.getByRole('switch', { name: '自动整理经验' });
    const scanSwitch = bountyPanel.getByRole('switch', { name: '自动跟进分派给我的事项' });
    const assistantState = () => page.evaluate(() => window.superwiki.assistant());
    assert.equal(await dreamingSwitch.isChecked(), false);
    await dreamingPanel.getByRole('button', { name: '立即整理经验' }).click();
    await dreamingPanel.locator('time[datetime]').first().waitFor();
    assert.ok((await assistantState()).progress.reviewManualAt);
    await page.getByRole('region', { name: '整理概览' }).getByText('整理草稿').waitFor();
    await dreamingPanel.getByRole('button', { name: '立即整理经验' }).waitFor();
    assert.equal(await dreamingSwitch.isChecked(), false);
    assert.equal(await scanSwitch.isChecked(), false);
    assert.equal(await page.getByRole('option', { name: '仅手动' }).count(), 0);
    const reviewModes = dreamingPanel.getByRole('group', { name: '运行频率' });
    await reviewModes.getByRole('radio', { name: '每天' }).focus();
    const grid = page.locator('.automation-list');
    const gridTop = await grid.evaluate((el) => el.offsetTop);
    const savingTop = await grid.evaluateHandle((el) => {
      const pending = new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          if (el.parentElement.textContent.includes('正在保存设置…')) {
            observer.disconnect();
            resolve(el.offsetTop);
          }
        });
        observer.observe(el.parentElement, { childList: true, characterData: true, subtree: true });
      });
      return { pending };
    });
    await page.keyboard.press('ArrowRight');
    assert.equal(await savingTop.evaluate(({ pending }) => pending), gridTop);
    await savingTop.dispose();
    await settingsSaved();
    assert.equal(await grid.evaluate((el) => el.offsetTop), gridTop);
    assert.equal(await reviewModes.getByRole('radio', { name: '按间隔' }).isChecked(), true);
    assert.equal(await bountyPanel.getByRole('radio', { name: '按间隔' }).isChecked(), true);
    await dreamingPanel.getByLabel('间隔（分钟）').fill('12');
    await bountyPanel.getByLabel('间隔（分钟）').fill('45');
    await bountyPanel.getByLabel('间隔（分钟）').press('Enter');
    await settingsSaved();
    assert.equal((await assistantState()).config.frequency, 'interval');
    assert.equal((await assistantState()).config.reviewMinutes, 12);
    assert.equal((await assistantState()).config.pollMinutes, 45);
    assert.equal(await dreamingSwitch.isChecked(), false);
    await dreamingSwitch.focus();
    const switchPosition = await position(dreamingSwitch);
    await page.keyboard.press('Space');
    await ready();
    const reviewOnly = await assistantState();
    assert.equal(reviewOnly.config.reviewMinutes, 12);
    assert.equal(reviewOnly.config.frequency, 'interval');
    assert.deepEqual(reviewOnly.workers, { review: true, scan: false });
    assert.deepEqual(await position(dreamingSwitch), switchPosition);
    await navStatus(assistantNav, true, '本机运行中');
    await scanSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review: true, scan: true });
    await button('个人自动化更多操作').click();
    await button('关闭个人自动化').click();
    await ready();
    await navStatus(assistantNav, false, '个人自动化已关闭');
    assert.equal(await dreamingSwitch.isChecked(), false);
    assert.equal(await scanSwitch.isChecked(), false);
    await button('开启个人自动化').click();
    await dreamingPanel.getByRole('switch', { name: '自动整理经验', checked: true }).waitFor();
    await bountyPanel.getByRole('switch', { name: '自动跟进分派给我的事项', checked: true }).waitFor();
    await dreamingSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review: false, scan: true });
    await scanSwitch.click();
    await ready();
    const stopped = await assistantState();
    assert.deepEqual(stopped.workers, { review: false, scan: false });
    assert.equal(stopped.config.enabled, false);
    assert.equal(stopped.config.frequency, 'interval');
    assert.equal(stopped.config.pollMinutes, 45);
    assert.equal(await reviewModes.getByRole('radio', { name: '按间隔' }).isChecked(), true);
    await bountyPanel.getByRole('radio', { name: '每天' }).check();
    await bountyPanel.getByLabel('本机时间').fill('09:25');
    await bountyPanel.getByLabel('本机时间').press('Enter');
    await settingsSaved();
    assert.equal((await assistantState()).config.bountyTime, '09:25');
    assert.equal(await reviewTrigger.isEnabled(), true);
    assert.equal(await questionTrigger.isEnabled(), true);
    await scanSwitch.click();
    await ready();
    assert.deepEqual((await assistantState()).workers, { review: false, scan: true });
    await scanSwitch.click();
    await ready();
    await button('查看待分享草稿').click();
    await page.getByRole('heading', { name: '待分享', level: 1 }).waitFor();
    await button('首页').click();
    await homeHeading.waitFor();
    if (await button('快速开始').isVisible()) await button('快速开始').click();
    await page.getByRole('heading', { name: '快速开始', level: 2 }).waitFor();

    const workflows = page.locator('.home-workflows');
    const toggles = workflows.getByRole('tab');
    assert.deepEqual(
      await toggles.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
      ['查团队经验', '分享我的做法', '向同事提问'],
    );
    assert.equal(await workflows.getByRole('tabpanel', { name: '查团队经验' }).count(), 1);
    await t.test('宽屏和最小窗口中切换快速开始入口时，页头、导航、三个入口和搜索框位置稳定', async () => {
      for (const width of [1150, 760]) {
        await app.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 520), width);
        await page.waitForFunction((w) => innerWidth === w, width);
        if (process.platform === 'darwin') {
          await page.locator('.pane').evaluate((pane) => (pane.scrollTop = 0));
          const sidebar = await page.locator('.shell > aside').boundingBox();
          const hero = await page.locator('.project-home .heading').boundingBox();
          assert.equal(sidebar.y, 0);
          assert.equal(hero.y, 26);
          const dragArea = page.locator('.mac-titlebar');
          assert.equal(await dragArea.evaluate((bar) => getComputedStyle(bar).webkitAppRegion), 'drag');
          assert.equal((await dragArea.boundingBox()).height, hero.y);
        }
        await homeHeading.evaluate((heading) => heading.scrollIntoView({ block: 'start' }));
        const anchors = [
          homeHeading,
          page.getByRole('button', { name: /^切换项目/ }),
          ...(await toggles.all()),
          page.locator('.home-search'),
        ];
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
    assert.equal(await workflows.getByRole('tabpanel').getByRole('listitem').count(), 2);
    await toggles.nth(0).press('ArrowRight');
    assert.equal(await toggles.nth(1).getAttribute('aria-selected'), 'true');
    await toggles.nth(1).press('Enter');
    assert.equal(await workflows.getByRole('tabpanel', { name: '分享我的做法' }).count(), 1);
    await button('问 Agent 助手').waitFor();
    for (const [title, action, destination] of [
      ['分享我的做法', '打开待分享', '待分享'],
      ['向同事提问', '打开团队问答', '团队问答'],
      ['查团队经验', '查看知识库', '知识库'],
    ]) {
      await workflows.getByRole('tab', { name: title }).click();
      const panel = workflows.getByRole('tabpanel', { name: title, exact: true });
      assert.equal(await panel.getByRole('button').count(), 2);
      assert.equal(await panel.getByRole('combobox').count(), 0);
      assert.equal(await panel.getByRole('list').locator('button, a').count(), 0);
      await panel.getByRole('button', { name: '复制提示词' }).click();
      await panel.getByText('已复制提示词', { exact: true }).first().waitFor();
      assert.equal(
        await app.evaluate(() => globalThis.desktopTestClipboard),
        await panel.locator('blockquote').innerText(),
      );
      await panel.getByRole('button', { name: action, exact: true }).click();
      await page.getByRole('heading', { name: destination, level: 1, exact: true }).waitFor();
      if (destination !== '知识库') {
        await button('首页').click();
        await homeHeading.waitFor();
        if (await button('快速开始').isVisible()) await button('快速开始').click();
      }
    }
    await page.getByRole('heading', { name: '知识库', level: 1, exact: true }).waitFor();
    await ready();
    const knowledgeHeader = page.locator('.ide');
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
      const syncTime = knowledgeHeader.locator('.ide-tabtools time');
      await syncTime.waitFor();
      assert.ok(await syncTime.getAttribute('datetime'));
      assert.equal(await knowledgeHeader.locator('.ide-code').count(), 0);
      const directory = button('目录与搜索');
      await directory.click();
      assert.equal(await directory.getAttribute('aria-expanded'), 'true');
      for (const control of [directory, citationSearch, refreshKnowledge]) {
        const bounds = await control.boundingBox();
        assert.ok(titlebar && bounds && bounds.y >= titlebar.y + titlebar.height);
        assert.ok(bounds.x + bounds.width <= 760);
      }
      await citationSearch.click();
      assert.ok(await citationSearch.evaluate((element) => element === document.activeElement));
    } finally {
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, height);
      }, knowledgeWindowSize);
    }
    assert.match(await page.getByRole('group', { name: '当前项目' }).innerText(), /storefront/);
    assert.equal(await page.getByRole('region', { name: '首次查阅团队经验' }).count(), 0);
    await refreshKnowledge.click();
    await ready();
    const wiki = (await page.evaluate(() => window.superwiki.project())).snapshot;
    const pinned = 'https://github.com/' + repo + '/blob/' + wiki.commit + '/storefront/rule/index.md';
    await citationSearch.fill(pinned);
    assert.equal(await page.locator('.detail .source').innerText(), 'rule/index.md');
    const oldLink = pinned.replace(wiki.commit, 'a'.repeat(40));
    await citationSearch.fill(oldLink);
    await page.getByRole('heading', { name: '引用的版本和你电脑上的版本不同' }).waitFor();
    assert.equal(await button('查看引用时的原文').getAttribute('data-value'), oldLink);
    await button('清除搜索').click();
    await button('设置').click();
    const connection = page.getByRole('region', { name: '项目连接' });
    await connection.getByText(project, { exact: true }).waitFor();
    await connection.getByText('已同步', { exact: true }).waitFor();
    const memberDir = path.join(
      project,
      '.superwiki',
      'projects',
      'example',
      'team-wiki',
      'storefront',
      'members',
      'demo',
    );
    assert.equal(await connection.getByText('个人目录', { exact: true }).count(), 0);
    assert.equal(await connection.getByText(memberDir, { exact: true }).count(), 0);
    assert.equal(await button('预览个人首页').count(), 0);
    assert.ok((await stat(path.join(memberDir, 'index.md'))).isFile());
    assert.ok((await stat(path.join(memberDir, '../../member-drafts/demo'))).isDirectory());
    const { snapshot } = await page.evaluate(() => window.superwiki.project());
    assert.equal(await connection.locator('time').getAttribute('datetime'), snapshot.syncedAt);
    assert.equal(await connection.getByTitle(snapshot.commit).textContent(), snapshot.commit.slice(0, 12));
    await connection
      .getByText('@' + (await page.evaluate(() => window.superwiki.login())), { exact: true })
      .waitFor();
    await button('知识库').click();
    await ready();
    await page.locator('article.markdown a').first().click();
    assert.notEqual(await page.locator('.detail .source').innerText(), 'PROJECT.md');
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
      assert.notEqual(
        await title.evaluate((field) => getComputedStyle(field.parentElement).textAlign),
        'center',
      );
      assert.ok(
        await questionDialog.getByRole('button', { name: '提交团队问题' }).evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) === button;
        }),
      );
    } finally {
      await app.evaluate(({ BrowserWindow }, [width, height]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(width, height);
      }, initialSize);
    }
    assert.equal(await questionDialog.getByLabel('问题标题').inputValue(), missing);
    await questionDialog.getByLabel('问题标题').fill('手写的问题');
    await questionDialog.getByLabel('问题正文').fill(missing + '：我的重现步骤');
    await page.keyboard.press('Escape');
    await button('向团队提问').click();
    assert.equal(await questionDialog.getByLabel('问题标题').inputValue(), '手写的问题');
    const checked = await questionDialog.getByLabel('问题正文').inputValue();
    assert.ok(checked.includes(missing));
    await questionDialog.getByRole('button', { name: '取消' }).click();
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).issues ?? [], []);
    await button('清除搜索').click();
    assert.equal(await page.getByRole('searchbox').inputValue(), '');
    await page.getByRole('searchbox').fill('# 项目规则');
    assert.equal(await page.locator('.detail .source').innerText(), 'rule/index.md');
    await page.getByRole('searchbox').fill('');

    const trashDir = path.join(temp, 'trash');
    await mkdir(trashDir);
    await app.evaluate(({ shell }, directory) => {
      const { rename } = process.getBuiltinModule('node:fs/promises');
      const { basename, join } = process.getBuiltinModule('node:path');
      const original = shell.trashItem;
      globalThis.restoreTrash = () => {
        shell.trashItem = original;
      };
      shell.trashItem = (file) => rename(file, join(directory, basename(file)));
    }, trashDir);

    await t.test('从待分享复制提示词、预览并删除完整 Skill', async () => {
      await button('待分享').click();
      await page.getByRole('heading', { name: '还没有待分享的内容' }).waitFor();
      const badge = button('待分享').locator('.nav-count');
      assert.equal(await badge.count(), 0);
      await button('整理单个会话').click();
      await button('发给原 Agent 整理').click();
      const prompt = page.getByRole('textbox', { name: '总结会话提示词' });
      await button('复制提示词').click();
      await button('已复制提示词').waitFor();
      assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), await prompt.inputValue());
      assert.equal(await prompt.inputValue(), dreamPrompt);
      const draftDir = await page.evaluate(async () => (await window.superwiki.project()).draftDir);
      const skill = path.join(draftDir, 'review-ui');
      await mkdir(path.join(skill, 'references'), { recursive: true });
      await writeFile(path.join(skill, 'SKILL.md'), '# Review UI\n');
      await writeFile(path.join(skill, 'references', 'layout.md'), '# Layout checklist\n');
      await writeFile(path.join(skill, 'notes.txt'), '# 普通文本\n');
      await writeFile(path.join(skill, 'sample.bin'), Buffer.from([0, 1, 2]));
      await button('关闭').click();
      await button('刷新').click();
      await ready();
      assert.ok(await button('整理单个会话').isVisible());
      assert.equal(await badge.innerText(), '1');
      await button('预览分享').click();
      const preview = page.getByRole('dialog', { name: '确认分享草稿' });
      await preview
        .getByRole('article', { name: '草稿预览' })
        .getByRole('heading', { name: 'Review UI' })
        .waitFor();
      const picker = preview.getByLabel('选择文件');
      const selectFile = async (suffix) => {
        const option = picker.locator('option').filter({ hasText: suffix });
        await picker.selectOption(await option.getAttribute('value'));
      };
      await selectFile('references/layout.md');
      await preview.getByRole('heading', { name: 'Layout checklist' }).waitFor();
      await selectFile('notes.txt');
      await preview.getByText('# 普通文本', { exact: true }).waitFor();
      await selectFile('sample.bin');
      await preview.getByText(/SHA-256\s+[a-f0-9]{64}$/).waitFor();
      await button('继续编辑').click();
      await button('更多').click();
      await button('删除草稿').click();
      await button('确认删除').click();
      await page.getByRole('heading', { name: '还没有待分享的内容' }).waitFor();
      await badge.waitFor({ state: 'hidden' });
      await assert.rejects(stat(skill), { code: 'ENOENT' });
      assert.equal(
        await readFile(path.join(trashDir, 'review-ui', 'references', 'layout.md'), 'utf8'),
        '# Layout checklist\n',
      );
    });

    await t.test('编辑草稿可预览和删除，取消与外部修改保留本地文件', async () => {
      await button('待分享').click();
      await button('新建经验草稿').click();
      const editor = page.getByRole('textbox', { name: '草稿正文' });
      await editor.waitFor();
      const body = await editor.inputValue();
      assert.deepEqual(
        body.split('\n').filter((line) => line.startsWith('#')),
        ['# 如何在［具体场景］下［达成目标］', '## 适用场景', '## 关键步骤', '## 验证结果'],
      );
      const file = await page
        .locator('button[data-act="draft"][aria-current="true"]')
        .getAttribute('data-value');
      assert.equal(
        path.dirname(file),
        path.join(project, '.superwiki', 'projects', 'example', 'team-wiki', 'storefront', 'drafts'),
      );
      assert.equal(await readFile(file, 'utf8'), body);
      await button('预览分享').click();
      await page
        .getByText(/请先填写经验模板/)
        .first()
        .waitFor();
      assert.equal(await page.getByRole('button', { name: '确认分享并提交 PR' }).count(), 0);
      const edited = body + '\n试用者补充的观察。\n';
      await editor.fill(edited);
      await button('预览分享').click();
      const preview = page.getByRole('article', { name: '草稿预览' });
      await preview.getByRole('heading', { name: '验证结果' }).waitFor();
      await preview.getByText('试用者补充的观察。', { exact: true }).waitFor();
      assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
      await button('继续编辑').click();
      await button('更多').click();
      await button('删除草稿').click();
      await button('取消').click();
      assert.equal(await readFile(file, 'utf8'), edited);

      await button('更多').click();
      await button('删除草稿').click();
      const changed = edited + '外部编辑已保存。\n';
      await writeFile(file, changed);
      await button('确认删除').click();
      await page.getByRole('dialog').getByRole('alert').filter({ hasText: '草稿内容已变化' }).waitFor();
      assert.equal(await readFile(file, 'utf8'), changed);
      await button('取消').click();
      await button('刷新').click();
      await ready();
      assert.equal(await editor.inputValue(), changed);
      await button('更多').click();
      await button('删除草稿').click();
      await button('确认删除').click();
      await page.getByRole('heading', { name: '还没有待分享的内容' }).waitFor();
      await page.getByRole('status').filter({ hasText: '已移至系统废纸篓' }).waitFor();
      await assert.rejects(stat(file), { code: 'ENOENT' });
      assert.equal(await readFile(path.join(trashDir, path.basename(file)), 'utf8'), changed);
    });
    await app.evaluate(() => globalThis.restoreTrash());

    const curatorDir = path.join(env.SUPERWIKI_CURATOR_HOME, repo, 'storefront');
    await mkdir(curatorDir, { recursive: true });
    const reviewAt = '2026-01-02T10:00:00.000Z';
    await writeFile(
      path.join(curatorDir, 'status.json'),
      JSON.stringify({ history: { submission: { lastRun: reviewAt } } }),
    );
    await curatorNav.click();
    await ready();
    await page.getByRole('heading', { name: '团队自动化', level: 1 }).waitFor();
    const plan = page.locator('.automation-page');
    await plan.locator('.automation-state').filter({ hasText: '已关闭' }).waitFor();
    await plan.getByText('已启用 0 / 4').waitFor();
    await plan.getByText(/开启团队自动化将恢复合入成员 PR、跟进团队提问/).waitFor();
    assert.equal(await page.getByRole('region', { name: '最近处理' }).count(), 0);
    await button('运行记录').click();
    await page
      .getByRole('region', { name: '团队运行记录' })
      .locator('time[datetime="' + reviewAt + '"]')
      .waitFor();
    await button('收起记录').click();
    const expandTask = async (name) =>
      page.getByRole('region', { name, exact: true }).getByRole('button', { expanded: false }).click();
    await expandTask('合入成员 PR');
    await expandTask('跟进团队提问');
    await expandTask('整理团队知识库');
    const reviewTime = page
      .getByRole('region', { name: '合入成员 PR', exact: true })
      .getByText(/上次运行/)
      .locator('time');
    const questionsCard = page.getByRole('region', { name: '跟进团队提问' });
    const questionRun = questionsCard.getByText(/上次运行/);
    await page
      .getByRole('region', { name: '整理团队知识库' })
      .getByRole('button', { name: '运行一次' })
      .waitFor();
    assert.equal(await reviewTime.getAttribute('datetime'), reviewAt);
    assert.match(await questionRun.innerText(), /尚无记录/);
    const curatorHost = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...curatorHost, viewerPermission: 'WRITE' }));
    await t.test('团队自动化保存轮询配置并可在扫描期间停止', async (subtest) => {
      const reviewCard = page.getByRole('region', { name: '合入成员 PR', exact: true });
      const questions = page.getByRole('region', { name: '跟进团队提问' });
      await questions.getByRole('radio', { name: '每天' }).check();
      await questions.getByLabel('本机时间').fill('23:57');
      await questions.getByLabel('本机时间').press('Enter');
      await settingsSaved();
      const modes = reviewCard.getByRole('group', { name: '运行频率', exact: true });
      const poll = modes.getByRole('radio', { name: '按间隔' });
      assert.equal(await poll.isChecked(), true);
      const minutes = reviewCard.getByLabel('间隔（分钟）');
      assert.equal(await minutes.inputValue(), '3');
      await minutes.fill('5');
      await minutes.press('Enter');
      await settingsSaved();
      const runtime = page.locator('.automation-page .heading');
      const start = button('开启团队自动化');
      const stop = button('关闭团队自动化');
      const controlPosition = (locator) =>
        locator.evaluate((el) => [el.offsetLeft, el.offsetTop, el.offsetWidth]);
      const startPosition = await controlPosition(start);
      async function clickWithPending(button, label) {
        // Hidden Windows windows can complete the transition between two Playwright polls.
        const observed = await runtime.evaluateHandle((region, label) => {
          const state = { position: null };
          const observer = new MutationObserver(() => {
            const pending = [...region.querySelectorAll('button:disabled')].find(
              (item) => item.textContent.trim() === label && item.querySelector('.share-spinner'),
            );
            if (pending) state.position ??= [pending.offsetLeft, pending.offsetTop, pending.offsetWidth];
          });
          observer.observe(region, { attributes: true, childList: true, subtree: true, characterData: true });
          return { state, observer };
        }, label);
        try {
          await button.click();
          await page.waitForFunction(({ state }) => state.position !== null, observed);
          assert.deepEqual(await observed.evaluate(({ state }) => state.position), startPosition);
        } finally {
          await observed.evaluate(({ observer }) => observer.disconnect());
          await observed.dispose();
        }
      }
      const scanGate = env.GH_STATE + '.hold-curator-scan';
      await writeFile(scanGate, '');
      subtest.after(async () => {
        await rm(scanGate, { force: true });
        const opts = { projectId: 'storefront', stateDir: env.SUPERWIKI_CURATOR_HOME };
        const { curatorStatus, controlCurator } = await import('../../packages/curator/dist/index.js');
        if ((await curatorStatus(repo, opts)).running) {
          await controlCurator(repo, 'stop', opts);
          for (let i = 0; i < 100 && (await curatorStatus(repo, opts)).running; i++) await delay(50);
        }
      });
      await clickWithPending(start, '正在启动…');
      await ready();
      await navStatus(curatorNav, true, '本机运行中');
      curatorPid = (await page.evaluate((repo) => window.superwiki.status(repo), repo)).pid;
      await questionsCard.getByRole('button', { name: '运行一次' }).click();
      await ready();
      assert.equal(await page.getByRole('switch', { name: '自动跟进团队提问' }).isChecked(), true);
      await button('团队自动化更多操作').click();
      assert.ok(await stop.isVisible());
      const stopping = runtime.getByRole('button', { name: '正在停止…', disabled: true });
      await clickWithPending(stop, '正在停止…');
      await ready();
      await button('设置').click();
      await ready();
      await curatorNav.click();
      await stopping.waitFor();
      await expandTask('跟进团队提问');
      await expandTask('合入成员 PR');
      assert.equal(await start.count(), 0);
      assert.equal(await questionsCard.getByRole('button', { name: '运行一次' }).isDisabled(), true);
      await rm(scanGate);
      await start.waitFor();
      assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), repo)).running, false);
      assert.deepEqual(await controlPosition(start), startPosition);
      await navStatus(curatorNav, false, '团队自动化已关闭');
      await poll.check();
      assert.equal(await minutes.inputValue(), '5');
      await settingsSaved();
    });
    const before = await readFile(env.GH_STATE + '.scans', 'utf8');
    const previousReview = await reviewTime.getAttribute('datetime');
    await questionsCard.getByRole('button', { name: '运行一次' }).click();
    await ready();
    assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), repo)).running, false);
    await questionRun.locator('time').waitFor();
    assert.equal(await reviewTime.getAttribute('datetime'), previousReview);
    const scans = (await readFile(env.GH_STATE + '.scans', 'utf8')).slice(before.length).trim().split('\n');
    assert.equal(scans.length, 1);
    assert.match(scans[0], /issues/);
    const trayItems = await app.evaluate(() => globalThis.testAssistantMenu.items.map((i) => i.label));
    assert.ok(trayItems.includes(repo + ' / storefront'));
    assert.ok(trayItems.includes('个人自动化'));
    await app.evaluate(async () => {
      const menu = globalThis.testAssistantMenu.items.find((i) => i.label?.startsWith('团队自动化')).submenu;
      const review = menu.items.find((i) => i.label === '自动合入成员 PR');
      if (review.checked) throw Error('菜单栏任务开关未同步');
      await review.click();
    });
    await page.getByRole('switch', { name: '自动合入成员 PR', checked: true }).waitFor();
    const follow = page.getByRole('switch', { name: '自动跟进团队提问' });
    assert.equal(await follow.isChecked(), false);
    await follow.press('Space');
    await ready();
    await t.waitFor(async () =>
      assert.equal((await page.evaluate((repo) => window.superwiki.status(repo), repo)).activeMode, 'mixed'),
    );
    await page
      .locator('.automation-state')
      .filter({ hasText: /^运行中$/ })
      .waitFor();
    const status = await page.evaluate((repo) => window.superwiki.status(repo), repo);
    assert.ok(status.pid);
    curatorPid = status.pid;
    assert.equal(status.activeMode, 'mixed');
    assert.equal(status.config.tasks.submission.schedule.intervalMinutes, 5);
    assert.equal(status.config.tasks.bounty.schedule.time, '23:57');
    await reviewTime.waitFor();

    const draft = path.join(
      project,
      '.superwiki',
      'projects',
      'example',
      'team-wiki',
      'storefront',
      'drafts',
      'sample.md',
    );
    const original =
      '# 实验草稿\r\n\r\n- 本机确认的**内容**。\r\n- [来源](https://github.com/example/team-wiki)\r\n';
    await writeFile(draft, original);
    await button('待分享').click();
    await ready();
    await navStatus(curatorNav, true, '本机运行中');
    const editor = page.getByRole('textbox', { name: '草稿正文' });
    await button('预览分享').click();
    await page.getByRole('dialog').waitFor();
    const article = page.getByRole('article', { name: '草稿预览' });
    await article.getByRole('heading', { name: '实验草稿' }).waitFor();
    assert.equal(await article.getByRole('listitem').count(), 2);
    assert.equal(await article.locator('strong').innerText(), '内容');
    assert.equal(
      await article.getByRole('link', { name: '来源' }).getAttribute('href'),
      'https://github.com/example/team-wiki',
    );
    assert.equal(await readFile(draft, 'utf8'), original);
    await button('继续编辑').click();
    await ready();
    await writeFile(env.GH_STATE + '.hold-prs', '1');
    try {
      await button('我的分享').click();
      await page.getByRole('heading', { name: '我的分享', level: 1 }).waitFor();
      await page.getByText('正在刷新列表…', { exact: true }).waitFor();
      await ready();
      assert.equal(await editor.count(), 0);
      assert.equal(await readFile(draft, 'utf8'), original);
    } finally {
      await rm(env.GH_STATE + '.hold-prs', { force: true });
    }
    await button('待分享').click();
    await ready();
    await button('编辑草稿').click();
    await editor.fill(original + '\n第一份编辑。\n');
    await button('预览分享').click();
    await page.getByRole('dialog').waitFor();
    await article.getByText('第一份编辑。', { exact: true }).waitFor();
    assert.equal(await readFile(draft, 'utf8'), original + '\r\n第一份编辑。\r\n');
    const external = '# 另一位编辑者的更新\n\n这是其他进程改过的正文。\n';
    await writeFile(draft, external);
    await button('确认分享并提交 PR').click();
    await ready();
    await button('分享失败').click();
    assert.match(await page.locator('#share-panel').getByRole('alert').innerText(), /预览|变更|变化/);
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls, {});
    await button('返回草稿').click();
    await ready();
    await button('编辑草稿').click();
    assert.equal(await editor.inputValue(), external);
    // When a writer races the editor, the recover action preserves the typed copy.
    const diskVersion = external + '外部编辑。\n';
    await writeFile(draft, diskVersion);
    const localVersion = external + '尚未保存的输入。\n';
    await editor.fill(localVersion);
    await button('复制我的修改，再打开最新内容').click();
    await ready();
    assert.equal(await app.evaluate(() => globalThis.desktopTestClipboard), localVersion);
    assert.equal(await editor.inputValue(), diskVersion);
    await t.test('分享在后台继续，成功提示自动消失后可在我的分享查看 PR', async () => {
      const badge = button('待分享').locator('.nav-count');
      assert.equal(await badge.innerText(), '1');
      await button('新建经验草稿').click();
      await ready();
      await page.getByLabel('草稿正文').fill('# 后台分享回归\n切页后成功回执能定位同一份投稿。');
      await button('预览分享').click();
      const knowledgeSearch = page.getByRole('searchbox', { name: '搜索团队知识' });
      let searchPosition;
      await writeFile(env.GH_STATE + '.hold-prs', '1');
      try {
        await button('确认分享并提交 PR').click();
        await button('正在查询分享 PR 和分支…').waitFor();
        assert.equal(await page.getByRole('dialog', { name: '确认分享草稿' }).count(), 0);
        assert.equal(await button('预览分享').isDisabled(), true);
        await button('更多').click();
        assert.equal(await button('删除草稿').isDisabled(), true);
        await page.keyboard.press('Escape');
        assert.equal(await page.locator('.workbench-bar button, .workbench-bar input').count(), 0);
        const toast = page.locator('.share-toast-trigger');
        assert.equal(
          await toast.locator('small').innerText(),
          await page.locator('.list-button[aria-current="true"] strong').innerText(),
        );
        await toast.click();
        const panel = await page.locator('#share-panel').boundingBox();
        const bounds = await toast.boundingBox();
        assert.ok(panel && bounds && panel.y + panel.height <= bounds.y);
        await page.keyboard.press('Escape');
        await button('知识库').click();
        await page.getByRole('heading', { name: '知识库', exact: true }).waitFor();
        assert.equal(await button('正在查询分享 PR 和分支…').isVisible(), true);
        assert.equal(await badge.innerText(), '2');
        searchPosition = await position(knowledgeSearch);
      } finally {
        await rm(env.GH_STATE + '.hold-prs', { force: true });
      }
      const submissionReceipt = button('已提交 PR #1');
      await submissionReceipt.waitFor();
      assert.equal(await badge.innerText(), '1');
      assert.deepEqual(await position(knowledgeSearch), searchPosition);
      await submissionReceipt.click();
      const pulls = Object.values(JSON.parse(await readFile(env.GH_STATE, 'utf8')).pulls);
      assert.equal(pulls.length, 1);
      assert.equal(await button('打开分享 PR').getAttribute('data-value'), pulls[0].url);
      assert.equal(await page.getByRole('heading', { name: '知识库', exact: true }).isVisible(), true);
      await page.keyboard.press('Escape');
      await submissionReceipt.waitFor({ state: 'hidden', timeout: 8000 });
      await button('分享失败').click();
      assert.equal(await page.locator('#share-panel').getByText('已提交 PR #1', { exact: true }).count(), 0);
      await button('关闭提示').click();
      await page.locator('.share-toast').waitFor({ state: 'hidden' });
      await button('我的分享').click();
      await page.locator('[data-act="activity-item"]').filter({ hasText: pulls[0].title }).click();
      await page.getByRole('dialog', { name: pulls[0].title }).waitFor();
      assert.equal(await button('打开分享 PR').getAttribute('data-value'), pulls[0].url);
      await button('关闭详情').click();
      await button('待分享').click();
      await ready();
    });
    await t.test('助手加载失败时可以重试，仍可返回草稿', async () => {
      await app.evaluate(({ ipcMain }) => ipcMain.removeHandler('superwiki:assistant'));
      await button('个人自动化').click();
      await page.getByRole('heading', { name: '个人自动化暂时无法打开' }).waitFor();
      await button('重试').waitFor();
      await button('待分享').click();
      await ready();
      await button('编辑草稿').click();
      assert.equal(await editor.inputValue(), diskVersion);
    });
    const last = diskVersion + '关闭前最后一次编辑。\n';
    await editor.fill(last);
    const mainPid = await app.evaluate(() => process.pid);
    await app.evaluate(({ BrowserWindow }) => {
      if (!globalThis.testAssistantMenu.items.some((i) => i.label === '团队自动化 · 运行中'))
        throw Error('团队自动化运行时菜单栏应保留入口');
      setImmediate(() => BrowserWindow.getAllWindows()[0].close());
    });
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const savedBy = Date.now() + 10_000;
      while ((await readFile(draft, 'utf8')) !== last) {
        assert.ok(Date.now() < savedBy, '收起到托盘前应保存草稿');
        await delay(50);
      }
      assert.equal(
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
        false,
      );
      assert.equal(await app.evaluate(() => process.pid), mainPid);
    } else {
      if (!page.isClosed()) await page.waitForEvent('close');
    }
    await app.evaluate(({ app }) => {
      setImmediate(() => app.quit());
    });
    // Playwright waits for its launcher's stdio to close. On Windows a detached
    // Curator can retain those pipes after the desktop process has exited.
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        process.kill(mainPid, 0);
      } catch (error) {
        if (error.code === 'ESRCH') break;
        throw error;
      }
      assert.ok(Date.now() < deadline, '退出后 Electron 主进程仍在运行');
      await delay(50);
    }
    openApps.delete(app);
    assert.equal(await readFile(draft, 'utf8'), last);
    assert.doesNotThrow(() => process.kill(curatorPid, 0), '窗口关闭后 Curator 仍独立运行');

    await t.test('重启后回到当前项目的首页，保留接入说明和本地草稿', async () => {
      const session = await openProfile(data);
      await session.page.getByRole('heading', { name: /^团队知识库/, level: 1 }).waitFor();
      await session.page.getByRole('button', { name: '知识库', exact: true }).click();
      assert.equal(await session.page.locator('.detail .source').innerText(), 'PROJECT.md');
      const home = await session.page.evaluate(() => window.superwiki.home());
      assert.deepEqual(home.project, { dir: project, repo, projectId: 'storefront', memberLogin: 'demo' });
      assert.deepEqual(home.team, configured.team);
      assert.equal(await session.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'light');
      assert.equal(await readFile(draft, 'utf8'), last);
      await session.app.close();
    });

    await t.test('重启后可从侧边栏打开团队待办和团队自动化', async () => {
      await writeFile(env.GH_STATE, JSON.stringify({ pulls: {}, labels: [], viewerPermission: 'WRITE' }));
      const session = await openProfile(data);
      const page = session.page;
      await page.getByRole('button', { name: '团队待办', exact: true }).click();
      await page.getByRole('heading', { name: '暂无待认领事项' }).waitFor();
      await page.locator('#loading').waitFor({ state: 'hidden' });
      assert.equal(await page.getByRole('navigation', { name: '我的工作' }).count(), 1);
      const curator = page
        .getByRole('navigation', { name: '团队维护' })
        .getByRole('button', { name: '团队自动化', exact: true });
      await navStatus(curator, true, '本机运行中');
      await curator.press('Enter');
      await page.getByRole('heading', { name: '团队自动化', level: 1 }).waitFor();
      await page
        .locator('.automation-state')
        .filter({ hasText: /^运行中$/ })
        .waitFor();
      assert.equal((await page.evaluate((repo) => window.superwiki.start(repo), repo)).pid, curatorPid);
      await assert.rejects(
        page.evaluate((repo) => window.superwiki.start(repo), otherRepo),
        /已绑定/,
      );
      await page.getByRole('switch', { name: '自动合入成员 PR' }).click();
      await page.getByRole('switch', { name: '自动合入成员 PR', checked: false }).waitFor();
      const selection = await page.evaluate((repo) => window.superwiki.status(repo), repo);
      assert.deepEqual(selection.tasks, {
        submission: false,
        bounty: true,
        reviewSkill: false,
        dreaming: false,
      });
      assert.equal(selection.pid, curatorPid);
      await page.getByRole('button', { name: '团队自动化更多操作' }).click();
      await page.getByRole('button', { name: '关闭团队自动化' }).click();
      await page.getByRole('button', { name: '开启团队自动化' }).waitFor();
      curatorPid = undefined;
      await session.app.close();
    });
  },
);
