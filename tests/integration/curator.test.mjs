import { installGh } from './fixtures/install-gh.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { processItem, signed } from '../../packages/curator/dist/index.js';

const slug = 'demo/knowledge';
// This suite runs in its own test process. All remotes are temporary local repositories.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_ALLOW_PROTOCOL = 'file';
const handbook = await readFile(
  new URL('../../assets/wiki-template/curator/memory.md', import.meta.url),
  'utf8',
);
const g = (cwd, args, input) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
async function fixture(t, seedWiki, submit) {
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
  await mkdir(join(work, 'wiki', 'domains'), { recursive: true });
  await mkdir(join(work, 'wiki', 'project'));
  await mkdir(join(work, 'wiki', 'members'));
  await writeFile(
    join(work, 'wiki', 'members', 'index.md'),
    '# 成员目录\n\n@demo 负责实验日志和续跑问题。\n',
  );
  await writeFile(join(work, 'wiki', 'index.md'), '# Wiki\n\n- [领域](domains/index.md)\n');
  await writeFile(join(work, 'wiki', 'domains', 'index.md'), '# 领域经验\n');
  await writeFile(join(work, 'wiki', 'project', 'rules.md'), '# 既有规则\n');
  await mkdir(join(work, 'curator'));
  await writeFile(join(work, 'curator/memory.md'), handbook);
  if (seedWiki) await seedWiki(work);
  await writeFile(join(work, 'superwiki.json'), '{"formatVersion":1}\n');
  g(work, ['add', '.']);
  g(work, ['commit', '-m', '初始化']);
  g(work, ['push', 'origin', 'HEAD:main']);
  const url = 'https://github.com/' + slug + '/pull/5',
    branch = 'submissions/demo/abc';
  g(work, ['switch', '-c', branch]);
  if (submit) await submit(work);
  else {
    await mkdir(join(work, 'wiki/members/demo/inbox'), { recursive: true });
    await writeFile(join(work, 'wiki/members/demo/inbox/abc.md'), '# 恢复实验\n原检查点验证通过。');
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
    labels: [{ name: 'bounty' }],
    assignees: [],
  };
  const state = { merged: false, mergeSha: null, proposalCount: 0, bountyCount: 0, failReceipt: false };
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
        labels: ['superwiki-submission', ...labels].map((name) => ({ name })),
        assignees: [],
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
    async otherBounties() {
      return [issue];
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
    async label(_n, label) {
      if (!labels.includes(label)) labels.push(label);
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
        path: 'wiki/domains/experiments/resume-run.md',
        title: '从检查点恢复',
        body: '## 适用条件\n能核实原始检查点、工作目录和 ID。',
        reason: '已确认验证依据和适用条件。',
        review: false,
        verified: true,
        evidence: '原检查点验证通过。',
      };
    },
    async bounty(ctx) {
      state.bountyCount++;
      return ctx.comments.filter((c) => !c.curator).length
        ? { action: 'reviewed', reply: '回传日志证明了结果，请提问者复验。', assignee: '' }
        : { action: 'assigned', reply: '请核对日志并回传。', assignee: 'demo' };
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
    opts: { agent, host, stateDir },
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
  assert.equal(f.state.proposalCount, 1);
  assert.equal(f.comments.length, 1);
  assert.equal(r1.entryUrl, r2.entryUrl);
  assert.ok(r1.entryUrl.includes(f.state.mergeSha));
  assert.match(g(f.repo, ['show', head + ':wiki/members/demo/inbox/abc.md']), /原检查点/);
  assert.equal(g(f.repo, ['ls-tree', 'main', '--', 'wiki/members/demo/inbox/abc.md']), '');
  assert.match(g(f.repo, ['show', 'main:wiki/domains/experiments/resume-run.md']), /\/pull\/5/);
  assert.match(g(f.repo, ['show', 'main:wiki/domains/index.md']), /\(experiments\/index.md\)/);
  assert.match(g(f.repo, ['show', 'main:wiki/domains/experiments/index.md']), /\(resume-run.md\)/);
});
test('项目规则必须留在原 PR 等待维护者；重复投递不重复写评论', async (t) => {
  const f = await fixture(t);
  const old = f.agent.submission;
  f.agent.submission = async () => ({ ...(await old()), path: 'wiki/project/rules.md' });
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.equal(f.state.merged, false);
  assert.deepEqual(f.labels, ['superwiki-review']);
  assert.equal(g(f.repo, ['show', 'main:wiki/project/rules.md']), '# 既有规则');
  assert.match(g(f.repo, ['show', f.branch + ':wiki/project/rules.md']), /\/pull\/5/);
  await processItem(slug, 'submission', 5, f.opts);
  assert.equal(f.comments.length, 1);
});
test('额外代码变更、分支路径或分享文件类型会进入人工审阅，不触发 Agent 和合并', async (t) => {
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
test('没有匹配负责人时显示未分派，已有负责人时保留人工分派', async (t) => {
  const f = await fixture(t);
  f.agent.bounty = async () => ({ action: 'assigned', assignee: 'unknown', reply: '请验证日志。' });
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
test('每位当前负责人在最近一次分派后回复才关闭，同账号助手回执不算回复', async (t) => {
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
  const closed = await processItem(slug, 'bounty', 6, f.opts);
  assert.equal(closed.status, 'closed');
  assert.equal(f.issue.state, 'closed');
  assert.deepEqual(await processItem(slug, 'bounty', 6, f.opts), closed);
});
test('关闭前新增负责人会阻止关闭；移除该负责人后只核对剩余成员', async (t) => {
  const f = await fixture(t);
  await f.host.assign(6, 'demo');
  await f.host.comment(6, '收到');
  const timeline = f.host.timeline;
  let reads = 0;
  f.host.timeline = async () => {
    const events = await timeline();
    if (++reads === 2) await f.host.assign(6, 'new-owner');
    return events;
  };
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'changed');
  assert.equal(f.issue.state, 'open');
  f.issue.assignees = [{ login: 'demo' }];
  assert.equal((await processItem(slug, 'bounty', 6, f.opts)).status, 'closed');
});
test('Webhook 用原始 payload 做固定长度签名检查', () => {
  const body = Buffer.from('{"n":1}');
  const sig = 'sha256=' + createHmac('sha256', 'key').update(body).digest('hex');
  assert.equal(signed('key', body, sig), true);
  assert.equal(signed('key', Buffer.from('{}'), sig), false);
  assert.equal(signed('key', body, 'sha256='), false);
  assert.equal(signed('', body, sig), false);
});
test('Agent 审阅期间发生正式知识变更，保留原 PR 并阻止自动合并', async (t) => {
  const f = await fixture(t);
  const old = f.agent.submission;
  f.agent.submission = async () => {
    g(f.work, ['switch', 'main']);
    await writeFile(join(f.work, 'wiki', 'project', 'rules.md'), '# 人工添加的新规则\n');
    g(f.work, ['add', '.']);
    g(f.work, ['commit', '-m', '更新规则']);
    g(f.work, ['push', 'origin', 'main']);
    return old();
  };
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.equal(f.state.merged, false);
  assert.deepEqual(f.labels, ['superwiki-review']);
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
    if ((await curatorStatus(slug, { stateDir })).running) {
      await controlCurator(slug, 'stop', { stateDir });
      for (let i = 0; i < 100 && (await curatorStatus(slug, { stateDir })).running; i++)
        await new Promise((r) => setTimeout(r, 50));
    }
    await rm(temp, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  });
  const moduleURL = new URL('../../packages/curator/dist/index.js', import.meta.url).href;
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const script =
    'const {startCurator}=await import(process.argv[1]); const launch=()=>startCurator(process.argv[2],{stateDir:process.argv[3],pollIntervalMs:200}); const statuses=await Promise.all([launch(),launch()]);console.log(JSON.stringify(statuses));';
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
        SUPERWIKI_CURATOR_INTERVAL_MS: '1000',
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
    current = await curatorStatus(slug, { stateDir });
    if (current.lastPollAt) break;
    await new Promise((r) => setTimeout(r, 80));
  }
  assert.ok(current.lastPollAt);
  assert.equal(current.running, true);
  assert.equal(current.pollIntervalMs, 200);
  assert.equal(current.lastError, undefined);
  assert.match(await readFile(join(stateDir, slug, 'process.lock'), 'utf8'), new RegExp('"pid":' + pid));
});
test('Wiki 内有二进制附件时只检索 Markdown 并保留附件', async (t) => {
  const f = await fixture(t, (work) => writeFile(join(work, 'wiki', 'chart.png'), Buffer.from([0, 1, 255])));
  const before = g(f.repo, ['rev-parse', 'main:wiki/chart.png']);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.equal(g(f.repo, ['rev-parse', 'main:wiki/chart.png']), before);
});
test('大条目未能纳入模型上下文时防止自动合并、持久记录人工下一步', async (t) => {
  const f = await fixture(t, (work) =>
    writeFile(join(work, 'wiki', 'domains', 'archive.md'), '资料。'.repeat(20000)),
  );
  const before = g(f.repo, ['rev-parse', 'main:wiki/domains/archive.md']);
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.match(r.summary, /未纳入/);
  assert.equal(g(f.repo, ['rev-parse', f.branch + ':wiki/domains/archive.md']), before);
  await processItem(slug, 'submission', 5, f.opts);
  assert.equal(f.state.proposalCount, 1);
});
test('自动整理未看到目标旧正文时不覆盖它，保留作者首个提交', async (t) => {
  const f = await fixture(t, (work) =>
    writeFile(join(work, 'wiki', 'domains', 'archive.md'), '旧结论。'.repeat(20000)),
  );
  const before = (await f.host.pull()).head.sha;
  const old = f.agent.submission;
  f.agent.submission = async () => ({ ...(await old()), path: 'wiki/domains/archive.md' });
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.equal((await f.host.pull()).head.sha, before);
  assert.match(r.summary, /无法完整读取/);
});
test('模型声称已经验证但未能引用原稿中的依据，交由维护者确认', async (t) => {
  const f = await fixture(t);
  const old = f.agent.submission;
  f.agent.submission = async () => ({ ...(await old()), evidence: '原稿没有提到的论证' });
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.match(r.summary, /验证观察未能在原稿中核实/);
  assert.equal(f.state.merged, false);
});
test('提交来自另一仓库时跳过；GitHub 标记 blocked 的同仓提交也不自动合并', async (t) => {
  const f = await fixture(t);
  const pull = f.host.pull;
  f.host.pull = async () => {
    const data = await pull();
    data.head.repo.full_name = 'second/knowledge';
    return data;
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'skipped');
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.comments.length, 0);
  f.host.pull = async () => ({ ...(await pull()), mergeable_state: 'blocked' });
  const manual = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(manual.status, 'review');
  assert.match(manual.summary, /blocked/);
  assert.equal(f.state.merged, false);
});
test('同仓分支的分享者身份与分支命名不匹配时，须维护者核实来源', async (t) => {
  const f = await fixture(t);
  const original = f.host.pull;
  f.host.pull = async () => ({ ...(await original()), user: { login: 'colleague' } });
  const r = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(r.status, 'review');
  assert.match(r.summary, /作者身份/);
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.state.merged, false);
});
test('团队提问已回答或已关联时核对 Wiki 条目、Issue 号及目录中的负责人', async () => {
  const { checkBountyDecision, discussion } = await import('../../packages/curator/dist/bounty.js');
  const pages = {
    'wiki/index.md': '# Wiki',
    'wiki/domains/demo.md': '# 领域',
    'wiki/members/index.md': '@demo 负责实验。',
  };
  const prefix = 'https://github.com/demo/knowledge/blob/' + 'a'.repeat(40) + '/';
  const verify = (action, reply, assignee = '') =>
    checkBountyDecision({ action, reply, assignee }, ['demo', 'outside'], pages, prefix, [
      { number: 19, url: 'https://github.com/demo/knowledge/issues/19' },
    ]);
  assert.equal(verify('answered', '请参考 wiki/domains/absent.md').action, 'unclaimed');
  assert.match(
    verify('answered', '请参考 wiki/domains/demo.md').reply,
    /blob\/a{40}\/wiki\/domains\/demo.md/,
  );
  assert.equal(verify('related', '参考 #192').action, 'unclaimed');
  assert.equal(verify('related', '参考 #19').action, 'related');
  assert.equal(verify('assigned', '请复核', 'outside').action, 'unclaimed');
  assert.equal(verify('assigned', '请复核', 'demo').action, 'assigned');
  const rows = Array.from({ length: 30 }, (_, i) => ({
    body: '开始'.repeat(10000) + '最新证据' + i,
    user: { login: 'demo' },
  }));
  const excerpt = discussion(rows, () => false);
  assert.ok(excerpt.omittedComments > 0);
  assert.match(excerpt.comments.at(-1).body, /最新证据29$/);
  assert.ok(excerpt.comments.reduce((sum, c) => sum + c.body.length, 0) <= 72_000);
});
test('讨论中引用回执格式时保留后续证据，实际回执只显示正文', async () => {
  const { discussion } = await import('../../packages/curator/dist/bounty.js');
  const { parseCuratorReceipt, withCuratorReceipt } = await import('../../packages/core/dist/index.js');
  const receipt = { v: 1, kind: 'bounty', status: 'answered', input: 'a'.repeat(64) };
  const quoted = withCuratorReceipt('这是之前的评论', receipt) + '\n这里是新的验证结果。';
  const actual = withCuratorReceipt(quoted, receipt);
  assert.equal(parseCuratorReceipt(quoted), undefined);
  assert.deepEqual(parseCuratorReceipt(actual), { receipt, summary: quoted });
  assert.equal(parseCuratorReceipt(withCuratorReceipt('回复', { ...receipt, status: 'unknown' })), undefined);
  const { comments } = discussion(
    [quoted, actual].map((body) => ({ body, user: { login: 'demo' } })),
    (comment) => Boolean(parseCuratorReceipt(comment.body)),
  );
  assert.deepEqual(
    comments.map((comment) => [comment.body, comment.curator]),
    [
      [quoted, false],
      [quoted, true],
    ],
  );
});
test('签名 Webhook 把同仓 Issue 和 PR 交给公共处理入口', async () => {
  const { Readable } = await import('node:stream');
  const { webhook } = await import('../../packages/curator/dist/index.js');
  const events = [];
  const server = webhook(slug, 'test-key', (kind, n) => events.push([kind, n]));
  const send = async (event, payload, badSignature = false) => {
    const body = Buffer.from(JSON.stringify(payload));
    const req = Readable.from([body]);
    req.method = 'POST';
    req.url = '/github';
    req.headers = {
      'x-github-event': event,
      'x-hub-signature-256':
        'sha256=' +
        createHmac('sha256', badSignature ? 'other' : 'test-key')
          .update(body)
          .digest('hex'),
    };
    return await new Promise((resolve) => {
      let code;
      server.emit('request', req, {
        writeHead(n) {
          code = n;
          return this;
        },
        end() {
          resolve(code);
        },
      });
    });
  };
  const repository = { full_name: slug };
  assert.equal(await send('issue_comment', { repository, issue: { number: 6 } }), 202);
  for (const event of ['pull_request', 'pull_request_review', 'pull_request_review_comment'])
    assert.equal(await send(event, { repository, pull_request: { number: 5 } }), 202);
  assert.equal(
    await send('issues', { repository: { full_name: 'elsewhere/other' }, issue: { number: 6 } }),
    404,
  );
  assert.equal(await send('issues', { repository, issue: { number: 6 } }, true), 401);
  assert.deepEqual(events, [
    ['bounty', 6],
    ['submission', 5],
    ['submission', 5],
    ['submission', 5],
  ]);
});

