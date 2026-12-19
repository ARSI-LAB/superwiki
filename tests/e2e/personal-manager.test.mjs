import { expectMotion } from './motion-events.mjs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { appendFile, mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';
import { collectorService, jsonl, message, rollout } from '../integration/fixtures/collector-service.mjs';

test('待分享角标在窗口重新聚焦后更新，窄屏下不遮挡图标，搜索不改变总数', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { page, app } = await f.openProfile(f.data);
  const nav = page.getByRole('button', { name: '待分享', exact: true });
  const badge = nav.locator('.nav-count');
  const dir = await page.evaluate(async () => (await window.superwiki.project()).draftDir);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
  await Promise.all(
    Array.from({ length: 100 }, (_, i) => writeFile(join(dir, `draft-${i}.md`), `# 第${i}份记录`)),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await badge.filter({ hasText: '99+' }).waitFor();
  assert.equal(await nav.getAttribute('aria-description'), '有 100 项待分享');
  await nav.click();
  await page.getByRole('button', { name: /草稿列表/ }).click();
  await page.getByLabel('搜索草稿').fill('第42份记录');
  assert.equal(await page.locator('.draft-count span').innerText(), '1 / 100');
  assert.equal(await badge.innerText(), '99+');
  for (const collapsed of [false, true]) {
    if (collapsed) await page.getByRole('button', { name: '收起侧栏' }).click();
    assert.equal(await nav.getAttribute('aria-description'), '有 100 项待分享');
    // Sample all three rectangles in the same frame while the rail is moving.
    const frames = await nav.evaluate(async (row) => {
      const shell = row.closest('.shell');
      const frames = [];
      do {
        await new Promise(requestAnimationFrame);
        const icon = row.querySelector('svg').getBoundingClientRect();
        const count = row.querySelector('.nav-count').getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        frames.push({ gap: count.left - icon.right, remaining: bounds.right - count.right });
      } while (shell.getAnimations().length && frames.length < 120);
      return frames;
    });
    for (const { gap, remaining } of frames) {
      assert.ok(gap > 0 && remaining >= 0, JSON.stringify({ collapsed, gap, remaining }));
    }
  }
});

test('待分享展示一次调查所得的两份改稿，并允许在确认前返回', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const call = async (...args) =>
    JSON.parse(
      (await promisify(execFile)(process.execPath, [cli, ...args, '--json'], { cwd: f.project, env: f.env }))
        .stdout,
    );
  const wiki = join(f.temp, 'wiki');
  await f.git('clone', '-q', f.gitdir, wiki);
  const remoteFile = join(wiki, 'storefront/members/demo/install.md');
  await mkdir(join(wiki, 'storefront/members/demo'), { recursive: true });
  await writeFile(remoteFile, '# 安装说明\n旧步骤。\n');
  await f.git('-C', wiki, 'add', '.');
  await f.git(
    '-C',
    wiki,
    '-c',
    'user.name=Demo',
    '-c',
    'user.email=demo@example.org',
    'commit',
    '-qm',
    '安装说明',
  );
  await f.git('-C', wiki, 'push', '-q', 'origin', 'main');
  await call('wiki', 'sync');
  await writeFile(
    join(f.project, '.superwiki/projects', f.repo, 'storefront/member-drafts/demo', 'recovery.md'),
    '# 恢复说明\n中断时核对版本。',
  );
  model.managerResponses.push((input) => ({
    reason: '分别补充安装与恢复时机',
    files: Object.fromEntries(
      input.documents.map((d) => [
        d.name,
        d.text.replace('旧步骤。', '首次安装前检查目录。') + '\n新验证：记录产物版本。',
      ]),
    ),
  }));
  const file = await rollout(join(f.temp, 'desktop.jsonl'), f.project);
  const group = await call('collect', file);
  assert.equal(group.changeSets[0].files.length, 2);
  const { page } = await f.openProfile(f.data);
  const drafts = page.getByRole('button', { name: '待分享', exact: true });
  await drafts.locator('.nav-count').filter({ hasText: /^1$/ }).waitFor();
  assert.equal(await drafts.getAttribute('aria-description'), '有 1 项待分享');
  await drafts.click();
  const changes = page.getByRole('region', { name: '草稿内容' });
  const picker = changes.getByLabel('选择文件');
  await picker.selectOption({ label: 'install.md' });
  await changes.getByRole('heading', { name: '安装说明' }).waitFor();
  await changes.getByText('修改', { exact: true }).waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expectMotion(changes.getByRole('button', { name: '差异' }), '.draft-modes', 'transform');
  const displayedPatch = await changes.locator('.wiki-diff').textContent();
  assert.match(displayedPatch, /-旧步骤。/);
  assert.match(await changes.innerText(), /\+首次安装前检查目录。/);
  await picker.selectOption({ label: 'recovery.md' });
  await changes.getByText('新增', { exact: true }).waitFor();
  await page.getByRole('button', { name: '预览分享', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('PR 说明', { exact: true }).click();
  assert.equal((await dialog.innerText()).split('分别补充安装与恢复时机').length, 2);
  assert.doesNotMatch(await dialog.locator('.draft-notes').innerText(), /install\.md/);
  assert.match(await dialog.getByLabel('选择文件').inputValue(), /recovery\.md$/);
  await dialog.getByRole('heading', { name: '恢复说明' }).waitFor();
  await dialog.getByLabel('选择文件').selectOption({ label: 'install.md' });
  await dialog.getByRole('heading', { name: '安装说明' }).waitFor();
  await expectMotion(dialog.getByRole('button', { name: '差异' }), '.wiki-diff', 'fade-in');
  assert.equal(await dialog.locator('.wiki-diff').textContent(), displayedPatch);
  await page.getByRole('button', { name: '继续编辑' }).click();
  assert.equal((await call('draft', 'list')).drafts.length, 1);
  const id = group.changeSets[0].id;
  await call('draft', 'preview', id);
  const state = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...state, failNextCreate: true }));
  await assert.rejects(call('draft', 'publish', id), /PR 暂时无法创建/);
  const result = await call('draft', 'publish', id),
    again = await call('draft', 'publish', id);
  assert.deepEqual(again, result);
  assert.equal(Object.keys(JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls).length, 1);
  const committedPatch = (
    await f.git(
      '--git-dir',
      f.gitdir,
      'diff',
      result.branch + '^',
      result.branch,
      '--',
      'storefront/members/demo/install.md',
    )
  ).stdout;
  assert.equal(displayedPatch, committedPatch.slice(committedPatch.indexOf('\n@@') + 1));
  const paths = (
    await f.git('--git-dir', f.gitdir, 'diff-tree', '--no-commit-id', '--name-only', '-r', result.branch)
  ).stdout
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(paths.sort(), [
    'storefront/members/demo/install.md',
    'storefront/members/demo/recovery.md',
  ]);
});

