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
  await writeFile(
    join(f.project, '.superwiki/projects', f.repo, 'storefront/members/demo/inbox', 'install.md'),
    '# 安装说明\n首次安装前检查目录。',
  );
  await writeFile(
    join(f.project, '.superwiki/projects', f.repo, 'storefront/members/demo/inbox', 'recovery.md'),
    '# 恢复说明\n中断时核对版本。',
  );
  model.managerResponses.push((input) => ({
    reason: '补充 `inbox/install.md` 与 `./inbox/recovery.md`，保留原文链接。',
    files: Object.fromEntries(input.documents.map((d) => [d.name, d.text + '\n新验证：记录产物版本。'])),
  }));
  const file = await rollout(join(f.temp, 'desktop.jsonl'), f.project);
  const group = await call('collect', file);
  assert.equal(group.changeSets[0].files.length, 2);
  const { page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '待分享', exact: true }).click();
  await page.getByRole('button', { name: '预览分享', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('details > summary').first().waitFor();
  for (const summary of await dialog.locator('details > summary').all()) await summary.click();
  const text = await dialog.innerText();
  const archiveReason =
    '补充 `storefront/members/demo/install.md` 与 `storefront/members/demo/recovery.md`，保留原文链接。';
  assert.ok(text.includes(archiveReason));
  assert.doesNotMatch(text, /inbox\/(?:install|recovery)\.md/);
  for (const source of [
    'install.md',
    'recovery.md',
    '首次安装前检查目录',
    '中断时核对版本',
    '新验证：记录产物版本',
    '修改前',
    '修改后',
  ])
    assert.ok(text.includes(source), source);
  await page.getByRole('button', { name: '继续编辑' }).click();
  assert.equal((await call('draft', 'list')).drafts.length, 1);
  const id = group.changeSets[0].id;
  const preview = await call('draft', 'preview', id);
  const state = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...state, failNextCreate: true }));
  await assert.rejects(call('draft', 'publish', id), /PR 暂时无法创建/);
  await page.getByRole('button', { name: '预览分享', exact: true }).click();
  await dialog.getByRole('button', { name: '确认分享并提交 PR' }).click();
  await page
    .getByRole('region', { name: '分享回执' })
    .getByText(/已提交 PR #/)
    .waitFor();
  const result = await call('draft', 'publish', id),
    again = await call('draft', 'publish', id);
  assert.deepEqual(again, result);
  const pulls = Object.values(JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls);
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].body, preview.pr.body);
  assert.ok(pulls[0].body.includes(archiveReason));
  const paths = (
    await f.git('--git-dir', f.gitdir, 'diff-tree', '--no-commit-id', '--name-only', '-r', result.branch)
  ).stdout
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(paths.sort(), [
    'storefront/members/demo/install.md',
    'storefront/members/demo/recovery.md',
  ]);
  await appendFile(file, jsonl([message('user', '再确认安装产物的版本')]));
  model.responses.push({
    rollout_slug: 'install-version',
    rollout_summary: '# 安装后核对版本\n新一轮已核对安装版本。',
  });
  model.managerResponses.push((input) => ({
    reason: '在 `inbox/install.md` 补充版本检查。',
    files: { 'install.md': input.documents.find((d) => d.name === 'install.md').text + '\n安装后核对版本。' },
  }));
  const amended = await call('collect', file);
  const revision = await call('draft', 'preview', amended.changeSets[0].id);
  const updated = await call('draft', 'publish', amended.changeSets[0].id);
  assert.equal(updated.url, result.url);
  const open = JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls[result.branch];
  assert.equal(open.body, revision.pr.body);
  assert.ok(open.body.includes('在 `storefront/members/demo/install.md` 补充版本检查。'));
});

test('手动 Dreaming 多选本项目会话，重复整理复用内容指纹', async (t) => {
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
  for (let i = 0; i < 2; i++) {
    await button('选择会话').click();
    const group = page.getByRole('group', { name: '选择本项目的 Codex 会话' });
    assert.equal(await group.getByRole('checkbox', { name: /other/ }).count(), 0);
    await group.getByRole('checkbox', { name: /first/ }).check();
    await group.getByRole('checkbox', { name: /second/ }).check();
    await button('整理所选会话').click();
    await group.waitFor({ state: 'detached' });
    assert.equal(model.requests.length, 2);
    assert.equal(model.managerRequests.length, 1);
    assert.deepEqual(model.managerRequests[0].body.sources.map((source) => source.name).sort(), [
      'first.md',
      'second.md',
    ]);
  }
});

test('手选会话后首次自动扫描补齐遗漏，续写失败保留进度并可重试', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const model = await collectorService(t);
  Object.assign(f.env, model.env);
  const sessions = join(f.env.CODEX_HOME, 'sessions');
  const a = await rollout(join(sessions, 'a.jsonl'), f.project, 'thread-a', [message('user', '核验手选甲')]);
  await rollout(join(sessions, 'b.jsonl'), f.project, 'thread-b', [message('user', '核验自动乙')]);
  const old = await rollout(join(sessions, 'old.jsonl'), f.project, 'old');
  const expired = new Date(Date.now() - 8 * 86400_000);
  await utimes(old, expired, expired);

  const { page } = await f.openProfile(f.data);
  await page.getByRole('button', { name: '个人自动化', exact: true }).click();
  await page.getByRole('button', { name: '选择会话' }).click();
  await page.getByRole('checkbox', { name: /thread-a/ }).check();
  await page.getByRole('button', { name: '整理所选会话' }).click();
  await page.getByRole('group', { name: '选择本项目的 Codex 会话' }).waitFor({ state: 'detached' });
  const inputs = () => model.requests.map((req) => req.body.input.map((m) => m.content[0].text).join(''));
  assert.equal(inputs().length, 1);
  assert.match(inputs()[0], /核验手选甲/);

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
  assert.match(inputs()[1], /核验自动乙/);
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
  await button('查看裁决 Issue #17').click();
  assert.deepEqual(await app.evaluate(() => globalThis.openedWikiLinks), [
    issue.html_url,
    issue.html_url,
    reportLink,
  ]);
});