test('成员 inbox 的经验收录至个人目录，同时保留其他待整理分享且不索引', async (t) => {
  const inbox = 'wiki/members/demo/inbox';
  const f = await fixture(
    t,
    async (work) => {
      await mkdir(join(work, inbox), { recursive: true });
      await writeFile(join(work, inbox, 'other.md'), '# Pending personal observation');
    },
    (work) => writeFile(join(work, inbox, 'abc.md'), '# 恢复实验\n原检查点验证通过。'),
  );
  const decide = f.agent.submission;
  f.agent.submission = async (context) => {
    assert.equal(context.wiki[inbox + '/other.md'], undefined);
    assert.equal(context.submittedPath, inbox + '/abc.md');
    return { ...(await decide()), path: 'wiki/members/demo/environment.md' };
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'review');
  const show = (file) => g(f.repo, ['show', f.branch + ':' + file]);
  assert.match(show('wiki/members/index.md'), /demo\/index.md/);
  assert.match(show('wiki/members/demo/index.md'), /environment.md/);
  assert.doesNotMatch(show('wiki/members/demo/index.md'), /inbox/);
  assert.equal(show(inbox + '/other.md'), '# Pending personal observation');
  assert.equal(g(f.repo, ['ls-tree', f.branch, '--', inbox + '/abc.md']), '');
});