test('批量整理本项目会话，重复整理复用内容指纹', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  for (const [id, cwd] of [
    ['first', f.project],
    ['second', f.project],
    ['other', f.temp],
  ]) {
    await rollout(join(f.env.CODEX_HOME, 'sessions', id + '.jsonl'), cwd, id);
  }
  const { page } = await f.openProfile(f.data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('个人自动化').click();
  await page
    .getByRole('region', { name: '从 Agent 会话整理经验' })
    .getByRole('button', { expanded: false })
    .click();
  for (let i = 0; i < 2; i++) {
    const previous = await page.evaluate(
      async () => (await window.superwiki.assistant()).progress.lastReview,
    );
    await page
      .getByRole('region', { name: '从 Agent 会话整理经验' })
      .getByRole('button', { name: '立即整理经验' })
      .click();
    const deadline = Date.now() + 40000;
    for (;;) {
      const { progress, taskBusy } = await page.evaluate(() => window.superwiki.assistant());
      assert.ok(!progress.errors.review, progress.errors.review);
      if (progress.lastReview && progress.lastReview !== previous && !taskBusy.review) break;
      assert.ok(Date.now() < deadline, JSON.stringify(progress));
      await delay(100);
    }
    assert.equal(model.requests.length, 2);
    assert.equal(model.managerRequests.length, 1);
    const pending = await page.evaluate(async () => (await window.superwiki.draftListing()).drafts.length);
    assert.ok(pending > 0);
    assert.equal(await button('待分享').locator('.nav-count').innerText(), String(pending));
    assert.deepEqual(model.managerRequests[0].body.sources.map((source) => source.name).sort(), [
      'first--verify-checkpoint.md',
      'second--verify-checkpoint.md',
    ]);
  }
});

