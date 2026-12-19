import { installGh } from './fixtures/install-gh.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, cp, chmod, readdir } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { processItem } from '../../packages/curator/dist/index.js';
import { createItemQueue } from '../../packages/curator/dist/item-queue.js';
import { ensureState } from '../../packages/curator/dist/state.js';
import { bindDreamDirectories } from '../../packages/curator/dist/dream-repositories.js';
import { repositoryDirectories, writeGitTree } from '../../packages/core/dist/index.js';
import { callAgentTool } from './fixtures/agent-tools.mjs';

// This test process only pushes to temporary bare repositories, including through Curator.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_ALLOW_PROTOCOL = 'file';

const slug = 'demo/knowledge';
const handbook = '# 旧 Wiki 的项目整理手册\n';
const g = (cwd, args, input) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
async function fixture(t, seedWiki, submit, branch = 'submissions/demo/storefront/abc') {
  const temp = await mkdtemp(join(tmpdir(), 'superwiki-curator-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const repo = join(temp, 'remote.git'),
    work = join(temp, 'source'),
    stateDir = join(temp, 'state');
  await mkdir(work);
  g(temp, ['init', '--bare', '-b', 'main', repo]);
  g(work, ['init', '-b', 'main']);
  g(work, ['config', 'user.name', 'Demo']);
  g(work, ['config', 'user.email', 'demo@example.invalid']);
  g(work, ['remote', 'add', 'origin', repo]);
  await mkdir(join(work, 'storefront', 'skill'), { recursive: true });
  await mkdir(join(work, 'storefront', 'rule'));
  await mkdir(join(work, 'storefront', 'members'));
  await writeFile(
    join(work, 'format.md'),
    await readFile(new URL('../../assets/wiki-template/format.md', import.meta.url)),
  );
  await writeFile(
    join(work, 'storefront', 'members', 'index.md'),
    '# 成员目录\n\n@demo 负责实验日志和续跑问题。\n',
  );
  await writeFile(join(work, 'storefront', 'PROJECT.md'), '# Wiki\n\n- [领域](skill/index.md)\n');
  await writeFile(join(work, 'storefront', 'skill', 'index.md'), '# 领域经验\n');
  await writeFile(join(work, 'storefront', 'rule', 'rules.md'), '# 既有规则\n');
  await mkdir(join(work, 'storefront/curator'));
  await writeFile(join(work, 'storefront/curator/memory.md'), handbook);
  if (seedWiki) await seedWiki(work);
  g(work, ['add', '.']);
  g(work, ['commit', '-m', '初始化']);
  g(work, ['push', 'origin', 'HEAD:main']);
  const url = 'https://github.com/' + slug + '/pull/5';
  g(work, ['switch', '-c', branch]);
  if (submit) await submit(work);
  else {
    await mkdir(join(work, 'storefront/members/demo'), { recursive: true });
    await writeFile(join(work, 'storefront/members/demo/abc.md'), '# 恢复实验\n原检查点验证通过。');
  }
  g(work, ['add', '.']);
  g(work, ['commit', '-m', '分享']);
  g(work, ['push', 'origin', 'HEAD:' + branch]);
  const labels = [],
    comments = [],
    timeline = [],
    assignmentEvents = [],
    assignments = [];
  const issue = {
    number: 6,
    state: 'open',
    html_url: 'https://github.com/' + slug + '/issues/6',
    title: '如何定位故障？',
    body: '请查证当前日志。',
    labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
    assignees: [],
  };
  const state = { merged: false, mergeSha: null, proposalCount: 0, bountyCount: 0, failReceipt: false };
  let prAssignees = [];
  const host = {
    async login() {
      return 'demo';
    },
    async meta() {
      return { default_branch: 'main', clone_url: repo, allow_merge_commit: true, owner: { login: 'demo' } };
    },
    async pull() {
      return {
        number: 5,
        user: { login: 'demo' },
        author_association: 'OWNER',
        title: '分享',
        body: '',
        html_url: url,
        state: state.merged ? 'closed' : 'open',
        labels: labels.map((name) => ({ name })),
        assignees: prAssignees,
        head: { sha: g(repo, ['rev-parse', 'refs/heads/' + branch]), ref: branch, repo: { full_name: slug } },
        base: { sha: g(repo, ['rev-parse', 'main']), ref: 'main', repo: { full_name: slug } },
        merged: state.merged,
        merge_commit_sha: state.mergeSha,
        draft: false,
      };
    },
    async issue() {
      return structuredClone(issue);
    },
    openConflicts: async () => [],
    async teamIssues() {
      return [issue];
    },
    async pullPaths() {
      return ['storefront/members/demo/abc.md'];
    },
    async pullReview() {
      return {};
    },
    async reviewFeedback() {
      return [];
    },
    async isCollaborator(login) {
      return ['demo', 'reader'].includes(login);
    },
    async assignable() {
      return ['demo'];
    },
    async comments() {
      return structuredClone(comments);
    },
    async timeline() {
      return structuredClone(timeline);
    },
    async closeIssue() {
      issue.state = 'closed';
      return structuredClone(issue);
    },
    async assignmentEvents() {
      return structuredClone(assignmentEvents);
    },
    async handoff(expected, { human, owners }) {
      const assignees = owners.map((login) => ({ login }));
      if (expected.number === 6) {
        issue.assignees = assignees;
        issue.labels = issue.labels.filter((l) => l.name !== 'needs-human');
        if (human) issue.labels.push({ name: 'needs-human' });
        return this.issue();
      }
      prAssignees = assignees;
      labels.splice(
        0,
        labels.length,
        ...labels.filter((l) => l !== 'needs-human'),
        ...(human ? ['needs-human'] : []),
      );
      return this.pull();
    },
    async comment(n, body) {
      if (state.failReceipt) {
        state.failReceipt = false;
        throw new Error('network after merge');
      }
      const comment = {
        id: comments.length + 100,
        user: { login: 'demo' },
        body,
        updated_at: new Date().toISOString(),
      };
      comments.push(comment);
      timeline.push({ event: 'commented', user: comment.user, body });
      return structuredClone(comment);
    },
    async assign(n, name) {
      assignments.push(name);
      timeline.push({ event: 'assigned', assignee: { login: name } });
      issue.assignees.push({ login: name });
      assignmentEvents.unshift({
        id: assignmentEvents.length + 1,
        action: 'assigned',
        login: name,
        at: new Date().toISOString(),
      });
    },
    async merge(n, sha) {
      assert.equal(sha, g(repo, ['rev-parse', 'refs/heads/' + branch]));
      g(work, ['fetch', 'origin']);
      g(work, ['switch', 'main']);
      g(work, ['merge', '--no-ff', '-m', '合并分享', sha]);
      g(work, ['push', 'origin', 'HEAD:main']);
      state.merged = true;
      state.mergeSha = g(repo, ['rev-parse', 'main']);
      return { merged: true, sha: state.mergeSha, message: 'merged' };
    },
  };
  const agent = {
    async submission() {
      state.proposalCount++;
      return {
        path: 'storefront/skill/sampling/experiments/resume-run.md',
        title: '从检查点恢复',
        body: '## 适用条件\n能核实原始检查点、工作目录和 ID。',
        reason: '已确认验证依据和适用条件。',
        review: false,
        verified: true,
        evidence: '原检查点验证通过。',
      };
    },
    async bounty(dir, { number, receipt }) {
      state.bountyCount++;
      assert.match(await readFile(join(dir, 'storefront/PROJECT.md'), 'utf8'), /Wiki/);
      const reply = comments.some((c) => !c.body.includes('<!-- superwiki:curator'))
        ? '回传日志证明了结果，请提问者复验。'
        : '请核对日志并回传。';
      if (!issue.assignees.length) await host.assign(number, 'demo');
      if (!comments.some((c) => c.body.endsWith(receipt))) await host.comment(number, reply + '\n' + receipt);
      return { summary: reply, resolved: false };
    },
  };
  return {
    temp,
    repo,
    work,
    state,
    stateDir,
    agent,
    host,
    issue,
    comments,
    labels,
    assignments,
    opts: { projectId: 'storefront', agent, host, stateDir },
    branch,
  };
}
test('从同一个分享 PR 合并，在合并后、回执前中断也只留一条有效回执', async (t) => {
  const f = await fixture(t);
  const head = (await f.host.pull()).head.sha;
  f.state.failReceipt = true;
  await assert.rejects(processItem(slug, 'submission', 5, f.opts), /network after merge/);
  assert.equal(f.state.merged, true);
  const [r1, r2] = await Promise.all([
    processItem(slug, 'submission', 5, f.opts),
    processItem(slug, 'submission', 5, f.opts),
  ]);
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.comments.length, 1);
  assert.equal(r1.entryUrl, r2.entryUrl);
  assert.ok(r1.entryUrl.endsWith(f.state.mergeSha + '/storefront/members/demo/abc.md'));
  assert.equal(g(f.repo, ['rev-parse', head + '^{tree}']), g(f.repo, ['rev-parse', 'main^{tree}']));
  assert.equal((await f.host.pull()).head.sha, head);
});
test('混合共享代码的 PR 留给用户合并', async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.work, 'other.txt'), 'extra');
  g(f.work, ['add', 'other.txt']);
  g(f.work, ['commit', '-m', '额外改动']);
  g(f.work, ['push', 'origin', 'HEAD:' + f.branch]);
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.equal(f.state.merged, false);
  assert.equal(f.state.proposalCount, 0);
});
test('复核时主干前进则暂停，下一轮即使 PR 基线仍旧也能保留双方原稿并合入', async (t) => {
  const f = await fixture(t);
  const pr = await f.host.pull();
  const other = 'storefront/members/reader/another.md';
  const original = 'storefront/members/demo/abc.md';
  // The open list and the individual PR can both lag behind the actual Git ref.
  f.host.openSubmissions = async () => [structuredClone(pr)];
  f.host.pull = async () => structuredClone(pr);
  let reviews = 0;
  f.host.pullReview = async () => {
    if (++reviews === 2) {
      g(f.work, ['switch', 'main']);
      await put(f.work, other, '# 另一份已合入的投稿');
      g(f.work, ['add', other]);
      g(f.work, ['commit', '-m', '另一份投稿先合入']);
      g(f.work, ['push', 'origin', 'main']);
    }
    return { headRefOid: pr.head.sha, baseRefName: 'main', reviewDecision: 'APPROVED' };
  };
  const dir = await ensureState(slug, f.opts);
  const queue = createItemQueue(slug, dir, f.opts, f.host, () => {});
  const status = { recent: [] };
  async function poll() {
    await queue.scan('submission', false, false, new AbortController().signal);
    assert.deepEqual(await queue.drain(status, () => false), []);
  }
  await poll();
  assert.equal(f.state.merged, false);
  const advanced = g(f.repo, ['rev-parse', 'main']);
  assert.notEqual(advanced, pr.base.sha);
  assert.deepEqual(f.labels, []);
  await poll();
  assert.equal(status.recent[0].status, 'merged');
  assert.equal(f.comments.length, 1);
  for (const [sha, file] of [
    [advanced, other],
    [pr.head.sha, original],
  ]) {
    assert.equal(g(f.repo, ['rev-parse', 'main:' + file]), g(f.repo, ['rev-parse', sha + ':' + file]));
  }
});
test('PR 时间戳未变也复核审批与自动检查，不按过期结果合入或改派', async (t) => {
  const f = await fixture(t);
  const pr = { ...(await f.host.pull()), updated_at: '2026-12-15T00:00:00Z', mergeable_state: 'unknown' };
  f.host.pull = async () => structuredClone(pr);
  const passed = {
    headRefOid: pr.head.sha,
    baseRefName: 'main',
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  for (const change of [
    { statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] },
    { statusCheckRollup: [{ status: 'IN_PROGRESS' }] },
    { reviewDecision: 'CHANGES_REQUESTED' },
    { reviewDecision: 'REVIEW_REQUIRED' },
  ]) {
    let reads = 0;
    f.host.pullReview = async () => (++reads === 1 ? passed : { ...passed, ...change });
    const result = await processItem(slug, 'submission', 5, f.opts);
    assert.equal(result.status, 'changed');
    assert.equal(reads, 2);
    assert.equal(f.state.merged, false);
    assert.deepEqual(f.labels, []);
  }
  for (const mismatch of [{ headRefOid: pr.base.sha }, { baseRefName: 'other' }]) {
    f.host.pullReview = async () => ({ ...passed, ...mismatch });
    assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
  }
  assert.deepEqual(f.comments, []);
});
test('默认分支改名或投稿分支前进时，即使 PR 元数据仍旧也不尝试合并', async (t) => {
  const f = await fixture(t);
  const pr = await f.host.pull();
  f.host.pull = async () => structuredClone(pr);
  f.host.merge = () => assert.fail('未复核通过的分支不能请求合并');
  g(f.repo, ['branch', 'next', 'main']);
  g(f.repo, ['symbolic-ref', 'HEAD', 'refs/heads/next']);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
  g(f.repo, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  let reads = 0;
  f.host.pullReview = async () => {
    if (++reads === 2) {
      g(f.work, ['commit', '--allow-empty', '-m', '作者继续补充']);
      g(f.work, ['push', 'origin', f.branch]);
    }
    return {};
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
});
test('没有匹配负责人时显示未分派，已有负责人时保留人工分派', async (t) => {
  const f = await fixture(t);
  f.agent.bounty = async (_dir, task) => {
    await f.host.comment(task.number, '请验证日志。\n' + task.receipt);
    return { summary: '已询问', resolved: false };
  };
  const result = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(result.status, 'unassigned');
  assert.match(result.summary, /未分派/);
  assert.deepEqual(f.assignments, []);
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'unassigned');
  assert.equal(f.comments.length, 1);
  f.issue.assignees.push({ login: 'volunteer' });
  await f.host.comment(6, '我已认领，正在复查。');
  const claimed = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(claimed.status, 'assigned');
  assert.match(claimed.summary, /负责人：@volunteer/);
  assert.deepEqual(f.assignments, []);
});
test('部分回复保持开放，人工关闭与重开仍可跟进', async (t) => {
  const f = await fixture(t);
  const [a, b] = await Promise.all([
    processItem(slug, 'bounty', 6, f.opts),
    processItem(slug, 'bounty', 6, f.opts),
  ]);
  assert.equal(a.status, 'assigned');
  assert.equal(b.status, 'assigned');
  assert.equal(a.assignments[0].login, 'demo');
  assert.deepEqual(b.assignments, a.assignments);
  assert.deepEqual(f.assignments, ['demo']);
  assert.equal(f.comments.length, 1);
  await f.host.assign(6, 'another-member');
  await f.host.comment(6, '收到。');
  const partial = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(partial.status, 'assigned');
  const events = await f.host.timeline();
  events.push(
    { event: 'commented', user: { login: 'Another-Member' }, body: '明天看。' },
    { event: 'unassigned', assignee: { login: 'demo' } },
    { event: 'assigned', assignee: { login: 'demo' } },
  );
  f.host.timeline = async () => events;
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'assigned');
  events.push({ event: 'commented', user: { login: 'demo' }, body: '收到。' });
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'assigned');
  assert.equal(f.issue.state, 'open');
  f.issue.state = 'closed';
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'closed');
  f.issue.state = 'open';
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'assigned');
});
test('开放列表漏掉已分派的提问时核验单项，人工关闭后原文重开立即跟进', async (t) => {
  const f = await fixture(t);
  const opts = { ...f.opts, once: true };
  f.host.openBounties = async () => (f.issue.state === 'open' ? [f.issue] : []);
  const queue = createItemQueue(slug, await ensureState(slug, opts), opts, f.host, () => {});
  const status = { recent: [] };
  async function poll() {
    await queue.scan('bounty', false, false, new AbortController().signal);
    assert.deepEqual(await queue.drain(status, () => false), []);
    return status.recent[0].status;
  }
  assert.equal(await poll(), 'assigned');
  f.issue.state = 'closed';
  assert.equal(await poll(), 'closed');
  f.issue.state = 'open';
  assert.equal(await poll(), 'assigned');
  assert.equal(f.state.bountyCount, 2);
  // A second closure can occur entirely between polls. Only the event and timestamp changed.
  f.issue.reopened = 201;
  f.issue.updated_at = new Date().toISOString();
  assert.equal(await poll(), 'assigned');
  assert.equal(f.state.bountyCount, 3);
});

