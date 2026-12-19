import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { desktopFixture, prepareWorkspace } from './desktop-fixture.mjs';

test('待办、团队问答和审阅队列分别跟进；重启后可读取缓存', async (t) => {
  const fixture = await desktopFixture(t);
  await prepareWorkspace(fixture);
  const { data, env, repo, openProfile } = fixture;
  const { app, page } = await openProfile(data);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const questionDialog = page.getByRole('dialog');
  const ready = () => page.locator('#loading').waitFor({ state: 'hidden' });
  const position = (locator) =>
    locator.evaluate((el) => {
      const { x, y, width } = el.getBoundingClientRect();
      return { x, y, width };
    });
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.desktopTestClipboard = text;
    };
  });

  const baseline = await readFile(env.GH_STATE, 'utf8');
  const host = JSON.parse(baseline);
  const label = (name) => ({ name });
  const receipt = (kind, status, body) => ({
    authorAssociation: 'OWNER',
    author: { login: 'curator' },
    body:
      body +
      '\n<!-- superwiki:curator ' +
      JSON.stringify({ v: 1, kind, status, input: 'a'.repeat(64) }) +
      ' -->',
  });
  const issue = (number, title, author, assignee, state = 'OPEN') => ({
    number,
    title,
    state,
    author: { login: author },
    url: `https://github.com/${repo}/issues/${number}`,
    body: '问题的现场条件与验证要求。',
    assignees: [{ login: assignee }],
    labels: [label('bounty'), label('project:storefront')],
    updatedAt: new Date().toISOString(),
    comments: [receipt('bounty', 'assigned', '请核验现场证据。')],
  });
  const pull = (number, title, author, flags, reviewDecision) => ({
    number,
    title,
    author: { login: author },
    url: `https://github.com/${repo}/pull/${number}`,
    state: 'OPEN',
    headRefName: `submissions/${author}/storefront/item-${number}`,
    labels: flags.map(label),
    files: [{ path: 'storefront/rule/rules.md' }],
    comments: [receipt('submission', 'review', '需要维护者确认规则适用范围。')],
    updatedAt: new Date().toISOString(),
    isCrossRepository: false,
    mergeCommit: null,
    reviewDecision,
  });
  host.issues = [
    issue(11, '我发起、同事在查证', 'demo', 'worker'),
    issue(12, '分派给我的验证', 'worker', 'demo'),
    issue(13, '我发起且曾分派给我', 'demo', 'demo', 'CLOSED'),
    issue(14, '团队其他问题', 'worker', 'another'),
  ];
  host.issues[1].labels.push(label('needs-human'));
  const ambiguous = issue(15, '含多个项目标签的问题', 'demo', 'demo');
  ambiguous.labels.push(label('needs-human'), label('project:other'));
  host.issues.push(ambiguous);
  host.pulls.mine = pull(21, '我的分享收到修改请求', 'demo', ['needs-human'], 'CHANGES_REQUESTED');
  host.pulls.mine.assignees = [{ login: 'demo' }];
  host.pulls.review = pull(22, '团队规则待审', 'worker', ['needs-human'], 'REVIEW_REQUIRED');
  host.pulls.unrelated = {
    ...host.pulls.review,
    number: 24,
    title: '另一个项目的修改',
    files: [{ path: 'another/PROJECT.md' }],
    headRefName: 'submissions/manual',
  };
  host.pulls.edit = {
    ...pull(23, '直接修正 Wiki 首页', 'worker', [], 'REVIEW_REQUIRED'),
    labels: [label('needs-human')],
    comments: [],
    headRefName: 'wiki-edit/storefront/manual',
    isCrossRepository: true,
  };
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
      shell.openExternal = async (url) => {
        globalThis.openedReminderUrls.push(url);
      };
      Notification.isSupported = () => false;
      Notification.prototype.show = function () {
        if (this.title === '我的分享收到修改请求' && !globalThis.failedReminder) {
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
    const questions = await page.evaluate(() => window.superwiki.refreshActivity('bounties'));
    assert.ok(!questions.items.some((item) => item.number === 15));
    await assert.rejects(
      page.evaluate(() => window.superwiki.getBounty(15)),
      /项目标签不唯一/,
    );
    await go('我的待办');
    await item('分派给我的验证').waitFor();
    assert.equal(await items.count(), 2);
    assert.equal(await item('我发起、同事在查证').count(), 0);
    assert.equal(await button('我的待办').locator('.nav-count').innerText(), '2');
    const taskSearch = page.getByRole('searchbox', { name: '搜索我的待办' });
    await taskSearch.fill('#12');
    assert.equal(await items.count(), 1);
    assert.match(await items.first().innerText(), /分派给我的验证/);
    assert.equal(await page.locator('.heading-count').innerText(), '1');
    assert.equal(await button('我的待办').locator('.nav-count').innerText(), '2');
    await taskSearch.fill('查无此条');
    await button('清除搜索').click();
    assert.ok(await taskSearch.evaluate((node) => node === document.activeElement));
    assert.equal(await items.count(), 2);
    await go('首页');
    const assigned = page.locator('.home-inbox').getByRole('button', { name: /分派给我的验证/ });
    await assigned.getByText('待我验证').waitFor();
    await assigned.click();
    assert.equal(await button('在 GitHub 中查看 Issue').getAttribute('data-value'), host.issues[1].url);
    assert.match(await page.getByRole('dialog').innerText(), /问题的现场条件/);
    assert.equal(await button('退出分派').count(), 0);
    assert.equal(await button('转交').count(), 0);
    await go('已回复，交回自动处理');
    await page.getByRole('alert').filter({ hasText: '原帖回复' }).waitFor();
    await go('关闭详情');

    assert.equal(await button('消息').count(), 0);
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.deepEqual(await app.evaluate(() => globalThis.testReminders), []);
    if (process.platform === 'darwin') {
      assert.equal(await app.evaluate(({ app }) => app.dock.getBadge()), '2');
    }
    await app.evaluate(({ Notification }) => {
      Notification.isSupported = () => true;
    });
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.deepEqual(await app.evaluate(() => globalThis.testReminders), ['分派给我的验证']);
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    await app.evaluate(() => globalThis.confirmAssignment());
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.deepEqual(
      (await app.evaluate(() => globalThis.testReminders)).sort(),
      ['分派给我的验证', '我的分享收到修改请求'].sort(),
    );
    assert.deepEqual(
      (await app.evaluate(() => globalThis.openedReminderUrls)).sort(),
      [host.issues[1].url, host.pulls.mine.url].sort(),
    );
    const receipts = async () =>
      JSON.parse(await readFile(path.join(data, 'project-workspaces.json'), 'utf8')).teams.find(
        (team) => team.repo === repo,
      ).notified;
    assert.deepEqual((await receipts()).sort(), [repo + '#user:demo:12', repo + '#user:demo:21']);

    await t.test('切换 gh 登录不串待办、缓存和通知，切回原账号后恢复刷新', async () => {
      const refresh = () => page.evaluate(() => window.superwiki.refreshActivity('personal', true));
      const cache = () => page.evaluate(() => window.superwiki.activityCache('personal'));
      const original = await cache();
      assert.equal(original.login, 'demo');
      const other = issue(16, '其他账号的待办', 'worker', 'another');
      other.labels.push(label('needs-human'));
      await writeFile(
        env.GH_STATE,
        JSON.stringify({ ...host, login: 'another', issues: [...host.issues, other] }),
      );
      const switched = await refresh();
      assert.equal(switched.stale, true);
      assert.match(switched.error, /账号与项目成员不一致/);
      assert.equal(switched.login, 'demo');
      assert.deepEqual(switched.items, original.items);
      assert.deepEqual(await cache(), original);
      assert.ok(!(await app.evaluate(() => globalThis.testReminders)).includes(other.title));
      assert.deepEqual((await receipts()).sort(), [repo + '#user:demo:12', repo + '#user:demo:21']);
      await writeFile(env.GH_STATE, JSON.stringify({ ...host, offline: true }));
      const offline = await refresh();
      assert.equal(offline.stale, true);
      assert.deepEqual(offline.items, original.items);
      await writeFile(env.GH_STATE, JSON.stringify(host));
      const restored = await refresh();
      assert.equal(restored.stale, false);
      assert.equal(restored.login, 'demo');
    });

    await page.clock.install();
    await go('团队问答');
    await item('团队其他问题').waitFor();
    assert.equal(await items.count(), 4);
    await go('知识库');
    await writeFile(env.GH_STATE + '.hold-issues', '1');
    try {
      host.issues[3].title = '团队其他问题已更新';
      await writeFile(env.GH_STATE, JSON.stringify(host));
      await go('团队问答');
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
    await button('清除搜索').press('Enter');
    assert.equal(await searchIssues.inputValue(), '');
    assert.ok(await searchIssues.evaluate((input) => input === document.activeElement));
    await button('向团队提问').click();
    const title = questionDialog.getByLabel('问题标题');
    await title.fill('另一个尚未提交的问题');
    await questionDialog.getByRole('button', { name: '取消' }).click();
    await searchIssues.fill('如何验证 #42');
    await button('向团队提问').click();
    assert.match(await questionDialog.getByLabel('问题正文').inputValue(), /如何验证 #42/);
    await title.fill('如何验证 #42？');
    const body = questionDialog.getByLabel('问题正文');
    await body.fill('   ');
    await button('提交团队问题').click();
    assert.equal(
      await body.evaluate((node) => node.validity.customError && node === document.activeElement),
      true,
    );
    const freeform = '恢复后需要核对输出：\n\n    示例命令\n\n- 请提供对照记录。\n';
    await body.fill(freeform);
    const dialogHeading = questionDialog.getByRole('heading').first();
    await questionDialog.evaluate(async (node) => {
      await Promise.all(node.getAnimations({ subtree: true }).map((a) => a.finished));
    });
    const dialogPosition = await position(dialogHeading);
    await writeFile(env.GH_STATE, JSON.stringify({ ...host, offline: true }));
    const drafts = questionDialog.getByRole('combobox', { name: '继续其他未提交的问题' });
    await writeFile(env.GH_STATE + '.delay-login', '1');
    try {
      await button('提交团队问题').click();
      assert.equal(await title.isEditable(), false);
      assert.equal(await body.isEditable(), false);
      assert.equal(await drafts.isDisabled(), true);
    } finally {
      await rm(env.GH_STATE + '.delay-login', { force: true });
    }
    await questionDialog.getByRole('alert').filter({ hasText: 'GitHub 暂时无法连接' }).waitFor();
    assert.deepEqual(await position(dialogHeading), dialogPosition);
    assert.equal(await title.inputValue(), '如何验证 #42？');
    assert.equal(await title.isEditable(), true);
    assert.equal(await body.isEditable(), true);
    assert.equal(await drafts.isDisabled(), false);
    await writeFile(env.GH_STATE, JSON.stringify({ ...host, login: 'another' }));
    await button('提交团队问题').click();
    await questionDialog.getByRole('alert').filter({ hasText: '账号与项目成员不一致' }).waitFor();
    assert.equal(await body.inputValue(), freeform);
    assert.deepEqual(JSON.parse(await readFile(env.GH_STATE, 'utf8')).issues, host.issues);
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await button('提交团队问题').click();
    const receiptDialog = page.getByRole('dialog', { name: '问题已提交' });
    await receiptDialog.waitFor();
    await receiptDialog.getByRole('heading', { name: '如何验证 #42？' }).waitFor();
    const { issues } = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    assert.equal(issues.length, host.issues.length + 1);
    const created = issues.at(-1);
    assert.deepEqual(created.labels, [label('bounty'), label('project:storefront')]);
    assert.equal(created.title, '[团队提问] 如何验证 #42？');
    assert.equal(created.body.replace(/^<!-- superwiki:question [\da-f-]+ -->\n\n/, ''), freeform);
    assert.equal(
      await receiptDialog.getByRole('button', { name: '在 GitHub 中查看 Issue' }).getAttribute('data-value'),
      created.url,
    );
    const indexedLater = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    await writeFile(env.GH_STATE, JSON.stringify({ ...indexedLater, unindexedIssue: created.number }));
    await receiptDialog.getByRole('button', { name: '在团队问答中查看' }).click();
    const tracked = page.getByRole('dialog', { name: created.title });
    await tracked.waitFor();
    assert.equal(await button('我发起的').getAttribute('aria-pressed'), 'true');
    assert.equal(
      await tracked.getByRole('button', { name: '在 GitHub 中查看 Issue' }).getAttribute('data-value'),
      created.url,
    );
    await button('关闭详情').click();
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await go('刷新');
    await refreshing.waitFor({ state: 'hidden' });
    await item('我发起、同事在查证').waitFor();
    assert.equal(await items.count(), 2);
    assert.equal(await item('分派给我的验证').count(), 0);
    const listTop = (await position(items.first())).y;
    const searchPosition = await position(searchIssues);
    const refreshPosition = await position(button('刷新'));
    await button('分派给我').press('Enter');
    await item('分派给我的验证').waitFor();
    assert.ok(await button('分派给我').evaluate((el) => el === document.activeElement));
    assert.equal((await position(items.first())).y, listTop);
    assert.deepEqual(await position(searchIssues), searchPosition);
    assert.deepEqual(await position(button('刷新')), refreshPosition);
    assert.equal(await items.count(), 2);
    assert.equal(await item('我发起且曾分派给我').count(), 1);
    await page.getByLabel('仅看开放问题').check();
    await item('分派给我的验证').waitFor();
    assert.equal(await item('我发起且曾分派给我').count(), 0);
    await page.getByLabel('仅看开放问题').uncheck();
    await item('我发起且曾分派给我').waitFor();
    await refreshing.waitFor({ state: 'hidden' });
    await go('知识库');

    host.issues[0].comments.push({ author: { login: 'worker' }, body: '原始复测记录：日志逐字节一致。' });
    host.issues[0].comments.push(receipt('bounty', 'reviewed', '请提问方验证复核结果。'));
    host.issues[1].comments.push({
      author: { login: 'demo' },
      authorAssociation: 'COLLABORATOR',
      body: '实测证据已补充。',
    });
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
    await refreshing.waitFor({ state: 'hidden' });
    assert.equal(await item('我发起、同事在查证').count(), 0);
    assert.equal(await item('分派给我的验证').count(), 1);
    host.issues[1].labels = host.issues[1].labels.filter((l) => l.name !== 'needs-human');
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    await item('分派给我的验证').waitFor({ state: 'hidden' });
    host.pulls.review.reviewRequests = [{ login: 'demo' }];
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.equal(await item('团队规则待审').count(), 0);
    host.pulls.review.assignees = [{ login: 'demo' }];
    host.issues[1].comments.push({ author: { login: 'worker' }, body: '还需要 Windows 的日志。' });
    host.issues[1].labels.push(label('needs-human'));
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    await item('团队规则待审').waitFor();
    await item('分派给我的验证').waitFor();
    host.issues[1].labels.pop();
    host.pulls.review.assignees = [];
    await writeFile(env.GH_STATE, JSON.stringify(host));
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    await item('团队规则待审').waitFor({ state: 'hidden' });

    await go('团队问答');
    await refreshing.waitFor({ state: 'hidden' });
    await item('我发起、同事在查证').press('Enter');
    await questionDialog.locator('.modal-body:focus').waitFor();
    assert.equal(await questionDialog.getByRole('tooltip').count(), 0);
    await page.keyboard.press('Tab');
    await questionDialog.getByRole('tooltip').waitFor();
    assert.equal(await button('在 GitHub 中查看 Issue').getAttribute('data-value'), host.issues[0].url);
    assert.match(await page.getByRole('dialog').innerText(), /验证复核结果/);
    const copyQuestion = page
      .getByRole('dialog')
      .locator('footer')
      .getByRole('button', { name: '复制问题给 Agent' });
    await copyQuestion.hover();
    await page.getByRole('tooltip').waitFor();
    await copyQuestion.click();
    await button('已复制问题').waitFor();
    assert.match(await app.evaluate(() => globalThis.desktopTestClipboard), /原始复测记录：日志逐字节一致/);
    await go('关闭详情');

    await go('我的分享');
    await item('我的分享收到修改请求').waitFor();
    assert.equal(await items.count(), 1);
    assert.match(await items.innerText(), /我的分享收到修改请求/);
    assert.equal(await button('维护工具').count(), 0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(760, 520));
    await page.emulateMedia({ colorScheme: 'dark' });
    await go('团队待办');
    await item('团队规则待审').waitFor();
    await refreshing.waitFor({ state: 'hidden' });
    assert.equal(await items.count(), 2);
    assert.equal(await button('团队待办').locator('.nav-count').innerText(), '2');
    assert.equal(await item('我的分享收到修改请求').count(), 0);
    await go('Issue');
    assert.equal(await items.count(), 0);
    await go('PR');
    assert.equal(await items.count(), 2);
    await item('直接修正 Wiki 首页').waitFor();
    await item('团队规则待审').click();
    const reviewActions = page.getByRole('dialog').locator('footer').getByRole('button');
    assert.deepEqual(await reviewActions.allTextContents(), ['认领', '关闭详情', '在 GitHub 中审阅']);
    assert.equal(await button('在 GitHub 中审阅').getAttribute('data-value'), host.pulls.review.url);
    await button('在 GitHub 中审阅').click();
    assert.ok((await app.evaluate(() => globalThis.openedReminderUrls)).includes(host.pulls.review.url));
    assert.match(await page.getByRole('dialog').innerText(), /需要维护者确认规则适用范围/);
    await go('关闭详情');
    await item('团队规则待审').click();
    await go('认领');
    await item('团队规则待审').waitFor({ state: 'hidden' });
    await go('我的待办');
    await item('团队规则待审').click();
    const receiver = page.getByRole('textbox', { name: '接收人 GitHub 账号' });
    await receiver.focus();
    assert.ok(await receiver.evaluate((el) => el === document.activeElement));
    assert.ok(await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await receiver.fill('demo');
    await button('转交').click();
    await page.getByRole('alert').filter({ hasText: '请选择其他成员' }).waitFor();
    await receiver.fill('worker');
    await button('转交').click();
    await page.getByRole('alert').filter({ hasText: '不能将审阅转交 PR 作者' }).waitFor();
    await receiver.fill('lin');
    await go('转交');
    await item('团队规则待审').waitFor({ state: 'hidden' });
    const transferred = JSON.parse(await readFile(env.GH_STATE, 'utf8'));
    assert.deepEqual(transferred.pulls.review.assignees, [{ login: 'lin' }]);
    transferred.pulls.review.assignees = [{ login: 'demo' }];
    transferred.pulls.review.timeline.push(
      { event: 'unassigned', assignee: { login: 'lin' } },
      { event: 'assigned', assignee: { login: 'demo' }, actor: { login: 'lin' } },
    );
    await writeFile(env.GH_STATE, JSON.stringify(transferred));
    await page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    await item('团队规则待审').click();
    await go('退出分派');
    await item('团队规则待审').waitFor({ state: 'hidden' });
    host.pulls.mine.labels = [];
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

  await app.close();
  const session = await openProfile(data);
  await writeFile(env.GH_STATE + '.offline-prs', '1');
  try {
    await session.page.getByRole('button', { name: '团队待办', exact: true }).click();
    await session.page.getByText(/GitHub 暂时不可读 · 上次刷新/).waitFor();
    await session.page.getByRole('button', { name: /团队规则待审/ }).waitFor();
  } finally {
    await rm(env.GH_STATE + '.offline-prs', { force: true });
  }
});

test(
  'macOS 离线时保留通知，恢复后仅撤回当前账号已结束的待办',
  { skip: process.platform !== 'darwin' },
  async (t) => {
    const fixture = await desktopFixture(t);
    const expired = fixture.repo + '#user:demo:21';
    const other = fixture.repo + '#user:someone:21';
    await prepareWorkspace(fixture, { notified: [expired, other] });
    const offline = fixture.env.GH_STATE + '.offline-prs';
    await writeFile(offline, '1');
    const { app, page } = await fixture.openProfile(fixture.data);
    await app.evaluate(({ Notification }) => {
      globalThis.removedReminders = [];
      Notification.remove = (ids) => globalThis.removedReminders.push(...ids);
    });
    const refresh = () => page.evaluate(() => window.superwiki.refreshActivity('personal', true));
    assert.equal((await refresh()).stale, true);
    assert.deepEqual(await app.evaluate(() => globalThis.removedReminders), []);
    await rm(offline);
    assert.equal((await refresh()).stale, false);
    await refresh();
    assert.deepEqual(await app.evaluate(() => globalThis.removedReminders), [expired]);
    const settings = JSON.parse(await readFile(path.join(fixture.data, 'project-workspaces.json'), 'utf8'));
    assert.deepEqual(settings.teams[0].notified, [other]);
  },
);