test('首次自动扫描整理近期会话，续写失败保留进度并可重试', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  const sessions = join(f.env.CODEX_HOME, 'sessions');
  const a = await rollout(join(sessions, 'a.jsonl'), f.project, 'thread-a', [message('user', '核验自动甲')]);
  await rollout(join(sessions, 'b.jsonl'), f.project, 'thread-b', [message('user', '核验自动乙')]);
  const old = await rollout(join(sessions, 'old.jsonl'), f.project, 'old');
  const expired = new Date(Date.now() - 8 * 86400_000);
  await utimes(old, expired, expired);

  const { page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '个人自动化', exact: true }).click();
  const inputs = () => model.requests.map((req) => req.body.input.map((m) => m.content[0].text).join(''));
  assert.equal(inputs().length, 0);

  await page.evaluate(() =>
    window.superwiki.configureAssistant(false, {
      reviewEnabled: true,
      bountyEnabled: false,
      frequency: 'interval',
      reviewMinutes: 1,
    }),
  );
  const [dir] = (await readdir(f.env.SUPERWIKI_MEMBER_HOME, { withFileTypes: true })).filter((e) =>
    e.isDirectory(),
  );
  const configFile = join(f.env.SUPERWIKI_MEMBER_HOME, dir.name, 'config.json');
  const progressFile = join(f.env.SUPERWIKI_MEMBER_HOME, dir.name, 'worker-review', 'progress.json');
  const progress = async () => JSON.parse(await readFile(progressFile, 'utf8'));
  async function scheduledRun(expectFailure = false) {
    // Restore a resident worker with an interval already due; preserve its real scan checkpoint.
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    const start = Date.now();
    await writeFile(
      configFile,
      JSON.stringify({ ...config, enabled: true, enabledAt: new Date(start - 60000).toISOString() }),
    );
    try {
      await page.evaluate(() => window.superwiki.configureAssistant(true, {}));
      for (;;) {
        const state = await progress();
        if (
          !state.activity &&
          (expectFailure ? state.error?.includes('503') : Date.parse(state.autoScanStartedAt) >= start)
        )
          return state;
        assert.ok(Date.now() - start < 20000, JSON.stringify(state));
        await delay(100);
      }
    } finally {
      await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
    }
  }
  const first = await scheduledRun();
  assert.ok(Date.parse(first.autoScanStartedAt));
  assert.equal(inputs().length, 2);
  assert.ok(inputs().some((input) => input.includes('核验自动甲')));
  assert.ok(inputs().some((input) => input.includes('核验自动乙')));
  await appendFile(a, jsonl([message('user', '甲的续写验收')]));
  model.responses.push(503);
  const failed = await scheduledRun(true);
  assert.equal(failed.autoScanStartedAt, first.autoScanStartedAt);
  assert.equal(inputs().length, 3);
  assert.match(inputs()[2], /甲的续写验收/);
  const retried = await scheduledRun();
  assert.ok(retried.autoScanStartedAt > first.autoScanStartedAt);
  assert.equal(inputs().length, 4);
  assert.equal(inputs()[3], inputs()[2]);
});

