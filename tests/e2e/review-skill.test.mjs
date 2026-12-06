import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('团队检视自动保存触发配置，并从个人 fork 识别主仓', { timeout: 45000 }, async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const settingsDir = path.join(fixture.env.SUPERWIKI_CURATOR_HOME, fixture.repo, 'storefront');
  const settingsFile = path.join(settingsDir, 'config.json');
  await mkdir(settingsDir, { recursive: true });
  await writeFile(
    settingsFile,
    JSON.stringify({ mode: 'poll', port: 8787, secret: '', publicUrl: '', reviewEntries: [] }),
  );
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const call = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, [cli, 'review-skill', ...args, '--json'], {
          cwd: fixture.project,
          env: fixture.env,
        })
      ).stdout,
    );
  assert.equal((await call('status')).enabled, false);
  await fixture.git('remote', 'add', 'origin', 'git@github.com:alice/code.git');
  const { page } = await fixture.openProfile(fixture.data);
  await page
    .getByRole('navigation', { name: '团队知识' })
    .getByRole('button', { name: '团队自动化', exact: true })
    .click();
  const card = page.getByRole('region', { name: '自我改进检视Skill' });
  const settingsSaved = () => page.getByText('正在保存设置…', { exact: true }).waitFor({ state: 'hidden' });
  const config = () => page.evaluate((repo) => window.superwiki.status(repo), fixture.repo);
  assert.equal(await card.getByRole('textbox', { name: '目标代码仓库' }).count(), 0);
  assert.equal(await card.getByRole('radio', { name: '每天' }).isChecked(), true);
  assert.equal(await card.getByLabel('本机时间').inputValue(), '18:00');
  assert.equal(await card.getByRole('radio', { name: '主仓分支' }).isChecked(), true);
  assert.equal(await card.getByRole('button', { name: '保存检视设置' }).count(), 0);
  await card.getByRole('radio', { name: '我的 fork' }).check();
  await card.getByRole('radio', { name: '定时任务' }).check();
  const minutes = card.getByLabel('轮询间隔（分钟）', { exact: false });
  await minutes.fill('0');
  await minutes.press('Enter');
  await card.getByRole('alert').getByText('请输入 1 到 10080 的整数分钟。').waitFor();
  await settingsSaved();
  assert.equal((await config()).config.schedules.reviewSkill.intervalMinutes, 1440);
  await minutes.fill('120');
  await minutes.press('Enter');
  await settingsSaved();
  const cfg = await config();
  assert.deepEqual(cfg.config.schedules.reviewSkill, { mode: 'poll', time: '18:00', intervalMinutes: 120 });
  assert.equal(cfg.config.schedules.submission, undefined);
  assert.equal(cfg.config.reviewSkillViaFork, true);
  assert.equal(Object.hasOwn(JSON.parse(await readFile(settingsFile, 'utf8')), 'reviewEntries'), false);
  await card.getByRole('radio', { name: 'GitHub Webhook' }).check();
  await card.getByLabel('签名密钥').waitFor();
  assert.equal((await config()).config.schedules.reviewSkill.mode, 'poll');
  await card.getByLabel('签名密钥').fill('fixture-secret');
  await card.getByLabel('签名密钥').press('Enter');
  await settingsSaved();
  const webhook = await config();
  assert.equal(webhook.config.schedules.reviewSkill.mode, 'webhook');
  assert.equal(webhook.config.hasSecret, true);
  assert.equal(webhook.config.schedules.submission, undefined);
  const toggle = card.getByRole('switch');
  await toggle.click();
  await card.getByRole('switch', { checked: true }).waitFor();
  const state = await call('status');
  assert.equal(state.target, 'example/code');
  assert.equal(state.enabled, true);
  await card.getByRole('button', { name: '打开项目主仓的 Webhook 设置' }).waitFor();
  await assert.rejects(call('generate'), /请先用当前 GitHub 账号 fork 项目主仓/);
  assert.equal((await call('status')).job, undefined);
  const sources = await call('sources');
  assert.match(sources.commit, /^[a-f0-9]{40}$/);
  assert.ok(sources.entries.some((entry) => entry.path === 'PROJECT.md'));
  await assert.rejects(call('publish', 'other'), /重新预览/);
  await toggle.click();
  await card.getByRole('switch', { checked: false }).waitFor();
  assert.equal((await call('status')).target, 'example/code');
  await fixture.git('remote', 'add', 'upstream', 'https://github.com/team/upstream.git');
  assert.equal((await call('enable')).target, 'example/code');
});

test('仅登记 Wiki 时隐藏材料选择器，启用前仍需接入代码项目', { timeout: 45000 }, async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture, { join: false });
  const { page } = await fixture.openProfile(fixture.data);
  await page
    .getByRole('navigation', { name: '团队知识' })
    .getByRole('button', { name: '团队自动化', exact: true })
    .click();
  const card = page.getByRole('region', { name: '自我改进检视Skill' });
  assert.equal(await card.getByText(/学习用 Wiki 条目/).count(), 0);
  assert.equal(await card.getByRole('checkbox').count(), 0);
  await card.getByRole('switch').click();
  await page
    .getByText(/请先将本地代码项目接入这个 Wiki/)
    .first()
    .waitFor();
  assert.equal(await card.getByRole('switch').isChecked(), false);
});

test('已有检视候选提交失败时，卡片只展示配置和项目主仓', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const root = path.join(fixture.env.SUPERWIKI_REVIEW_HOME, fixture.repo, 'storefront');
  const id = 'review-example';
  const target = 'example/code';
  const dir = path.join(root, 'runs', id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(root, 'config.json'),
    JSON.stringify({ projectDir: fixture.project, target, latest: id }),
  );
  await writeFile(
    path.join(dir, 'job.json'),
    JSON.stringify({
      id,
      target,
      phase: 'ready',
      error: 'Command failed: git push',
      log: path.join(dir, 'job.log'),
    }),
  );
  await writeFile(
    path.join(dir, 'outcome.json'),
    JSON.stringify({ phase: 'ready', baseline: { recall: 0.5 }, cases: ['108'], changes: [] }),
  );
  const { page } = await fixture.openProfile(fixture.data);
  await page
    .getByRole('navigation', { name: '团队知识' })
    .getByRole('button', { name: '团队自动化', exact: true })
    .click();
  const card = page.getByRole('region', { name: '自我改进检视Skill' });
  const repository = card.getByRole('link', { name: target, exact: true });
  await repository.waitFor();
  assert.equal(await repository.getAttribute('href'), 'https://github.com/' + target);
  assert.doesNotMatch(
    await card.innerText(),
    /候选已通过评测|Command failed|本轮学习|查看回放指标|PR 正文|重试提交|本机日志|job\.log/,
  );
  assert.equal(await card.getByRole('button', { name: '立即更新' }).isEnabled(), true);
});