test('完整 Skill 保存 frontmatter、二进制附件、脚本模式并链接领域入口', async (t) => {
  const inbox = 'wiki/members/demo/inbox/abc';
  const skill = 'wiki/domains/experiments/resume-run';
  const body = '---\nname: resume-run\ndescription: Resume an interrupted run.\n---\n# Resume\n';
  const f = await fixture(t, undefined, async (work) => {
    await mkdir(join(work, inbox, 'assets'), { recursive: true });
    await writeFile(join(work, inbox, 'SKILL.md'), body);
    await writeFile(join(work, inbox, 'assets/data.bin'), Buffer.from([0, 1, 255]));
    await writeFile(join(work, inbox, 'check.sh'), 'exit 0\n', { mode: 0o755 });
  });
  const original = (await f.host.pull()).head.sha;
  const decide = f.agent.submission;
  f.agent.submission = async (ctx) => {
    assert.equal(ctx.skillFiles.length, 3);
    return { ...(await decide()), path: skill + '/SKILL.md' };
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'review');
  assert.ok(g(f.repo, ['show', f.branch + ':' + skill + '/SKILL.md']).startsWith(body));
  for (const file of ['check.sh', 'assets/data.bin']) {
    assert.equal(
      g(f.repo, ['ls-tree', original, '--', inbox + '/' + file]).split('\t')[0],
      g(f.repo, ['ls-tree', f.branch, '--', skill + '/' + file]).split('\t')[0],
    );
  }
  assert.match(g(f.repo, ['show', f.branch + ':wiki/domains/experiments/index.md']), /resume-run\/SKILL.md/);
  assert.equal(g(f.repo, ['ls-tree', f.branch, '--', inbox]), '');
});