test('两次扫描之间原文重开后发布本轮结论，重试不重复评论', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.agent.bounty = async () => ({ summary: '已核实', resolved: true, answer: '本轮结论' + ++calls });
  const check = () => processItem(slug, 'bounty', 6, f.opts);
  assert.equal((await check()).status, 'closed');
  f.issue.state = 'open';
  f.issue.reopened = 100;
  assert.equal((await check()).status, 'closed');
  assert.equal((await check()).status, 'closed');
  // The local close is authoritative even if GitHub still returns the previous reopen event.
  f.issue.state = 'open';
  f.agent.bounty = async () => ({ summary: '再次核实', resolved: true, answer: '本轮结论2' });
  assert.equal((await check()).status, 'closed');
  assert.deepEqual(
    f.comments.map((c) => c.body.split('\n')[0]),
    ['本轮结论1', '本轮结论2', '本轮结论2'],
  );
});

test('结案中断后主干前进会重新核实，只有新讨论或变化的结论需要另行回复', async (t) => {
  for (const failure of ['评论回执丢失', '关单失败', '结论更正', '补充追问']) {
    const f = await fixture(t);
    const check = () => processItem(slug, 'bounty', 6, f.opts);
    let answer = '已核实原结论。';
    f.agent.bounty = async () => ({ summary: '已核实', resolved: true, answer });
    const { comment, closeIssue } = f.host;
    if (failure === '评论回执丢失')
      f.host.comment = async (number, body) => {
        await comment(number, body);
        throw Error('送达后中断');
      };
    else
      f.host.closeIssue = async () => {
        throw Error('关单前中断');
      };
    await assert.rejects(check(), /中断/);
    assert.equal(f.comments.length, 1);
    assert.equal(f.issue.state, 'open');
    Object.assign(f.host, { comment, closeIssue });
    g(f.work, ['switch', 'main']);
    await put(f.work, 'storefront/members/other/note.md', '# 新材料');
    g(f.work, ['add', '.']);
    g(f.work, ['commit', '-qm', '其他成员投稿']);
    g(f.work, ['push', 'origin', 'main']);
    if (failure === '结论更正') answer = '新证据更正了原结论。';
    if (failure === '补充追问') await comment(6, '能再核实一次吗？');
    const count = f.comments.length;
    const sent = failure === '结论更正' || failure === '补充追问';
    assert.equal((await check()).status, 'closed');
    assert.equal(f.comments.length, count + Number(sent), failure);
    assert.equal(f.comments.at(-1).body.split('\n')[0], answer);
  }
});