test('任务历史汇总提问和 PR 状态，并可用键盘继续浏览早期记录', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const { app, page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '个人自动化', exact: true }).click();
  await page.getByRole('button', { name: '运行记录', exact: true }).click();
  await page.getByRole('heading', { name: '任务运行历史' }).waitFor();
  await page.evaluate(() => window.superwiki.configureAssistant(false, {}));
  const [dir] = (await readdir(f.env.SUPERWIKI_MEMBER_HOME, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  const root = join(f.env.SUPERWIKI_MEMBER_HOME, dir.name);
  const discussions = [41, 42].map((number) => ({
    kind: 'Issue',
    number,
    title: '问题 ' + number,
    url: 'https://github.com/' + f.repo + '/issues/' + number,
    outcome: number === 41 ? '已回复' : '待确认回复',
  }));
  const run = {
    task: 'scan',
    startedAt: new Date().toISOString(),
    status: 'completed',
    message: '已检查 2 个团队提问',
    discussions,
  };
  await mkdir(join(root, 'worker-scan'), { recursive: true });
  const pr = { kind: 'PR', number: 43, title: '安装说明', url: 'https://github.com/' + f.repo + '/pull/43' };
  const savePR = async (state) =>
    writeFile(
      f.env.GH_STATE,
      JSON.stringify({
        labels: [],
        pulls: {
          example: {
            ...pr,
            state,
            author: { login: 'demo' },
            labels: [{ name: 'project:storefront' }],
            comments: [],
            files: [],
          },
        },
      }),
    );
  await savePR('OPEN');
  await writeFile(join(root, 'worker-scan/progress.json'), JSON.stringify({ runs: [run] }));
  await mkdir(join(root, 'worker-review'), { recursive: true });
  await writeFile(
    join(root, 'worker-review/progress.json'),
    JSON.stringify({ runs: [{ ...run, task: 'review', message: '已自动分享 1 份', discussions: [pr] }] }),
  );
  const history = page.getByRole('region', { name: '任务运行历史' });
  await history.locator('summary').filter({ hasText: '已回复 1 项 · 已生成回复草稿 1 项' }).click();
  await history.locator('summary').filter({ hasText: 'PR #43 · 已提交' }).click();
  assert.equal(await history.getByText('PR #43 安装说明').getAttribute('data-value'), pr.url);
  await savePR('MERGED');
  await history.getByRole('button', { name: '刷新 PR 状态' }).click();
  await history.locator('summary').filter({ hasText: 'PR #43 · 已合并' }).waitFor();
  await writeFile(f.env.GH_STATE + '.offline-prs', '');
  await history.getByRole('button', { name: '刷新 PR 状态' }).click();
  await history.locator('summary').filter({ hasText: 'PR #43 · 已合并（缓存）' }).waitFor();

  const earlier = Array.from({ length: 7 }, (_, index) => ({
    ...run,
    startedAt: new Date(Date.parse(run.startedAt) - (index + 1) * 1000).toISOString(),
    status: 'failed',
    message: 'Error: ' + 'https://github.com/'.padEnd(450, 'x'),
    discussions: [],
  }));
  await writeFile(join(root, 'worker-scan/progress.json'), JSON.stringify({ runs: [run, ...earlier] }));
  const more = history.getByRole('button', { name: '查看更多记录' });
  const summaries = history.locator('summary');
  await more.waitFor();
  assert.equal(await summaries.count(), 8);
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    const gap = await more.evaluate((button) => {
      const list = button.closest('footer').previousElementSibling;
      return button.getBoundingClientRect().top - list.getBoundingClientRect().bottom;
    });
    assert.ok(gap >= 16, '列表底部和按钮之间应留出至少 16px');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
    const result = summaries.last().locator('.assistant-run-result');
    assert.ok(await result.evaluate((element) => element.scrollWidth <= element.clientWidth));
  }
  await more.focus();
  await page.keyboard.press('Enter');
  assert.equal(await summaries.count(), 9);
  assert.ok(await summaries.last().evaluate((node) => node === document.activeElement));
  await page.keyboard.press('Enter');
  assert.ok(await summaries.last().evaluate((node) => node.parentElement.open));
  assert.equal(await more.count(), 0);
});

test('争议从待分享进入 Issue，刷新后可从我的分享打开；团队整理显示裁决链接', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  model.managerResponses.push({
    files: {},
    conflicts: {
      'identifier.md':
        '# 待决问题\n范围：个人\n\n标识符应保留前导零吗？\n\n## 双方观察\n- 文本保留\n- 数值丢失\n## 依据\n- 记录 A\n- 记录 B\n## 可选方案\n- 文本\n- 数值',
    },
  });
  const file = await rollout(join(f.temp, 'decision.jsonl'), f.project);
  await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url)), 'collect', file],
    { cwd: f.project, env: f.env },
  );
  const base = (await f.git('--git-dir', f.gitdir, 'rev-parse', 'HEAD')).stdout.trim();
  const reportDir = join(f.env.SUPERWIKI_CURATOR_HOME, f.repo, 'storefront');
  await mkdir(reportDir, { recursive: true });
  const reportLink = 'https://github.com/' + f.repo + '/issues/17';
  await writeFile(
    join(reportDir, 'dreaming.json'),
    JSON.stringify({ commit: base, summary: '等待维护者决定', conflicts: [reportLink] }),
  );
  const { page, app } = await f.openProfile(f.data);
  // Capture the URL passed to Electron without opening a browser on the host.
  await app.evaluate(({ shell }) => {
    globalThis.openedWikiLinks = [];
    shell.openExternal = async (url) => {
      globalThis.openedWikiLinks.push(url);
    };
  });
  const button = (name) => page.getByRole('button', { name, exact: true });
  await button('待分享').click();
  await button('预览分享').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '确认分享并创建 Issue' }).waitFor();
  assert.match(await dialog.innerText(), /Issue 说明/);
  assert.match(await dialog.innerText(), /数值丢失/);
  assert.equal((JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).issues ?? []).length, 0);
  await dialog.getByRole('button', { name: '确认分享并创建 Issue' }).click();
  const receipt = page.getByRole('region', { name: '分享回执' });
  await receipt.getByText(/已提交 Issue/).waitFor();
  const state = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  assert.equal(state.issues.length, 1);
  assert.equal(Object.keys(state.pulls).length, 0);
  assert.equal((await f.git('--git-dir', f.gitdir, 'rev-parse', 'HEAD')).stdout.trim(), base);
  const issue = state.issues[0];
  assert.equal(issue.title, '标识符应保留前导零吗？');
  await receipt.getByRole('button', { name: '查看分享进度' }).click();
  assert.deepEqual(await app.evaluate(() => globalThis.openedWikiLinks), [issue.html_url]);
  await button('我的分享').click();
  const row = page.locator('[data-act=activity-item]').filter({ hasText: '争议 Issue #' + issue.number });
  assert.equal(await row.locator('strong').innerText(), issue.title);
  await row.click();
  await dialog.getByText(/争议 Issue #/).waitFor();
  await dialog.getByRole('button', { name: '在 GitHub 中查看 Issue' }).click();
  await dialog.getByRole('button', { name: '关闭详情' }).click();
  issue.state = 'closed';
  await writeFile(f.env.GH_STATE, JSON.stringify(state));
  await button('刷新').click();
  await page.getByRole('button', { name: /标识符应保留前导零吗.*已关闭/ }).waitFor();
  await button('团队自动化').click();
  await button('查看整理结果').click();
  await button('查看裁决 Issue #17').click();
  assert.deepEqual(await app.evaluate(() => globalThis.openedWikiLinks), [
    issue.html_url,
    issue.html_url,
    reportLink,
  ]);
});