test('经验可以整理成可从领域索引发现的 Skill', async (t) => {
  const f = await fixture(t);
  const decide = f.agent.submission;
  const skill = 'wiki/domains/experiments/resume-run/SKILL.md';
  f.agent.submission = async () => ({
    ...(await decide()),
    path: skill,
    body: '---\nname: resume-run\ndescription: Resume an interrupted run.\n---\n\n# Resume\n\nVerify the checkpoint.',
  });
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.match(g(f.repo, ['show', 'main:' + skill]), /^---\nname: resume-run/);
  assert.match(g(f.repo, ['show', 'main:wiki/domains/experiments/index.md']), /resume-run\/SKILL.md/);
});

test('Curator 将成员无法同步的正式路径留给维护者，保留分享的原文', async (t) => {
  for (const path of ['wiki/domains/CON/note.md', 'wiki/domains/Storage/note.md']) {
    await t.test(path, async (t) => {
      const f = await fixture(t, async (work) => {
        await mkdir(join(work, 'wiki/domains/storage'));
        await writeFile(join(work, 'wiki/domains/storage/other.md'), '# Existing entry');
      });
      const original = (await f.host.pull()).head.sha;
      const decide = f.agent.submission;
      f.agent.submission = async () => ({ ...(await decide()), path });
      assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'review');
      assert.equal(f.state.merged, false);
      assert.equal((await f.host.pull()).head.sha, original);
    });
  }
});