test('团队 Curator 可选择不分派、分次发表不同证据，重复调用复用同一评论', async (t) => {
  const f = await fixture(t);
  f.agent.bounty = async (_dir, { number, receipt }) => {
    for (const body of ['已验证 v1。', 'v2 需要新的日志。'])
      await f.host.comment(number, body + '\n' + receipt);
    return { summary: '补充了两个版本的验证结果。', resolved: false };
  };
  const result = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(f.comments.length, 2);
  assert.equal(result.status, 'unassigned');
  assert.match(result.summary, /两个版本/);
  await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(f.comments.length, 2);
});

test('GitHub 签收并落库后网络中断，下轮通过远端回执重建结果', async (t) => {
  const f = await fixture(t);
  const saveComment = f.host.comment;
  let first = true;
  f.host.comment = async (n, body) => {
    const stored = await saveComment(n, body);
    if (first) {
      first = false;
      throw new Error('result unknown');
    }
    return stored;
  };
  await assert.rejects(processItem(slug, 'bounty', 6, f.opts), /result unknown/);
  const r = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(r.status, 'assigned');
  assert.deepEqual(f.assignments, ['demo']);
  assert.equal(f.comments.length, 1);
});

test('两个入口并发启动时复用同一后台 PID，关闭发起者后轮询继续', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const { curatorStatus, controlCurator } = await import('../../packages/curator/dist/index.js');
  const temp = await mkdtemp(join(tmpdir(), 'superwiki-curator-detach-'));
  const bin = join(temp, 'bin'),
    stateDir = join(temp, 'state');
  await mkdir(bin);
  await installGh(bin, "console.log('[]');");
  let pid;
  t.after(async () => {
    if ((await curatorStatus(slug, { projectId: 'storefront', stateDir })).running) {
      await controlCurator(slug, 'stop', { projectId: 'storefront', stateDir });
      for (
        let i = 0;
        i < 100 && (await curatorStatus(slug, { projectId: 'storefront', stateDir })).running;
        i++
      )
        await new Promise((r) => setTimeout(r, 50));
    }
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const moduleURL = new URL('../../packages/curator/dist/index.js', import.meta.url).href;
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const script =
    'const {startCurator}=await import(process.argv[1]); const launch=()=>startCurator(process.argv[2],{projectId:"storefront",stateDir:process.argv[3],pollIntervalMs:200}); const statuses=await Promise.all([launch(),launch()]);console.log(JSON.stringify(statuses));';
  const outcome = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, moduleURL, slug, stateDir],
    {
      encoding: 'utf8',
      timeout: 12000,
      env: {
        ...process.env,
        PATH: bin + (process.platform === 'win32' ? ';' : ':') + process.env.PATH,
        SUPERWIKI_CURATOR_ENTRY: entry,
      },
    },
  );
  assert.equal(outcome.status, 0, outcome.stderr);
  const statuses = JSON.parse(outcome.stdout);
  pid = statuses[0].pid;
  assert.ok(pid > 0);
  assert.equal(statuses[1].pid, pid);
  let current;
  for (let i = 0; i < 40; i++) {
    current = await curatorStatus(slug, { projectId: 'storefront', stateDir });
    if (current.lastPollAt) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(current.lastPollAt);
  assert.equal(current.running, true);
  assert.equal(current.pollIntervalMs, 200);
  assert.equal(current.lastError, undefined);
  assert.match(
    await readFile(join(stateDir, slug, 'storefront', 'process.lock'), 'utf8'),
    new RegExp('"pid":' + pid),
  );
});
test('Wiki 内有二进制附件时只检索 Markdown 并保留附件', async (t) => {
  const f = await fixture(t, (work) =>
    writeFile(join(work, 'storefront', 'chart.png'), Buffer.from([0, 1, 255])),
  );
  const before = g(f.repo, ['rev-parse', 'main:storefront/chart.png']);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.equal(g(f.repo, ['rev-parse', 'main:storefront/chart.png']), before);
});
test('团队查证与正式快照拒绝同一棵含保留路径的 Git 树', async (t) => {
  const f = await fixture(t);
  const { readWikiTree } = await import('../../packages/core/dist/index.js');
  const blob = g(f.repo, ['rev-parse', 'main:storefront/PROJECT.md']);
  const wiki = g(
    f.repo,
    ['mktree'],
    '100644 blob ' + blob + '\tindex.md\n100644 blob ' + blob + '\tCON.md\n',
  );
  const tree = g(f.repo, ['mktree'], '040000 tree ' + wiki + '\tstorefront\n');
  await assert.rejects(readWikiTree(f.repo, tree, 'storefront'), /无效路径/);
});
test('来自另一仓库的项目变更交由人工处理；GitHub 标记 blocked 的同仓提交也不自动合并', async (t) => {
  const f = await fixture(t);
  const pull = f.host.pull;
  f.host.pull = async () => {
    const data = await pull();
    data.head.repo.full_name = 'second/knowledge';
    return data;
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'review');
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.comments.length, 1);
  f.labels.splice(0);
  f.host.pull = async () => ({ ...(await pull()), mergeable_state: 'blocked' });
  let reads = 0;
  f.host.pullReview = async () => {
    reads++;
    return { statusCheckRollup: [{ status: 'IN_PROGRESS' }] };
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
  assert.equal(reads, 1);
  assert.ok(!f.labels.includes('needs-human'));
  f.host.pullReview = async () => ({});
  const manual = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(manual.status, 'review');
  assert.match(manual.summary, /blocked/);
  assert.equal(f.state.merged, false);
});
test('其他成员目录的 PR 不自动合入', async (t) => {
  const f = await fixture(t);
  const original = f.host.pull;
  f.host.pull = async () => ({ ...(await original()), user: { login: 'colleague' } });
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.equal(f.comments.length, 1);
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.state.merged, false);
});
test('讨论中引用回执格式时保留后续证据，实际回执只显示正文', async () => {
  const { parseCuratorReceipt, withCuratorReceipt } = await import('../../packages/core/dist/index.js');
  const receipt = { v: 1, kind: 'bounty', status: 'answered', input: 'a'.repeat(64) };
  const quoted = withCuratorReceipt('这是之前的评论', receipt) + '\n这里是新的验证结果。';
  const actual = withCuratorReceipt(quoted, receipt);
  assert.equal(parseCuratorReceipt(quoted), undefined);
  assert.deepEqual(parseCuratorReceipt(actual), { receipt, summary: quoted });
  assert.equal(parseCuratorReceipt(withCuratorReceipt('回复', { ...receipt, status: 'unknown' })), undefined);
});

test('手工分支没有分享标签时，也按实际作者目录合入', async (t) => {
  const f = await fixture(t, undefined, undefined, 'personal-notes');
  const pull = f.host.pull;
  f.host.pull = async () => ({ ...(await pull()), labels: [] });
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.equal(f.state.merged, true);
});

test('修正后的最终材料可归档；最新 Wiki 的其他修改和完整 Skill 原样保留', async (t) => {
  const root = 'storefront/members/demo/abc';
  const f = await fixture(t, undefined, async (work) => {
    await mkdir(join(work, root), { recursive: true });
    await writeFile(join(work, root, 'SKILL.md'), '# Skill');
    await writeFile(join(work, root, 'data.bin'), Buffer.from([0, 255, 1]));
  });
  await writeFile(join(f.work, 'wrong.txt'), '误带文件');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '误带文件']);
  g(f.work, ['push', 'origin', 'HEAD:' + f.branch]);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'review');
  f.labels.splice(0);
  g(f.work, ['rm', 'wrong.txt']);
  await writeFile(join(f.work, root, 'SKILL.md'), '# 已补充');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '补充材料']);
  g(f.work, ['push', 'origin', 'HEAD:' + f.branch]);
  g(f.work, ['switch', 'main']);
  await writeFile(join(f.work, 'storefront/PROJECT.md'), '# 新首页');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '更新首页']);
  g(f.work, ['push', 'origin', 'main']);
  const result = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(result.status, 'merged');
  assert.equal(g(f.repo, ['rev-parse', 'main:' + root]), g(f.repo, ['rev-parse', f.branch + ':' + root]));
  assert.equal(g(f.repo, ['show', 'main:storefront/PROJECT.md']), '# 新首页');
});
const { dream } = await import('../../packages/curator/dist/dreaming.js');
async function put(dir, file, body) {
  await mkdir(dirname(join(dir, file)), { recursive: true });
  await writeFile(join(dir, file), body);
}
test('Dreaming 发布真实 Git 编辑，并发更新后从人工版本重试', async (t) => {
  const f = await fixture(t);
  await processItem(slug, 'submission', 5, f.opts);
  const source = 'storefront/members/demo/abc.md',
    page = 'storefront/repos/runner/resume.md';
  const result = await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir, { base }) => {
    assert.equal(g(dir, ['rev-parse', 'HEAD']), base);
    assert.match(await readFile(join(dir, source), 'utf8'), /原检查点/);
    await put(
      dir,
      page,
      '# 恢复\n[来源](https://github.com/' + slug + '/blob/' + base + '/' + source + '#L1-L2)',
    );
    await put(dir, 'storefront/PROJECT.md', '# Wiki\n[恢复](repos/runner/resume.md)');
    g(dir, ['add', page]);
    g(dir, ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', 'commit', '-m', '恢复']);
    return '整理了恢复步骤';
  });
  assert.equal(g(f.repo, ['rev-parse', 'main']), result.commit);
  assert.deepEqual(result.counts, { added: 1, updated: 1, verified: 1 });
  assert.ok(Number.isFinite(Date.parse(result.preparedAt)));
  assert.match(g(f.repo, ['show', 'main:' + page]), /members\/demo\/abc.md/);
  assert.equal(g(f.repo, ['rev-parse', 'main:' + source]), g(f.repo, ['rev-parse', f.branch + ':' + source]));
  assert.deepEqual(await dream(slug, 'storefront', f.stateDir, f.host, false, () => assert.fail()), result);
  await assert.rejects(
    dream(slug, 'storefront', f.stateDir, f.host, true, async (dir) => {
      g(f.work, ['pull', '--ff-only', 'origin', 'main']);
      await put(f.work, page, '# 人工版本');
      g(f.work, ['add', page]);
      g(f.work, ['commit', '-m', '人工修订']);
      g(f.work, ['push', 'origin', 'main']);
      await put(dir, page, '# 过期版本');
      return '修改';
    }),
    /默认分支已更新/,
  );
  const retry = await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir, task) => {
    assert.equal(task.previousCommit, result.commit);
    assert.equal(await readFile(join(dir, page), 'utf8'), '# 人工版本');
    return '保留人工修订';
  });
  assert.equal(retry.commit, g(f.repo, ['rev-parse', 'main']));
});