test('模型设置在桌面和 CLI 共用，切换服务时不会沿用其他地址的密钥', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const service = await collectorService(t);
  const settings = service.env;
  // The CLI receives the saved provider from the UI, not provider environment overrides.
  for (const name of [
    'SUPERWIKI_COLLECTOR_BASE_URL',
    'SUPERWIKI_COLLECTOR_MODEL',
    'SUPERWIKI_COLLECTOR_API_KEY',
  ])
    delete f.env[name];
  f.env.SUPERWIKI_COLLECTOR_CODEX_BIN = settings.SUPERWIKI_COLLECTOR_CODEX_BIN;
  const { app, page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('tab', { name: '本机', exact: true }).click();
  const section = page.getByRole('region', { name: '个人经验模型' });
  const account = section.getByRole('radio', { name: '使用已登录的 Codex 账号' });
  const third = section.getByRole('radio', { name: '第三方模型 API' });
  const save = section.getByRole('button', { name: '保存模型设置' });
  await account.waitFor();
  assert.equal(await account.isChecked(), true);
  await third.check();
  const endpoint = section.getByLabel('Responses 服务地址');
  const key = section.getByLabel('API Key', { exact: true });
  await endpoint.fill(settings.SUPERWIKI_COLLECTOR_BASE_URL);
  await key.fill(settings.SUPERWIKI_COLLECTOR_API_KEY);
  await save.click();
  await section.getByText(/请填写模型名/).waitFor();
  await endpoint.fill(settings.SUPERWIKI_COLLECTOR_BASE_URL + '/');
  assert.equal(await key.inputValue(), settings.SUPERWIKI_COLLECTOR_API_KEY);
  await section.getByLabel('模型名称').fill(settings.SUPERWIKI_COLLECTOR_MODEL);
  await save.click();
  await section.getByText(/已保存/).waitFor();
  assert.equal(await key.inputValue(), '');
  const readSettings = () => page.evaluate(() => window.superwiki.collectorSettings());
  assert.equal((await readSettings()).hasKey, true);
  assert.ok(!JSON.stringify(await readSettings()).includes(settings.SUPERWIKI_COLLECTOR_API_KEY));
  const file = await rollout(join(f.temp, 'settings-test.jsonl'), f.project);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url)), 'collect', file],
    { cwd: f.project, env: f.env },
  );
  assert.equal(service.requests.length, 1);
  assert.ok(JSON.parse(stdout).changeSets.length);
  assert.equal(service.managerRequests.length, 1);
  await key.fill('unsaved-key');
  await endpoint.fill('https://other.example/v1');
  assert.equal(await key.inputValue(), '');
  await save.click();
  await section.getByText(/更换服务地址/).waitFor();
  assert.equal((await readSettings()).baseUrl, settings.SUPERWIKI_COLLECTOR_BASE_URL);
  await account.check();
  await section.getByLabel('Codex 模型（可选）').fill('account-model');
  await save.click();
  await section.getByText(/已保存/).waitFor();
  await app.close();
  const reopened = await f.openProfile(f.data);
  await reopened.page.getByRole('button', { name: '设置', exact: true }).click();
  await reopened.page.getByRole('tab', { name: '本机', exact: true }).click();
  const restored = reopened.page.getByRole('region', { name: '个人经验模型' });
  const mode = restored.getByRole('radio', { name: '使用已登录的 Codex 账号' });
  await mode.waitFor();
  assert.equal(await mode.isChecked(), true);
  assert.equal(await restored.getByLabel('Codex 模型（可选）').inputValue(), 'account-model');
});