test('普通 PR 即使采用分享分支名，也须有分享标签才进入 Curator', async (t) => {
  const f = await fixture(t);
  const pull = await f.opts.host.pull(5);
  f.opts.host.pull = async () => ({ ...pull, labels: [] });
  const result = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(result.status, 'skipped');
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.comments.length, 0);
  assert.equal(f.state.merged, false);
});

test('只读协作者纠正分类后在原 PR 提议记忆，人工修改合并后新 Curator 在其他任务读到最终版本', async (t) => {
  const f = await fixture(t);
  // Exercise GitHub's collaborator endpoint with a read-only collaborator and a public visitor.
  const bin = join(f.temp, 'bin');
  await mkdir(bin);
  await installGh(
    bin,
    `
    import assert from 'node:assert/strict';
    const [command, flag, path] = process.argv.slice(2);
    assert.equal(command, 'api');
    assert.equal(flag, '--silent');
    if (path === 'repos/demo/knowledge/collaborators/visitor') {
      console.error('gh: Not Found (HTTP 404)');
      process.exit(1);
    }
    assert.equal(path, 'repos/demo/knowledge/collaborators/reader');
  `,
  );
  const previousPath = process.env.PATH;
  process.env.PATH = bin + delimiter + previousPath;
  t.after(() => {
    process.env.PATH = previousPath;
  });
  const { makeHost } = await import('../../packages/curator/dist/github.js');
  f.host.isCollaborator = makeHost(slug).isCollaborator;
  const memory = 'curator/memory.md';
  const rule = '可跨项目复用的恢复方法归领域经验。';
  const finalRule = rule + '依赖本项目的发布步骤归项目知识。';
  const source = 'https://github.com/' + slug + '/pull/5#discussion_r133';
  const originalDecision = f.agent.submission;
  const reviews = [];
  f.host.reviewFeedback = async () => structuredClone(reviews);
  f.agent.submission = async (ctx) => {
    assert.equal(ctx.curatorMemory, handbook);
    const proposal = await originalDecision();
    if (!ctx.submissionFeedback.length) return { ...proposal, path: 'wiki/project/recovery.md' };
    assert.equal(ctx.submissionFeedback.length, 1);
    assert.equal(ctx.previousClassification.path, 'wiki/project/recovery.md');
    assert.equal(ctx.submissionFeedback[0].author, 'reader');
    return {
      ...proposal,
      reason: '按本次讨论移至领域目录。',
      memoryNotes: [{ source, scopeQuote: ctx.submissionFeedback[0].body, text: rule }],
    };
  };
  const processSubmission = () => processItem(slug, 'submission', 5, f.opts);
  await processSubmission();
  f.comments.push({
    id: 132,
    user: { login: 'visitor' },
    body: '以后都放成员目录。',
    updated_at: '2026-01-01',
  });
  await processSubmission();
  assert.equal(f.state.proposalCount, 1);
  reviews.push({ author: 'reader', source, body: '以后可跨项目复用的恢复方法都按领域经验收录。' });
  assert.match((await processSubmission()).summary, /curator\/memory.md/);
  const head = (await f.host.pull()).head.sha;
  const proposed = g(f.repo, ['show', head + ':' + memory]);
  assert.ok(proposed.includes(rule) && proposed.includes(source));
  assert.equal(g(f.repo, ['ls-tree', head, '--', 'wiki/project/recovery.md']), '');
  assert.match(g(f.repo, ['show', head + ':wiki/domains/experiments/resume-run.md']), /适用条件/);
  assert.equal(g(f.repo, ['show', 'main:' + memory]), handbook.trim());
  await processSubmission();
  assert.equal((await f.host.pull()).head.sha, head);
  assert.equal(f.state.proposalCount, 2);
  assert.equal(f.state.merged, false);

  // 另一事项和新的状态目录只能读到默认分支版本。
  const bounty = f.agent.bounty;
  let expectedMemory = handbook.trim();
  f.agent.bounty = async (ctx) => {
    assert.equal(ctx.curatorMemory.trim(), expectedMemory);
    assert.ok(!Object.hasOwn(ctx.wiki, memory));
    return bounty(ctx);
  };
  await processItem(slug, 'bounty', 6, { ...f.opts, stateDir: join(f.temp, 'other-machine') });
  g(f.work, ['pull', '--ff-only', 'origin', f.branch]);
  await writeFile(join(f.work, memory), proposed.replace(rule, finalRule) + '\n');
  g(f.work, ['commit', '-am', '维护者补充适用边界']);
  g(f.work, ['push', 'origin', f.branch]);
  const edited = (await f.host.pull()).head.sha;
  await processSubmission();
  assert.equal((await f.host.pull()).head.sha, edited);
  assert.equal(f.state.proposalCount, 2);
  await f.host.merge(5, edited);
  expectedMemory = g(f.repo, ['show', 'main:' + memory]);
  assert.ok(expectedMemory.includes(finalRule));

  f.comments.length = 0;
  await processItem(slug, 'bounty', 7, { ...f.opts, stateDir: join(f.temp, 'fresh') });
  for (const [n, title, path] of [
    [8, '跨项目复用的日志检查', 'wiki/domains/experiments/log-check.md'],
    [9, '本项目的发布步骤', 'wiki/project/release.md'],
  ]) {
    const branch = 'submissions/demo/next-' + n;
    g(f.work, ['switch', '-c', branch, 'main']);
    await mkdir(join(f.work, 'wiki/members/demo/inbox'), { recursive: true });
    await writeFile(
      join(f.work, 'wiki/members/demo/inbox/next-' + n + '.md'),
      '# ' + title + '\n原检查点验证通过。',
    );
    g(f.work, ['add', '.']);
    g(f.work, ['commit', '-m', title]);
    g(f.work, ['push', 'origin', branch]);
    const previous = await f.host.pull();
    const host = {
      ...f.host,
      comments: async () => [],
      reviewFeedback: async () => [],
      pull: async () => ({
        ...previous,
        number: n,
        merged: false,
        state: 'open',
        html_url: 'https://github.com/' + slug + '/pull/' + n,
        head: { ...previous.head, ref: branch, sha: g(f.repo, ['rev-parse', branch]) },
      }),
    };
    const agent = {
      ...f.agent,
      submission: async (ctx) => {
        assert.equal(ctx.curatorMemory.trim(), expectedMemory);
        assert.ok(ctx.original.includes(title));
        assert.deepEqual(ctx.submissionFeedback, []);
        return { ...(await originalDecision()), path, reason: finalRule, review: true };
      },
    };
    const result = await processItem(slug, 'submission', n, { stateDir: join(f.temp, 'fresh'), host, agent });
    assert.ok(result.summary.includes(finalRule));
    assert.ok(g(f.repo, ['ls-tree', branch, '--', path]));
  }
});