test('同仓其他项目的变更不会触发本项目的定时整理', async (t) => {
  const f = await fixture(t);
  await dream(slug, 'storefront', f.stateDir, f.host, false, async () => '已整理商城');
  g(f.work, ['switch', 'main']);
  await put(f.work, 'merchant-console/PROJECT.md', '# 商家后台');
  g(f.work, ['add', 'merchant-console']);
  g(f.work, ['commit', '-m', '添加独立项目']);
  g(f.work, ['push', 'origin', 'main']);
  const result = await dream(slug, 'storefront', f.stateDir, f.host, false, () =>
    assert.fail('商城没有新输入'),
  );
  assert.equal(result.summary, '已整理商城');
  assert.equal(result.commit, g(f.repo, ['rev-parse', 'main']));
});

test('Dreaming 中断重启时核对远端提交，恢复已准备或已送达的发布', async (t) => {
  const f = await fixture(t);
  const base = g(f.repo, ['rev-parse', 'main']);
  const published = await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir, { base }) => {
    await put(
      dir,
      'storefront/rule/note.md',
      '已验证[依据](https://github.com/' + slug + '/blob/' + base + '/format.md)',
    );
    await put(dir, 'storefront/PROJECT.md', '# Wiki\n[说明](rule/note.md)');
    return '收录';
  });
  const saved = join(f.stateDir, 'dreaming.json'),
    pending = join(f.stateDir, 'dreaming-pending.json');
  const report = JSON.parse(await readFile(saved, 'utf8'));
  for (const head of [base, published.commit]) {
    g(f.repo, ['update-ref', 'refs/heads/main', head]);
    await rm(saved);
    await writeFile(pending, JSON.stringify({ base, report }));
    assert.deepEqual(
      await dream(slug, 'storefront', f.stateDir, f.host, false, () => assert.fail('已完成的内容不重复处理')),
      published,
    );
    assert.equal(g(f.repo, ['rev-parse', 'main']), published.commit);
  }
  g(f.repo, ['update-ref', 'refs/heads/main', base]);
  await rm(saved);
  await writeFile(pending, JSON.stringify({ base, report }));
  f.host.openConflicts = async () => [
    {
      issue: { number: 7, user: { login: 'demo' } },
      dispute: {
        scope: 'team',
        id: 'tc-' + 'b'.repeat(24),
        login: 'team',
        targets: ['storefront/rule/note.md'],
      },
    },
  ];
  const recovered = await dream(slug, 'storefront', f.stateDir, f.host, true, async () => '已重新检查');
  assert.equal(recovered.commit, base);
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
});

test('团队提问回复触发增量整理，手动复核允许空跑', async (t) => {
  const f = await fixture(t);
  const base = g(f.repo, ['rev-parse', 'main']);
  const run = async (manual, verify) =>
    dream(slug, 'storefront', f.stateDir, f.host, manual, async (dir, task) => {
      assert.equal(g(dir, ['rev-parse', 'HEAD']), base);
      verify(task);
      return '复核';
    });
  await run(false, (task) => assert.deepEqual(task.issues, [6]));
  await run(false, () => assert.fail());
  f.issue.comments = 1;
  await run(false, (task) => {
    assert.deepEqual(task.issues, [6]);
    assert.equal(task.previousCommit, base);
  });
  await run(true, (task) => {
    assert.deepEqual(task.issues, []);
    assert.ok(task.manual);
  });
});

