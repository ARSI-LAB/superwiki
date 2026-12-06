import assert from 'node:assert/strict';
import { randomInt } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

// Opt in explicitly: these notifications use SuperWiki.app's real system identity.
test('macOS 通知中心收到待办，待办完成后撤回', { skip: process.platform !== 'darwin' }, async (t) => {
  assert.ok(process.env.SUPERWIKI_TEST_DESKTOP_EXECUTABLE, '请指定打包后的 SuperWiki.app 可执行文件。');
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { app, page } = await fixture.openProfile(fixture.data);
  assert.ok(await app.evaluate(({ app }) => app.isPackaged));
  const number = randomInt(1_000_000, 2_000_000_000);
  const pull = (number) => ({
    number,
    title: '通知投递测试 #' + number,
    author: { login: 'demo' },
    url: 'https://github.com/' + fixture.repo + '/pull/' + number,
    state: 'OPEN',
    headRefName: 'submissions/demo/storefront/item-' + number,
    labels: [{ name: 'superwiki-submission' }, { name: 'project:storefront' }],
    files: [],
    comments: [],
    reviewDecision: 'CHANGES_REQUESTED',
  });
  const pulls = { first: pull(number), second: pull(number + 1) };
  const titles = Object.values(pulls).map((pr) => pr.title);
  const refresh = async () => {
    await writeFile(fixture.env.GH_STATE, JSON.stringify({ pulls, labels: [] }));
    const activity = await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.equal(activity.stale, false, activity.error);
  };
  const delivered = () =>
    app.evaluate(async ({ Notification }, titles) => {
      return (await Notification.getHistory())
        .filter((n) => titles.includes(n.title))
        .map(({ id, title }) => ({ id, title }))
        .sort((a, b) => a.id.localeCompare(b.id));
    }, titles);
  const waitForCount = async (count) => {
    const until = Date.now() + 10_000;
    let records;
    do {
      records = await delivered();
      if (records.length === count) return records;
      await delay(200);
    } while (Date.now() < until);
    assert.fail(`通知中心仍有 ${records.length} 条测试通知，预期 ${count} 条。`);
  };
  try {
    await refresh();
    const records = await waitForCount(2);
    assert.deepEqual(records.map((n) => n.title).sort(), [...titles].sort());
    assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '2');
    await refresh();
    assert.deepEqual(await delivered(), records);
    pulls.first.reviewDecision = 'APPROVED';
    await refresh();
    assert.deepEqual(
      await waitForCount(1),
      records.filter((n) => n.title === pulls.second.title),
    );
    assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '1');
    pulls.second.reviewDecision = 'APPROVED';
    await refresh();
    await waitForCount(0);
    assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '');
  } finally {
    const ids = (await delivered()).map((n) => n.id);
    if (ids.length) await app.evaluate(({ Notification }, ids) => Notification.remove(ids), ids);
  }
});
