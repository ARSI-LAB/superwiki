import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('分享从审批到同步阅读，保留固定链接，自动提交和跳过检查均可取消', async (t) => {
  const f = await desktopFixture(t);
  await prepareWorkspace(f);
  const host = JSON.parse(await readFile(f.env.GH_STATE, 'utf8'));
  const head = 'a'.repeat(40);
  const pr = (host.pulls.example = {
    number: 17,
    title: '夜间批次交接与复核',
    url: 'https://github.com/' + f.repo + '/pull/17',
    state: 'OPEN',
    author: { login: 'demo' },
    labels: [],
    comments: [],
    headRefOid: head,
    updatedAt: new Date().toISOString(),
    files: [{ path: 'storefront/rule/index.md' }],
    reviews: [{ state: 'APPROVED', author: { login: 'owner' }, body: '复核通过', commit: { oid: head } }],
    patch: '+复核通过',
  });
  const save = () => writeFile(f.env.GH_STATE, JSON.stringify(host));
  await save();
  const { page } = await f.openProfile(f.data);
  page.setDefaultTimeout(10000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const snap = async (name) => {
    if (process.env.SW_CAPTURES)
      await page.screenshot({ path: process.env.SW_CAPTURES + '/' + name + '.png' });
  };
  await button('我的分享').click();
  const entry = page.locator('.row-action').filter({ hasText: pr.title });
  await entry.getByText('已通过审阅', { exact: true }).waitFor();
  await entry.click();
  await button('查看变更差异').click();
  await page.locator('.submission-patch').waitFor();
  assert.match(await page.locator('.submission-patch').innerText(), /复核通过/);
  await snap('approved');
  await button('收起差异').click();
  pr.headRefOid = 'b'.repeat(40);
  await save();
  await button('查看变更差异').click();
  await page.getByText(/投稿版本或项目范围已变化/).waitFor();
  await button('关闭详情').click();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await entry.getByText('已提交', { exact: true }).waitFor();
  const work = f.temp + '/writer';
  await f.git('clone', '-q', f.gitdir, work);
  await writeFile(work + '/storefront/rule/index.md', '# 交接规则\n\n复核后记录 43。');
  await f.git(
    '-C',
    work,
    '-c',
    'user.name=Editor',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qam',
    '交接',
  );
  await f.git('-C', work, 'push', '-q', 'origin', 'HEAD:main');
  const oid = (await f.git('-C', work, 'rev-parse', 'HEAD')).stdout.trim();
  Object.assign(pr, { state: 'MERGED', headRefOid: head, mergeCommit: { oid } });
  await save();
  await button('知识库').click();
  await page.getByText('有更新', { exact: true }).waitFor();
  await snap('update');
  await button('我的分享').click();
  await entry.getByText('已合并', { exact: true }).waitFor();
  await entry.click();
  await snap('merged');
  await rename(f.gitdir, f.gitdir + '.offline');
  try {
    await button('同步并查看知识').click();
    await page.getByText(/未能同步，已保留本地快照/).waitFor();
    await snap('offline');
  } finally {
    await rename(f.gitdir + '.offline', f.gitdir);
  }
  await button('同步并查看知识').click();
  await page.locator('.knowledge-detail').getByText('复核后记录 43。').waitFor();
  await button('Agent 助手').click();
  await page.locator('textarea').first().fill('保留原稿');
  await button('我的分享').click();
  await entry.click();
  await button('引用到 Agent 草稿').click();
  await page.waitForFunction(
    (commit) =>
      [...document.querySelectorAll('textarea')].some(
        (el) => el.value.startsWith('保留原稿') && el.value.includes(commit),
      ),
    oid,
  );
  await button('个人自动化').click();
  const panel = page.locator('[data-task="review"]');
  await panel.locator('.task-toggle').click();
  const check = panel.getByLabel('整理后自动提交全部待分享内容');
  await check.click();
  await snap('confirm');
  await button('取消').click();
  assert.equal(await check.isChecked(), false);
  await check.click();
  await button('确认开启自动提交').click();
  const select = panel.getByLabel('分享前检查');
  await select.selectOption('skip');
  await button('取消').click();
  assert.equal(await select.inputValue(), 'check');
  await button('整理并提交全部待分享内容').click();
  await button('取消').click();
  assert.equal((await page.evaluate(() => window.superwiki.assistant())).taskBusy.review, false);
});