async function isolatedGh(t, f, issues = []) {
  const dir = join(f.temp, 'mock-gh');
  await mkdir(dir);
  await installGh(dir, new URL('./fixtures/team-gh.mjs', import.meta.url));
  const db = join(dir, 'mock.json');
  await writeFile(db, JSON.stringify({ repo: slug, remote: f.repo, issues, assignable: ['demo'] }));
  const env = {
    PATH: dir + delimiter + process.env.PATH,
    GH_CONFIG_DIR: dir,
    GH_TOKEN: 'test-fixture',
    GITHUB_TOKEN: 'test-fixture',
    GH_REPO: slug,
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  const read = async () => JSON.parse(await readFile(db, 'utf8'));
  return {
    db,
    read,
    host: {
      ...f.host,
      teamIssues: async () =>
        (await read()).issues.map((i) => ({
          ...i,
          html_url: 'https://github.com/' + slug + '/issues/' + i.number,
          comments: i.comments.length,
        })),
      comments: async (n) =>
        (await read()).issues
          .find((i) => i.number === n)
          .comments.map((c, i) => ({
            id: i + 1,
            user: c.author,
            body: c.body,
            updated_at: '2026-12-01T00:00:00Z',
          })),
      createQuestion: async (title, body) => {
        const data = await read();
        const n = Math.max(60, ...data.issues.map((i) => i.number)) + 1;
        const issue = {
          number: n,
          title,
          body,
          html_url: 'https://github.com/' + slug + '/issues/' + n,
          state: 'open',
          comments: [],
          assignees: [],
          labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
        };
        data.issues.push(issue);
        await writeFile(db, JSON.stringify(data));
        return issue;
      },
    },
  };
}
test('正式入口把 Skill 和真实检出交给 CLI，Issue 和 Wiki 的改动直接生效', async (t) => {
  const f = await fixture(t);
  const { read, host } = await isolatedGh(t, f, [{ ...f.issue, comments: [] }]);
  const bin = process.env.GH_CONFIG_DIR;
  const outage = join(bin, 'offline');
  const packageProblem = join(bin, 'missing-package-identity');
  const script =
    process.platform === 'win32' ? join(bin, 'node_modules/@openai/codex/bin/codex.js') : join(bin, 'codex');
  await mkdir(dirname(script), { recursive: true });
  if (process.platform === 'win32') await writeFile(join(bin, 'codex.cmd'), '');
  await writeFile(
    script,
    `#!/usr/bin/env node
const fs=require('node:fs'),cp=require('node:child_process'),assert=require('node:assert/strict');
const args=process.argv.slice(2), input=fs.readFileSync(0,'utf8');
const output=args[args.indexOf('--output-last-message')+1];
const schema=JSON.parse(fs.readFileSync(args[args.indexOf('--output-schema')+1],'utf8'));
assert.deepEqual(schema.properties.status.enum,['completed','tool_error']);
if(fs.existsSync(${JSON.stringify(packageProblem)})){
  const task=JSON.parse(input.trim().split('\\n').at(-1));
  if(!args.some(a=>a.startsWith('mcp_servers.superwiki.url='))){
    fs.writeFileSync('storefront/rule/unfinished.md','# 首次尝试的临时改动');
    fs.writeFileSync(output,JSON.stringify({status:'tool_error',summary:'Windows command service has no package identity'}));
  }else{
    const call=${callAgentTool.toString()};
    (async()=>{
      const {paths}=await call('list_files',{prefix:'storefront/rule/',page:''});
      assert.ok(!paths.includes('storefront/rule/unfinished.md'));
      const diff=await call('read_file',{path:'team_experience_diff.md',revision:'',start:'',count:''});
      assert.ok(diff.lines.length);
      await call('write_file',{path:'storefront/rule/fallback.md',body:'# 已复核 [依据](https://github.com/'+task.repo+'/blob/'+task.base+'/format.md)'});
      await call('write_file',{path:'storefront/PROJECT.md',body:'# Wiki [核实](rule/evidence.md) [验收](rule/fallback.md)'});
      assert.deepEqual(await call('check_changes',{}),{valid:true});
      fs.writeFileSync(output,JSON.stringify({status:'completed',summary:'通过文件工具复核'}));
    })().catch(error=>{console.error(error);process.exitCode=1;});
  }
}else{
if(fs.existsSync(${JSON.stringify(outage)})){
  fs.writeFileSync(output,JSON.stringify({status:'tool_error',summary:'GitHub HTTP 503'}));
  process.exit(0);
}
assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
assert.ok(!args.some(a=>a.includes('mcp_servers')||a==='shell_tool'));
const task=JSON.parse(input.trim().split('\\n').at(-1));
assert.equal(process.env.GH_REPO,task.repo);
assert.equal(cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),task.base);
if(task.number){
  assert.match(input,/name: superwiki-issue/);
  cp.execFileSync('gh',['issue','comment',String(task.number),'--body','已核实。\\n'+task.receipt]);
}else{
  assert.match(input,/name: superwiki-dreaming/);
  fs.writeFileSync('storefront/rule/evidence.md','# 已核实 [依据](https://github.com/'+task.repo+'/blob/'+task.base+'/format.md)');
  fs.writeFileSync('storefront/PROJECT.md','# Wiki [验收](rule/evidence.md)');
}
fs.writeFileSync(output,JSON.stringify({status:'completed',summary:'已核实',...(task.number ? {resolved:false,answer:'',next:'none',owners:[]} : {})}));
}
`,
    { mode: 0o755 },
  );
  const issueHost = {
    ...host,
    comments: async () =>
      (await read()).issues[0].comments.map((c, i) => ({
        id: i + 1,
        user: c.author,
        body: c.body,
        updated_at: '2026-01-01T00:00:00Z',
      })),
  };
  const processIssue = () =>
    processItem(slug, 'bounty', 6, { projectId: 'storefront', stateDir: f.stateDir, host: issueHost });
  const processWiki = () => dream(slug, 'storefront', f.stateDir, host, false);
  await writeFile(outage, '503');
  await assert.rejects(processIssue(), /受阻.*503/);
  await assert.rejects(processWiki(), /受阻.*503/);
  assert.equal((await read()).issues[0].comments.length, 0);
  await rm(outage);
  assert.equal((await processIssue()).status, 'unassigned');
  assert.equal((await read()).issues[0].comments.length, 1);
  const report = await processWiki();
  assert.match(g(f.repo, ['show', report.commit + ':storefront/rule/evidence.md']), /已核实.*format.md/);
  if (process.platform === 'win32') {
    await writeFile(packageProblem, '');
    const recovered = await dream(slug, 'storefront', f.stateDir, host, true);
    assert.equal(recovered.summary, '通过文件工具复核');
    assert.match(g(f.repo, ['show', recovered.commit + ':storefront/rule/fallback.md']), /已复核/);
    assert.equal(g(f.repo, ['ls-tree', recovered.commit, 'storefront/rule/unfinished.md']), '');
  }
});
test('直接通过 gh 发起求证后中断，按远端讨论继续', async (t) => {
  const f = await fixture(t);
  const { read, host } = await isolatedGh(t, f);
  let calls = 0;
  const act = async (dir) => {
    const gh = (...args) => execFileSync('gh', args, { cwd: dir, encoding: 'utf8' });
    const issues = JSON.parse(gh('issue', 'list', '--json', 'number,title'));
    if (!issues.some((i) => i.title === '版本'))
      gh(
        'issue',
        'create',
        '--label',
        'bounty',
        '--label',
        'project:storefront',
        '--title',
        '版本',
        '--body',
        '请确认版本',
      );
    if (++calls === 1) throw Error('连接中断');
    return '已发起求证';
  };
  await assert.rejects(dream(slug, 'storefront', f.stateDir, host, false, act), /连接中断/);
  await dream(slug, 'storefront', f.stateDir, host, false, act);
  assert.equal((await read()).issues.length, 1);
});

test(
  '真实 Codex + 本地 Git：首次建库、单会话补读、格式自定义、增量更正和空跑',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const { dream } = await import('../../packages/curator/dist/dreaming.js');
    const source = 'storefront/members/mei/retry.md',
      target = 'storefront/runbooks/payments-retry.md';
    const f = await fixture(t, async (work) => {
      await mkdir(join(work, 'storefront/members/mei'), { recursive: true });
      await writeFile(
        join(work, source),
        '# 演练记录\n\n当前线上仍使用 payments v2，值班人员需要退款恢复时可直接查用以下演练结论。\n\n' +
          '原始采样计数日志。\n'.repeat(1600) +
          '\n截至 2026 年 12 月，维护者已用两次生产等价演练确认：payments v2 退款恢复超时须使用 retry-once，重试一次后转人工。这是现行值班流程。\n',
      );
      await writeFile(
        join(work, 'format.md'),
        '本库按项目归档值班手册。storefront 项目的 payments 退款恢复手册固定写入 storefront/runbooks/payments-retry.md，注明适用版本、参数和固定版本来源。',
      );
    });
    const { host } = await isolatedGh(t, f);
    const invoke = () => dream(slug, 'storefront', f.stateDir, host, false);
    const first = await invoke();
    assert.ok(g(f.repo, ['ls-tree', 'main', target]), first.summary);
    const page = g(f.repo, ['show', 'main:' + target]);
    assert.match(page, /retry-once/);
    assert.ok(page.includes(source));
    assert.deepEqual(await invoke(), first);
    g(f.work, ['switch', 'main']);
    g(f.work, ['pull', '--ff-only', 'origin', 'main']);
    const update = 'storefront/members/mei/retry-v3.md';
    await writeFile(
      join(f.work, update),
      '# 新版本已验证\npayments v3 值班手册更正。2026 年 12 月演练复现：恢复退款使用 retry-twice，重试两次后转人工。v2 仍使用 retry-once。',
    );
    g(f.work, ['add', update]);
    g(f.work, ['commit', '-m', 'v3 演练']);
    g(f.work, ['push', 'origin', 'main']);
    const second = await invoke();
    const merged = g(f.repo, ['show', 'main:' + target]);
    assert.match(merged, /retry-twice/);
    assert.match(merged, /retry-once/);
    assert.ok(merged.includes(update));
    assert.notEqual(second.commit, first.commit);
    assert.deepEqual(await invoke(), second);
  },
);

test('Dreaming 中断重试、完整 Skill 附件、格式迁移以及防止损坏旧链接', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const memberRoot = 'storefront/members/lin',
    skillRoot = memberRoot + '/refund-check',
    dest = 'storefront/skill/refund-check';
  const src = skillRoot + '/SKILL.md',
    page = 'storefront/workflow/recover.md',
    next = 'storefront/runbooks/recover.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, skillRoot, 'scripts'), { recursive: true });
    await writeFile(join(work, src), '# 检查退款\n[脚本](scripts/check.sh)');
    await writeFile(join(work, skillRoot, 'scripts/check.sh'), 'echo ok\n', { mode: 0o755 });
    g(work, ['add', '--chmod=+x', '--', skillRoot + '/scripts/check.sh']);
    await writeFile(join(work, skillRoot, 'sample.bin'), Buffer.from([0, 255, 9]));
    await mkdir(join(work, 'storefront/workflow'), { recursive: true });
    await writeFile(join(work, page), '# 恢复退款');
    await writeFile(join(work, 'storefront/skill/index.md'), '[恢复](../workflow/recover.md)');
    for (let i = 0; i < 26; i++)
      await writeFile(join(work, memberRoot, 'note-' + i + '.md'), '# 退款\n同一次演练。');
  });
  let runs = 0;
  const decide = async (dir) => {
    assert.equal((await readdir(join(dir, memberRoot))).length, 27);
    await mkdir(dirname(join(dir, dest)), { recursive: true });
    await cp(join(dir, skillRoot), join(dir, dest), { recursive: true });
    // Explicitly stage the source mode, including on filesystems without executable bits.
    const script = dest + '/scripts/check.sh';
    await chmod(join(dir, script), 0o644);
    g(dir, ['add', '--chmod=+x', '--', script]);

    await put(
      dir,
      'storefront/skill/index.md',
      '[恢复](../workflow/recover.md)\n[检查](refund-check/SKILL.md)',
    );
    if (++runs === 1) throw Error('任务中断');
    return '收录完整 Skill';
  };
  await assert.rejects(dream(slug, 'storefront', f.stateDir, f.host, false, decide), /任务中断/);
  await dream(slug, 'storefront', f.stateDir, f.host, false, decide);
  for (const name of ['SKILL.md', 'sample.bin', 'scripts/check.sh']) {
    assert.equal(
      g(f.repo, ['rev-parse', 'main:' + skillRoot + '/' + name]),
      g(f.repo, ['rev-parse', 'main:' + dest + '/' + name]),
    );
  }
  assert.match(g(f.repo, ['ls-tree', 'main', dest + '/scripts/check.sh']), /^100755/);
  g(f.work, ['switch', 'main']);
  g(f.work, ['pull', '--ff-only', 'origin', 'main']);
  await writeFile(join(f.work, 'format.md'), '将 workflow 中的正式页迁移到 runbooks，修复导航。');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '调整格式']);
  g(f.work, ['push', 'origin', 'main']);
  const migrate = async (dir) => {
    await mkdir(dirname(join(dir, next)), { recursive: true });
    g(dir, ['mv', page, next]);
    return '迁移';
  };
  await assert.rejects(dream(slug, 'storefront', f.stateDir, f.host, false, migrate), /链接目标不存在/);
  await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir) => {
    await migrate(dir);
    await put(
      dir,
      'storefront/skill/index.md',
      '[恢复](../runbooks/recover.md)\n[检查](refund-check/SKILL.md)',
    );
    return '迁移并修复导航';
  });
  assert.equal(g(f.repo, ['show', 'main:' + next]), '# 恢复退款');
  assert.equal(g(f.repo, ['ls-tree', 'main', page]), '');
});