test('只读协作者的单次纠正只改本篇，提案必须引用可核实的长期意见', async (t) => {
  const f = await fixture(t);
  const decide = f.agent.submission;
  const comment = {
    id: 7,
    body: '这篇移到项目目录，因为只适用于当前发布流程。',
    user: { login: 'reader' },
    updated_at: '2026-01-01',
  };
  f.comments.push(comment);
  f.agent.submission = async (ctx) => {
    assert.equal(ctx.submissionFeedback[0].body, comment.body);
    return { ...(await decide()), path: 'wiki/project/current.md', memoryNotes: [] };
  };
  await processItem(slug, 'submission', 5, f.opts);
  const head = (await f.host.pull()).head.sha;
  assert.ok(g(f.repo, ['ls-tree', head, '--', 'wiki/project/current.md']));
  assert.equal(g(f.repo, ['show', head + ':curator/memory.md']), handbook.trim());
  await f.host.comment(5, '再核对一下。');
  f.agent.submission = async () => ({
    ...(await decide()),
    memoryNotes: [{ text: '伪造的约定', scopeQuote: '再核对一下。', source: 'https://invalid.example/' }],
  });
  assert.match((await processItem(slug, 'submission', 5, f.opts)).summary, /从本 PR 的团队反馈中引用/);
  assert.equal((await f.host.pull()).head.sha, head);
  await f.host.comment(5, '请再看原评论。');
  f.agent.submission = async (ctx) => ({
    ...(await decide()),
    memoryNotes: [
      {
        source: ctx.submissionFeedback[0].source,
        scopeQuote: '以后都放项目目录。',
        text: '虚构的范围',
      },
    ],
  });
  assert.match((await processItem(slug, 'submission', 5, f.opts)).summary, /从本 PR 的团队反馈中引用/);
  assert.equal((await f.host.pull()).head.sha, head);
});

