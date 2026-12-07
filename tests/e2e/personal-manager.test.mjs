import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { appendFile, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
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
    phase: 'finish',
    reason: '分别补充安装与恢复时机',
    queries: [],
    conflicts: [],
    edits: input.documents.map((d) => ({
      target: d.ref,
      action: 'update',
      title: '核对检查点',
      markdown: d.text + '\n新验证：记录产物版本。',
      reason: '补上已验证的步骤',
      evidence: [{ ref: 'candidate', quote: '临时项目回放检查通过。' }],
    })),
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
  await call('draft', 'preview', id);
  const state = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  await writeFile(f.env.GH_STATE, JSON.stringify({ ...state, failNextCreate: true }));
  await assert.rejects(call('draft', 'publish', id), /PR 暂时无法创建/);
  const result = await call('draft', 'publish', id),
    again = await call('draft', 'publish', id);
  assert.deepEqual(again, result);
  assert.equal(Object.keys(JSON.parse(await readFile(f.env.GH_STATE, 'utf8')).pulls).length, 1);
  const paths = (
    await f.git('--git-dir', f.gitdir, 'diff-tree', '--no-commit-id', '--name-only', '-r', result.branch)
  ).stdout
    .trim()
    .split(/\r?\n/);
  assert.deepEqual(paths.sort(), [
    'storefront/members/inbox/demo/install.md',
    'storefront/members/inbox/demo/recovery.md',
  ]);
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