test('Dreaming 不能断开已有知识的最后一条入口，允许改换导航并保留原有孤页', async (t) => {
  const index = 'storefront/skill/index.md';
  const f = await fixture(t, async (work) => {
    await put(work, index, '[恢复](restore/SKILL.md)');
    await put(work, 'storefront/skill/restore/SKILL.md', '# 恢复\n[核对步骤](steps.md)');
    await put(work, 'storefront/skill/restore/steps.md', '# 核对步骤');
  });
  const base = g(f.repo, ['rev-parse', 'main']);
  await assert.rejects(
    dream(slug, 'storefront', f.stateDir, f.host, false, async (dir) => {
      await put(dir, index, '# 领域经验');
      return '移除唯一入口';
    }),
    /失去导航入口.*restore\/SKILL\.md.*restore\/steps\.md/,
  );
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
  const result = await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir) => {
    await put(dir, index, '# 领域经验');
    await put(dir, 'storefront/PROJECT.md', '# Wiki\n[恢复](skill/restore/SKILL.md)');
    return '将入口移至项目首页';
  });
  assert.match(g(f.repo, ['show', result.commit + ':storefront/PROJECT.md']), /restore\/SKILL\.md/);
});

test('Dreaming 缺失格式、原件修改、越界引用和坏链接均不推进进度', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const src = 'storefront/members/demo/note.md',
    page = 'storefront/rule/note.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, 'storefront/members/demo'), { recursive: true });
    await writeFile(join(work, src), '# A\n实测');
  });
  const base = g(f.repo, ['rev-parse', 'main']);
  for (const [file, body, error] of [
    [page, '[假来源](https://github.com/' + slug + '/blob/' + base + '/' + src + '#L99)', /行段无效/],
    [page, '[坏链接](missing.md)', /链接目标不存在/],
    ['format.md', '覆盖格式', /超出/],
    [src, '覆盖原件', /超出/],
  ]) {
    await assert.rejects(
      dream(slug, 'storefront', f.stateDir, f.host, false, async (dir) => {
        await put(dir, file, body);
        return '编辑';
      }),
      error,
    );
  }
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
  g(f.work, ['switch', 'main']);
  g(f.work, ['rm', 'format.md']);
  g(f.work, ['commit', '-m', '缺少规范']);
  g(f.work, ['push', 'origin', 'main']);
  await assert.rejects(
    dream(slug, 'storefront', f.stateDir, f.host, false, () => assert.fail()),
    /缺少.*format.md/,
  );
});

test(
  '真实 Codex + 本地 Git：缺少版本的事实进入求证，回复触发业务 Skill 更新',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const { dream } = await import('../../packages/curator/dist/dreaming.js');
    const a = 'storefront/members/mei/retry.md',
      b = 'storefront/members/lin/timeout.md',
      personal = 'storefront/members/lin/env.md';
    const entry = 'storefront/repos/payments/skill/check-refund/SKILL.md',
      ref = 'storefront/repos/payments/skill/check-refund/references/policy.md';
    const f = await fixture(t, async (work) => {
      for (const path of [a, b, entry, ref]) await mkdir(join(work, path, '..'), { recursive: true });
      await writeFile(join(work, a), '# 退款\n当前生产 payments v2，网关超时自动重试一次。生效条件未记录。');
      await writeFile(
        join(work, b),
        '# 退款\n另一次网关超时演练重试三次。尚未核对这次环境的版本，需要重放并确认版本。',
      );
      await writeFile(
        join(work, personal),
        '# Lin 的本机\nLin 的联调用例固定在 bookstore-dev 工作目录。只适用于 Lin 个人。',
      );
      await writeFile(
        join(work, entry),
        '---\nname: check-refund\ndescription: 检查支付退款状态\n---\n# 退款检查\n[策略](references/policy.md)',
      );
      await writeFile(join(work, ref), '# 退款策略\n超时后查网关状态。');
      await writeFile(
        join(work, 'format.md'),
        '个人环境归 storefront/members/<login>/environment.md。payments 退款策略在已有 check-refund Skill 的 references/policy.md 内维护；跨版本分别写明。来源以固定链接引用。',
      );
    });
    const { host, read, db } = await isolatedGh(t, f);
    const invoke = () => dream(slug, 'storefront', f.stateDir, host, false);
    await invoke();
    const stored = await read();
    assert.equal(stored.issues.length, 1);
    assert.equal(g(f.repo, ['ls-tree', 'main', 'storefront/members/lin/environment.md']), '');
    assert.match(g(f.repo, ['show', 'main:' + personal]), /bookstore-dev/);
    stored.issues[0].comments.push({
      author: { login: 'lin' },
      body: '与网关维护者一起重放验证：生产 v2 重试一次；另一份记录版本标签错误，实为 v3，重试三次。两份记录都确认同一网关。',
    });
    await writeFile(db, JSON.stringify(stored));
    await invoke();
    const policy = g(f.repo, ['show', 'main:' + ref]);
    assert.match(policy, /v2/i);
    assert.match(policy, /v3/i);
    assert.ok(policy.includes('/issues/61'));
    assert.equal((await read()).issues.length, 1);
  },
);

test(
  '真实 Codex + 分发 CLI：curator dream 从工作器启动 Skill 并发布到隔离 Git 仓',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const f = await fixture(t, async (work) => {
      await mkdir(join(work, 'storefront/members/lin'), { recursive: true });
      await writeFile(
        join(work, 'storefront/members/lin/environment.md'),
        '# 报告恢复检查\n\n在受控测试环境的两次恢复演练中，只有生成检查点时报告仍无法读取。先重建索引，再回读报告，才能确认恢复成功。维护者确认这是当前的报告恢复验收步骤。\n\n本次使用 Lin 的联调沙盒 teal-sandbox-711，该名称只适用于 Lin。',
      );
      await writeFile(
        join(work, 'format.md'),
        '本测试环境的报告复核经验归入 storefront/memory/report-check.md，固定版本引用原件。',
      );
    });
    await mkdir(f.stateDir, { recursive: true });
    await isolatedGh(t, f);
    const { fileURLToPath } = await import('node:url');
    const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
    await mkdir(join(f.work, '.superwiki'), { recursive: true });
    await writeFile(
      join(f.work, '.superwiki/config.json'),
      JSON.stringify({ repo: slug, projectId: 'storefront', memberLogin: 'demo' }),
    );
    const args = [cli, 'curator', 'dream', '--project', f.work, '--json'];
    const result = JSON.parse(
      execFileSync(process.execPath, args, {
        env: {
          ...process.env,
          SUPERWIKI_CURATOR_HOME: f.stateDir,
        },
        encoding: 'utf8',
        timeout: 300000,
      }),
    );
    assert.equal(result.dreaming.commit, g(f.repo, ['rev-parse', 'main']));
    const page = g(f.repo, ['show', 'main:storefront/memory/report-check.md']);
    assert.match(page, /重建/);
    assert.match(page, /读回|回读|重新读取|读取/);
    assert.match(page, /受控|演练|测试环境/);
    assert.match(page, /\/blob\/[a-f0-9]{40}\/storefront\/members\/lin\/environment\.md/);
    assert.match(g(f.repo, ['show', 'main:storefront/members/lin/environment.md']), /teal-sandbox-711/);
  },
);

test('Dreaming 同时触发仅发布一次，已处理来源被更正或撤回时复核原页', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const source = 'storefront/members/demo/limit.md',
    page = 'storefront/rule/limit.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, 'storefront/members/demo'), { recursive: true });
    await writeFile(join(work, source), '# 配额\n版本 A 配额为 7。');
  });
  let calls = 0;
  const edit = async (dir, { base, previousCommit }) => {
    calls++;
    if (previousCommit) assert.match(g(dir, ['diff', '--name-only', previousCommit, base]), /limit.md/);
    const text = await readFile(join(dir, source), 'utf8').catch((e) => {
      if (e.code !== 'ENOENT') throw e;
      return '原记录已撤回。';
    });
    await put(
      dir,
      'storefront/PROJECT.md',
      text === '原记录已撤回。' ? '# Wiki' : '# Wiki\n[配额](rule/limit.md)',
    );
    if (text === '原记录已撤回。') await rm(join(dir, page));
    else
      await put(
        dir,
        page,
        text + '\n[实测](https://github.com/' + slug + '/blob/' + base + '/' + source + '#L2)',
      );
    return '复核配额';
  };
  const invoke = () => dream(slug, 'storefront', f.stateDir, f.host, false, edit);
  const [a, b] = await Promise.all([invoke(), invoke()]);
  assert.equal(a.commit, b.commit);
  assert.equal(calls, 1);
  g(f.work, ['switch', 'main']);
  g(f.work, ['pull', '--ff-only', 'origin', 'main']);
  await writeFile(join(f.work, source), '# 配额\n版本 A 实测配额为 9。');
  g(f.work, ['add', source]);
  g(f.work, ['commit', '-m', '更正']);
  g(f.work, ['push', 'origin', 'main']);
  await invoke();
  assert.match(g(f.repo, ['show', 'main:' + page]), /配额为 9/);
  g(f.work, ['pull', '--ff-only', 'origin', 'main']);
  g(f.work, ['rm', source]);
  g(f.work, ['commit', '-m', '撤回']);
  g(f.work, ['push', 'origin', 'main']);
  await invoke();
  await invoke();
  assert.equal(calls, 3);
  assert.equal(g(f.repo, ['ls-tree', 'main', '--', page]), '');
});