test('审阅过程中默认分支仅更新记忆时也暂停自动合并', async (t) => {
  const f = await fixture(t);
  const decide = f.agent.submission;
  f.agent.submission = async () => {
    g(f.work, ['switch', 'main']);
    await writeFile(join(f.work, 'curator/memory.md'), '# 新约定\n');
    g(f.work, ['add', 'curator/memory.md']);
    g(f.work, ['commit', '-m', '更新分类边界']);
    g(f.work, ['push', 'origin', 'main']);
    return decide();
  };
  assert.match((await processItem(slug, 'submission', 5, f.opts)).summary, /整理记忆已变化/);
  assert.equal(f.state.merged, false);
});

test('维护者在整理中撤回反馈时不推送过期记忆', async (t) => {
  const f = await fixture(t);
  const head = (await f.host.pull()).head.sha;
  const comment = await f.host.comment(5, '以后同类方法都放领域目录。');
  const decide = f.agent.submission;
  f.agent.submission = async (ctx) => {
    const proposal = await decide();
    if (ctx.submissionFeedback.length) {
      f.comments.splice(
        f.comments.findIndex((c) => c.id === comment.id),
        1,
      );
      return {
        ...proposal,
        memoryNotes: [
          {
            source: ctx.submissionFeedback[0].source,
            scopeQuote: comment.body,
            text: '同类方法归领域经验。',
          },
        ],
      };
    }
    return proposal;
  };
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'changed');
  assert.equal((await f.host.pull()).head.sha, head);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.equal(g(f.repo, ['show', 'main:curator/memory.md']), handbook.trim());
});