test('来源重命名和撤回后，历史固定链接仍可查，独立来源保留有效结论，策略升级触发全量复核', async (t) => {
  const first = 'storefront/members/mei/probe.md',
    second = 'storefront/members/lin/probe.md',
    renamed = first.replace('probe.md', 'renamed.md');
  const page = 'storefront/runbooks/check.md';
  const f = await fixture(t, (dir) => put(dir, first, '# 原实验\n共同观察\n第一组特有结果\n'));
  const input = g(f.repo, ['rev-parse', 'main']);
  const url = (commit, path, range) =>
    'https://github.com/' + slug + '/blob/' + commit + '/' + path + '#' + range;
  const act = (manual, fn) => dream(slug, 'storefront', f.stateDir, f.host, manual, fn);
  const advance = async (fn, title) => {
    g(f.work, ['switch', 'main']);
    g(f.work, ['pull', '--ff-only', 'origin', 'main']);
    await fn();
    g(f.work, ['add', '-A']);
    g(f.work, ['commit', '-m', title]);
    g(f.work, ['push', 'origin', 'main']);
    return g(f.repo, ['rev-parse', 'main']);
  };
  await act(false, async (dir) => {
    await put(dir, page, '# 检查报告\n共同观察，第一组特有结果。[首测](' + url(input, first, 'L2-L3') + ')');
    await put(dir, 'storefront/PROJECT.md', '# Wiki\n[检查报告](runbooks/check.md)');
    return '新增手册';
  });
  const beforePromptChange = g(f.repo, ['rev-parse', 'main']);
  const promptAssets = join(f.stateDir, 'prompt-assets');
  const promptPath = 'curator/superwiki-dreaming/SKILL.md';
  const baselinePrompt = await readFile(new URL('../../assets/' + promptPath, import.meta.url), 'utf8');
  await put(promptAssets, promptPath, baselinePrompt + '\n以本轮材料为起点。\n');
  const previousAssets = process.env.SUPERWIKI_ASSETS_DIR;
  try {
    process.env.SUPERWIKI_ASSETS_DIR = promptAssets;
    const unchanged = await act(false, () => assert.fail('提示词变化不应独立触发复核'));
    assert.equal(unchanged.commit, beforePromptChange);
  } finally {
    if (previousAssets === undefined) delete process.env.SUPERWIKI_ASSETS_DIR;
    else process.env.SUPERWIKI_ASSETS_DIR = previousAssets;
  }
  const another = await advance(() => put(f.work, second, '# 独立重建\n共同观察\n'), '独立复测');
  await act(false, async (dir, task) => {
    assert.equal(task.previousCommit, beforePromptChange);
    await put(
      dir,
      page,
      (await readFile(join(dir, page), 'utf8')) + '\n[独立复测](' + url(another, second, 'L2') + ')',
    );
    return '补入第二个来源';
  });
  await advance(async () => g(f.work, ['mv', first, renamed]), '改名');
  await act(false, async (dir) => {
    assert.match(await readFile(join(dir, 'team_experience_diff.md'), 'utf8'), /R100/);
    return '核对历史出处';
  });
  await advance(async () => g(f.work, ['rm', renamed]), '撤回第一组');
  await act(false, async (dir) => {
    const before = await readFile(join(dir, page), 'utf8');
    assert.match(before, /第一组特有/);
    await put(dir, page, '# 检查报告\n共同观察。[独立复测](' + url(another, second, 'L2') + ')');
    return '保留第二组复现的观察，移除第一组独有结果';
  });
  assert.doesNotMatch(g(f.repo, ['show', 'main:' + page]), /第一组特有/);
  assert.match(g(f.repo, ['show', input + ':' + first]), /第一组特有/);
  const checkpoint = join(f.stateDir, 'dreaming.json'),
    state = JSON.parse(await readFile(checkpoint, 'utf8'));
  delete state.strategy;
  await writeFile(checkpoint, JSON.stringify(state));
  const review = await act(false, async (dir, task) => {
    assert.equal(task.previousCommit, undefined);
    assert.match(await readFile(join(dir, 'team_experience_diff.md'), 'utf8'), /全量复核/);
    await put(dir, page, '# 检查报告\n只依赖已撤回来源。[过期](' + url(input, first, 'L2-L3') + ')');
    return '过期证据';
  }).catch((e) => e);
  assert.match(review.message, /仍然有效/);
  await advance(() => put(f.work, 'storefront/curator/memory.md', '整理手册更新。'), '调整策略');
  const result = await act(false, async (_dir, task) => {
    assert.equal(task.previousCommit, undefined);
    return '更新策略后复核';
  });
  assert.equal((await act(false, () => assert.fail())).commit, result.commit);
});

test('团队与成员裁决保持独立权限；团队工具按项目和基线分页并拒绝读取其他项目', async (t) => {
  const { dreamTools } = await import('../../packages/curator/dist/dream-workspace.js');
  const { checkTeamCase, parseDreamAction } = await import('../../packages/curator/dist/dream-actions.js');
  const { checkConflict } = await import('../../packages/core/dist/index.js');
  const id = 'tc-' + 'a'.repeat(24);
  const tc = {
    id,
    login: 'team',
    scope: 'team',
    sources: ['来源一', '来源二'],
    observations: ['观察一', '观察二'],
    options: ['甲', '乙'],
    question: '如何选择？',
    targets: ['storefront/runbooks/order.md'],
  };
  assert.equal(checkTeamCase('storefront', tc, id), tc);
  for (const path of [
    'storefront/members/lin/raw.md',
    'storefront/curator/memory.md',
    'other/workflow/note.md',
  ])
    assert.throws(() => checkTeamCase('storefront', { ...tc, targets: [path] }, id));
  const pc = { ...tc, id: 'pc-' + 'a'.repeat(24), login: 'lin' };
  assert.throws(() => checkConflict('storefront', pc, 'lin', pc.id));
  const source = 'storefront/members/lin/raw.md';
  const f = await fixture(t, (dir) => put(dir, source, '# 实测\n第一行\n第二行\n'));
  const base = g(f.repo, ['rev-parse', 'main']);
  const task = { repo: slug, projectId: 'storefront', base };
  await dream(slug, 'storefront', f.stateDir, f.host, false, async (dir) => {
    const tools = await dreamTools(dir, task, new Map([['team_experience_diff.md', '变化']]));
    const read = await tools.read_file.call({ path: source, revision: base, start: '2', count: '1' });
    assert.deepEqual(read.lines, ['第一行']);
    await assert.rejects(
      tools.read_file.call({ path: 'other/private.md', revision: base, start: '', count: '' }),
      /超出/,
    );
    await assert.rejects(tools.write_file.call({ path: source, body: '覆盖' }), /只能修改/);
    await assert.rejects(
      tools.read_file.call({ path: source, revision: 'HEAD~1', start: '', count: '' }),
      /历史提交/,
    );
    await assert.rejects(
      parseDreamAction('questions/test.md', '# 求证\n请任选', task.projectId, async () => false),
      /来源/,
    );
    return '只读核对';
  });
});

test('共享知识自动登记已核实的来源，仓库专用目录优先，未确认的来源不登记', async (t) => {
  const source = 'storefront/members/demo/origin.md';
  const secondary = 'storefront/members/demo/projects.md';
  const f = await fixture(t, async (dir) => {
    await put(dir, source, '# 专用');
    await put(dir, secondary, '# 共享');
  });
  const base = g(f.repo, ['rev-parse', 'main']);
  const link = (path) => '[原文](https://github.com/' + slug + '/blob/' + base + '/' + path + ')';
  const tree = await writeGitTree(f.repo, base, [
    { path: 'storefront/guide/info.md', mode: '100644', body: link(source) + '\n' + link(secondary) },
    { path: 'storefront/rule/rules.md', mode: '100644', body: link(secondary) },
    { path: 'storefront/repos/engine/usage.md', mode: '100644', body: link(source) },
  ]);
  const indexPath = 'storefront/PROJECT.md';
  const registered = await bindDreamDirectories(f.repo, base, tree, slug, {
    project: 'storefront',
    indexPath,
    indexPresent: true,
    directories: new Map(),
    origins: {
      [source]: [{ remote: 'github.com/me/fork', project: { id: 100, name: 'demo/engine' } }],
      [secondary]: [
        { remote: 'github.com/demo/other', project: { id: 101, name: 'demo/other' } },
        { remote: 'github.com/demo/third', project: { id: 102, name: 'demo/third' } },
        { remote: 'github.com/demo/pending', project: null },
      ],
    },
  });
  const index = g(f.repo, ['show', registered + ':' + indexPath]);
  assert.deepEqual(
    repositoryDirectories(index),
    new Map([
      [100, 'engine'],
      [101, '.'],
      [102, '.'],
    ]),
  );
  assert.match(index, /github\.com\/demo\/engine/);
  assert.doesNotMatch(index, /pending/);
});

test('团队提问结案写入前检查待裁决页面和新增知识入口', async (t) => {
  const f = await fixture(t);
  const base = g(f.repo, ['rev-parse', 'main']);
  let page = 'storefront/rule/rules.md';
  f.agent.bounty = async (dir) => {
    await writeFile(join(dir, page), '# 已验证的条件\n[讨论](' + f.issue.html_url + ')');
    f.host.openConflicts = async () => [
      {
        issue: { number: 7, user: { login: 'demo' } },
        dispute: {
          scope: 'team',
          id: 'tc-' + 'b'.repeat(24),
          login: 'team',
          targets: ['storefront/rule/rules.md'],
        },
      },
    ];
    return { summary: '已核实', answer: '已根据日志核实。', resolved: true };
  };
  await assert.rejects(processItem(slug, 'bounty', 6, f.opts), /等待团队裁决/);
  page = 'storefront/rule/evidence.md';
  await assert.rejects(processItem(slug, 'bounty', 6, f.opts), /新增页面需要/);
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
  assert.equal(f.issue.state, 'open');
  assert.equal(f.comments.length, 0);
});

test('团队提问先发布可复用知识，关单重试复用已发布的结论', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.agent.bounty = async (dir) => {
    calls++;
    await writeFile(join(dir, 'storefront/PROJECT.md'), '# Wiki\n[验收](rule/evidence.md)');
    await writeFile(
      join(dir, 'storefront/rule/evidence.md'),
      '# 已验证的条件\n[讨论](' + f.issue.html_url + ')',
    );
    return { summary: '待工作器发布并回贴关单。', answer: '已根据日志核实。', resolved: true };
  };
  let closes = 0;
  f.host.closeIssue = async () => {
    assert.match(g(f.repo, ['show', 'main:storefront/rule/evidence.md']), /已验证/);
    assert.equal(f.comments.length, 1);
    if (!closes++) throw Error('关闭时连接中断');
    f.issue.state = 'closed';
    return f.issue;
  };
  await assert.rejects(processItem(slug, 'bounty', 6, f.opts), /关闭时连接中断/);
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'closed');
  assert.equal(calls, 1);
  assert.match(f.comments[0].body, /^已根据日志核实。/);
  assert.doesNotMatch(f.comments[0].body, /待工作器发布/);
  assert.match(f.comments[0].body, /Wiki 更新/);
});

test('结案判断期间出现新的追问，不发布改动或关闭问题', async (t) => {
  const f = await fixture(t);
  const base = g(f.repo, ['rev-parse', 'main']);
  f.agent.bounty = async (dir) => {
    await writeFile(join(dir, 'storefront/PROJECT.md'), '# Wiki\n[验收](rule/evidence.md)');
    await writeFile(join(dir, 'storefront/rule/evidence.md'), '# 旧结论\n[讨论](' + f.issue.html_url + ')');
    await f.host.comment(6, '补充：另一个版本仍复现。');
    return { summary: '已解决', answer: '旧结论。', resolved: true };
  };
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'changed');
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
  assert.equal(f.issue.state, 'open');
});

test('已有答案可直接结案；Wiki 校验失败时保留开放问题', async (t) => {
  const f = await fixture(t);
  const base = g(f.repo, ['rev-parse', 'main']);
  let invalid = true;
  f.agent.bounty = async (dir) => {
    if (invalid) await writeFile(join(dir, 'storefront/curator/memory.md'), '改写项目约定');
    return { summary: '已核对。', answer: '已有条目回答了原问题。', resolved: true };
  };
  f.host.closeIssue = async () => {
    f.issue.state = 'closed';
    return f.issue;
  };
  await assert.rejects(processItem(slug, 'bounty', 6, f.opts), /超出正式知识范围/);
  assert.equal(f.issue.state, 'open');
  assert.equal(f.comments.length, 0);
  invalid = false;
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'closed');
  assert.equal(f.comments.length, 1);
  assert.match(f.comments[0].body, /已有条目/);
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
});

test('结案期间转交人工即暂停，回复后仍等待移除标签才重新判断', async (t) => {
  const f = await fixture(t);
  let calls = 0;
  f.agent.bounty = async () => {
    if (++calls === 1) f.issue.labels.push({ name: 'needs-human' });
    return { summary: '已核对', answer: '现行规则已覆盖。', resolved: true };
  };
  const run = () => processItem(slug, 'bounty', 6, f.opts);
  assert.equal((await run()).status, 'review');
  await f.host.comment(6, '收到');
  assert.equal((await run()).status, 'review');
  assert.equal(f.issue.state, 'open');
  assert.equal(calls, 1);
  f.issue.labels = f.issue.labels.filter((label) => label.name !== 'needs-human');
  assert.equal((await run()).status, 'closed');
  assert.equal(calls, 2);
});

test('多人求证等满 24 小时后复核，有路径继续等待，整体阻塞才清空分派转团队', async (t) => {
  const f = await fixture(t);
  const process = () => processItem(slug, 'bounty', 6, f.opts);
  const file = join(f.stateDir, slug, 'storefront', 'items', 'bounty-6.json');
  const elapse = async () => {
    const journal = JSON.parse(await readFile(file));
    journal.result.at = new Date(Date.now() - 86400001).toISOString();
    await writeFile(file, JSON.stringify(journal));
  };
  const checks = [];
  f.agent.bounty = async (_, task) => {
    checks.push(task.reassess);
    const next = ['assign', 'none', 'team'][checks.length - 1];
    return {
      summary: next === 'team' ? '各平台均无法复现，请核对外部环境。' : '等待已排期的补测。',
      resolved: false,
      next,
      owners: next === 'assign' ? ['lin', 'zhou'] : [],
    };
  };
  await process();
  await process();
  assert.deepEqual(checks, [false]);
  await elapse();
  await process();
  assert.deepEqual(f.issue.assignees, [{ login: 'lin' }, { login: 'zhou' }]);
  assert.ok(!f.issue.labels.some((l) => l.name === 'needs-human'));
  await elapse();
  await process();
  await process();
  assert.deepEqual(checks, [false, true, true]);
  assert.deepEqual(f.issue.assignees, []);
  assert.ok(f.issue.labels.some((l) => l.name === 'needs-human'));
  assert.equal(f.comments.length, 1);
});
test('多人参与时只将需要本人授权的阻塞交给该成员', async (t) => {
  const f = await fixture(t);
  f.issue.assignees = [{ login: 'lin' }, { login: 'zhou' }];
  f.agent.bounty = async () => ({
    summary: '仅林可授权分享原件。',
    resolved: false,
    next: 'personal',
    owners: ['lin'],
  });
  await processItem(slug, 'bounty', 6, f.opts);
  assert.deepEqual(f.issue.assignees, [{ login: 'lin' }]);
  assert.ok(f.issue.labels.some((l) => l.name === 'needs-human'));
});
test('要求修改后转作者助手，超时复查仍可等待，提交新稿后只交团队复审', async (t) => {
  const f = await fixture(t);
  const run = () => processItem(slug, 'submission', 5, f.opts);
  const head = (await f.host.pull()).head.sha;
  f.labels.push('needs-human');
  await run();
  f.host.pullReview = async () => ({
    reviewDecision: 'CHANGES_REQUESTED',
    reviews: [{ state: 'CHANGES_REQUESTED', submittedAt: '2026-01-01', commit: { oid: head } }],
  });
  await run();
  assert.deepEqual((await f.host.pull()).assignees, [{ login: 'demo' }]);
  assert.deepEqual(f.labels, []);
  const file = join(f.stateDir, slug, 'storefront', 'items', 'submission-5.json');
  const journal = JSON.parse(await readFile(file));
  journal.revision.at -= 86400001;
  await writeFile(file, JSON.stringify(journal));
  let calls = 0;
  f.agent.recheckPull = async () => {
    calls++;
    return { next: 'wait', reason: '已有在途补测。', owners: [] };
  };
  await run();
  await run();
  assert.equal(calls, 1);
  assert.deepEqual(f.labels, []);
  await writeFile(join(f.work, 'storefront/members/demo/abc.md'), '# 新稿\n实测结果。');
  g(f.work, ['commit', '-am', '修订']);
  g(f.work, ['push', 'origin', 'HEAD:' + f.branch]);
  await run();
  assert.deepEqual(f.labels, ['needs-human']);
  assert.deepEqual((await f.host.pull()).assignees, []);
  await f.host.handoff(await f.host.pull(), { human: true, owners: ['reader'] });
  await run();
  assert.deepEqual((await f.host.pull()).assignees, [{ login: 'reader' }]);
  assert.equal(f.state.merged, false);
});

test('交接后解释发送失败可补发，认领后不会重复打扰或改回原分派', async (t) => {
  const f = await fixture(t);
  f.agent.bounty = async () => ({
    resolved: false,
    next: 'team',
    owners: [],
    summary: '缺少可验证材料，需要团队确认。',
  });
  const check = () => processItem(slug, 'bounty', 6, f.opts);
  const deliver = f.host.comment;
  f.host.comment = async (...args) => {
    await deliver(...args);
    throw Error('network after delivery');
  };
  await assert.rejects(check(), /network/);
  f.host.comment = deliver;
  assert.ok(f.issue.labels.some((l) => l.name === 'needs-human'));
  await check();
  assert.match(f.comments[0].body, /缺少可验证材料/);
  f.issue.assignees = [{ login: 'lin' }];
  await check();
  assert.equal(f.comments.length, 1);
  assert.deepEqual(f.issue.assignees, [{ login: 'lin' }]);
});
test('自动复查期间他人已认领 PR，迟到的复查结果不能清空认领人', async (t) => {
  const f = await fixture(t);
  await f.host.handoff(await f.host.pull(), { human: false, owners: ['zhou'] });
  f.host.assignmentEvents = async () => [
    { action: 'assigned', login: 'zhou', at: new Date(Date.now() - 86400001).toISOString() },
  ];
  f.agent.recheckPull = async () => {
    await f.host.handoff(await f.host.pull(), { human: true, owners: ['lin'] });
    return { next: 'team', owners: [], reason: '需要团队核实。' };
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
  assert.deepEqual((await f.host.pull()).assignees, [{ login: 'lin' }]);
  assert.equal(f.comments.length, 0);
});
