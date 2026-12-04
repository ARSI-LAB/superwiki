import { installGh } from './fixtures/install-gh.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { processItem, signed } from '../../packages/curator/dist/index.js';

// This test process only pushes to temporary bare repositories, including through Curator.
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_ALLOW_PROTOCOL = 'file';

const slug = 'demo/knowledge';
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
async function fixture(t, seedWiki, submit, branch = 'submissions/demo/abc') {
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
  await mkdir(join(work, 'wiki', 'repos'), { recursive: true });
  await mkdir(join(work, 'wiki', 'project'));
  await mkdir(join(work, 'wiki', 'members'));
  await writeFile(
    join(work, 'wiki/project/format.md'),
    await readFile(new URL('../../assets/wiki-template/wiki/project/format.md', import.meta.url)),
  );
  await writeFile(
    join(work, 'wiki', 'members', 'index.md'),
    '# 成员目录\n\n@demo 负责实验日志和续跑问题。\n',
  );
  await writeFile(join(work, 'wiki', 'index.md'), '# Wiki\n\n- [领域](repos/index.md)\n');
  await writeFile(join(work, 'wiki', 'repos', 'index.md'), '# 领域经验\n');
  await writeFile(join(work, 'wiki', 'project', 'rules.md'), '# 既有规则\n');
  await mkdir(join(work, 'curator'));
  await writeFile(join(work, 'curator/memory.md'), handbook);
  if (seedWiki) await seedWiki(work);
  await writeFile(join(work, 'superwiki.json'), '{"formatVersion":1}\n');
  g(work, ['add', '.']);
  g(work, ['commit', '-m', '初始化']);
  g(work, ['push', 'origin', 'HEAD:main']);
  const url = 'https://github.com/' + slug + '/pull/5';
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
        path: 'wiki/repos/runner/sampling/experiments/resume-run.md',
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
  assert.equal(f.state.proposalCount, 0);
  assert.equal(f.comments.length, 1);
  assert.equal(r1.entryUrl, r2.entryUrl);
  assert.ok(r1.entryUrl.endsWith(f.state.mergeSha + '/wiki/members/demo/inbox/abc.md'));
  assert.equal(g(f.repo, ['rev-parse', head + '^{tree}']), g(f.repo, ['rev-parse', 'main^{tree}']));
  assert.equal((await f.host.pull()).head.sha, head);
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
test('回复进度保持可跟进，由提问者或维护者确认关闭', async (t) => {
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
});
test('Webhook 用原始 payload 做固定长度签名检查', () => {
  const body = Buffer.from('{"n":1}');
  const sig = 'sha256=' + createHmac('sha256', 'key').update(body).digest('hex');
  assert.equal(signed('key', body, sig), true);
  assert.equal(signed('key', Buffer.from('{}'), sig), false);
  assert.equal(signed('key', body, 'sha256='), false);
  assert.equal(signed('', body, sig), false);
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
test('团队查证与正式快照拒绝同一棵含保留路径的 Git 树', async (t) => {
  const f = await fixture(t);
  const { readWikiTree } = await import('../../packages/core/dist/index.js');
  const { wikiAt } = await import('../../packages/curator/dist/repository.js');
  const blob = g(f.repo, ['rev-parse', 'main:wiki/index.md']);
  const wiki = g(
    f.repo,
    ['mktree'],
    '100644 blob ' + blob + '\tindex.md\n100644 blob ' + blob + '\tCON.md\n',
  );
  const tree = g(f.repo, ['mktree'], '040000 tree ' + wiki + '\twiki\n');
  await assert.rejects(readWikiTree(f.repo, tree), /无效路径/);
  await assert.rejects(wikiAt(f.repo, tree), /无效路径/);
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
    'wiki/repos/runner/sampling/demo.md': '# 领域',
    'wiki/members/index.md': '@demo 负责实验。',
  };
  const prefix = 'https://github.com/demo/knowledge/blob/' + 'a'.repeat(40) + '/';
  const verify = (action, reply, assignee = '') =>
    checkBountyDecision({ action, reply, assignee }, ['demo', 'outside'], pages, prefix, [
      { number: 19, url: 'https://github.com/demo/knowledge/issues/19' },
    ]);
  assert.equal(verify('answered', '请参考 wiki/repos/runner/sampling/absent.md').action, 'unclaimed');
  assert.match(
    verify('answered', '请参考 wiki/repos/runner/sampling/demo.md').reply,
    /blob\/a{40}\/wiki\/repos\/runner\/sampling\/demo.md/,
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
  let reviewTriggers = 0;
  const codeRepo = { full_name: 'team/code', default_branch: 'main' };
  const server = webhook(slug, 'test-key', (kind, n) => events.push([kind, n]), undefined, {
    target: async () => codeRepo.full_name,
    trigger: () => reviewTriggers++,
  });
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
  const push = { repository: { ...repository, default_branch: 'main' }, ref: 'refs/heads/main' };
  const merged = { repository: codeRepo, action: 'closed', pull_request: { number: 8, merged: true } };
  assert.equal(await send('push', push), 202);
  assert.equal(await send('pull_request', merged), 202);
  assert.equal(await send('pull_request', merged, true), 401);
  await send('push', { ...push, ref: 'refs/heads/topic' });
  await send('push', { ...push, deleted: true });
  await send('pull_request', { ...merged, pull_request: { ...merged.pull_request, merged: false } });
  await send('pull_request', {
    ...merged,
    pull_request: { ...merged.pull_request, head: { repo: codeRepo, ref: 'arsi/update-pr-review-skill' } },
  });
  const forkPull = {
    ...merged.pull_request,
    head: { ref: 'arsi/update-pr-review-skill', repo: { full_name: 'member/renamed' } },
  };
  await send('pull_request', {
    ...merged,
    pull_request: { ...forkPull, body: '<!-- superwiki:review-skill -->' },
  });
  assert.equal(reviewTriggers, 2);
  await send('pull_request', { ...merged, pull_request: forkPull });
  assert.equal(reviewTriggers, 3);
  assert.deepEqual(events, [
    ['bounty', 6],
    ['submission', 5],
    ['submission', 5],
    ['submission', 5],
  ]);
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

test('修正后的最终材料可归档；最新 Wiki 的其他修改和完整 Skill 原样保留', async (t) => {
  const root = 'wiki/members/demo/inbox/abc';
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
  g(f.work, ['rm', 'wrong.txt']);
  await writeFile(join(f.work, root, 'SKILL.md'), '# 已补充');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '补充材料']);
  g(f.work, ['push', 'origin', 'HEAD:' + f.branch]);
  g(f.work, ['switch', 'main']);
  await writeFile(join(f.work, 'wiki/index.md'), '# 新首页');
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '更新首页']);
  g(f.work, ['push', 'origin', 'main']);
  const result = await processItem(slug, 'submission', 5, f.opts);
  assert.equal(result.status, 'merged');
  assert.equal(g(f.repo, ['rev-parse', 'main:' + root]), g(f.repo, ['rev-parse', f.branch + ':' + root]));
  assert.equal(g(f.repo, ['show', 'main:wiki/index.md']), '# 新首页');
});
test('Dreaming 独立更新正式页面，保留归档，并拒绝覆盖并发更新', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const f = await fixture(t);
  await processItem(slug, 'submission', 5, f.opts);
  const source = 'wiki/members/demo/inbox/abc.md',
    page = 'wiki/repos/runner/sampling/resume.md';
  const result = await dream(slug, f.stateDir, f.host, true, async (ctx) => {
    assert.match(ctx.pages[source], /原检查点/);
    assert.ok(ctx.files.includes(source));
    return {
      bundles: [],
      outcomes: [{ source, status: 'stored', pages: [page], reason: '收录' }],
      summary: '整理了恢复步骤',
      questions: [],
      edits: [{ path: page, body: '# 恢复\n[来源](' + ctx.sourceURL + source + '#L1-L2)' }],
    };
  });
  assert.equal(g(f.repo, ['rev-parse', 'main']), result.commit);
  assert.match(g(f.repo, ['show', 'main:' + page]), /inbox\/abc.md/);
  assert.equal(g(f.repo, ['rev-parse', 'main:' + source]), g(f.repo, ['rev-parse', f.branch + ':' + source]));
  assert.deepEqual(
    await dream(slug, f.stateDir, f.host, false, () => assert.fail('无变化的定时任务应跳过')),
    result,
  );
  await writeFile(join(f.stateDir, 'dreaming.json'), '{}');
  await assert.rejects(
    dream(slug, f.stateDir, f.host, true, async () => ({
      bundles: [],
      outcomes: [],
      summary: '',
      questions: [],
      edits: [{ path: source, body: '覆盖原材料' }],
    })),
    /可编辑/,
  );
  await writeFile(join(f.stateDir, 'dreaming.json'), JSON.stringify({ ...result, handoff: '旧版待办' }));
  await assert.rejects(
    dream(slug, f.stateDir, f.host, false, async (ctx) => {
      assert.ok(!('previousHandoff' in ctx));
      g(f.work, ['pull', '--ff-only', 'origin', 'main']);
      await writeFile(join(f.work, page), '# 人工版本');
      g(f.work, ['add', '.']);
      g(f.work, ['commit', '-m', '人工修订']);
      g(f.work, ['push', 'origin', 'main']);
      return {
        bundles: [],
        outcomes: [{ source, status: 'stored', pages: [page], reason: '更新' }],
        summary: '整理',
        questions: [],
        edits: [{ path: page, body: '# 过期版本\n[来源](' + ctx.sourceURL + source + '#L1)' }],
      };
    }),
    /git:/,
  );
  const retry = await dream(slug, f.stateDir, f.host, false, async (ctx) => {
    assert.equal(ctx.pages[page], '# 人工版本');
    return {
      bundles: [],
      outcomes: [{ source, status: 'covered', pages: [page], reason: '旧页已覆盖' }],
      summary: '本轮没有更新',
      questions: [],
      edits: [],
    };
  });
  assert.equal(retry.commit, g(f.repo, ['rev-parse', 'main']));
  assert.ok(!('handoff' in retry));
  assert.equal(g(f.repo, ['show', 'main:' + page]), '# 人工版本');
});

test('记忆批次允许更新本人摘要并新增多份材料，拒绝夹带其他成员路径', async (t) => {
  const folder = 'wiki/members/demo/inbox/memory';
  const seed = async (dir) => {
    await mkdir(join(dir, folder, 'rollout_summaries'), { recursive: true });
    await writeFile(join(dir, folder, 'memory_summary.md'), '第一版');
  };
  const submit = async (dir) => {
    await writeFile(join(dir, folder, 'memory_summary.md'), '更新的总览');
    await writeFile(join(dir, folder, 'rollout_summaries/session.md'), '项目经验');
  };
  const branch = 'submissions/demo/memory-abcdef012345-abcdef012345';
  const f = await fixture(t, seed, submit, branch);
  assert.equal((await processItem(slug, 'submission', 5, f.opts)).status, 'merged');
  assert.equal(g(f.repo, ['show', 'main:' + folder + '/memory_summary.md']), '更新的总览');
  const unsafe = await fixture(
    t,
    seed,
    async (dir) => {
      await submit(dir);
      await mkdir(join(dir, 'wiki/members/alice/inbox'), { recursive: true });
      await writeFile(join(dir, 'wiki/members/alice/inbox/extra.md'), '其他成员');
    },
    branch,
  );
  assert.equal((await processItem(slug, 'submission', 5, unsafe.opts)).status, 'review');
  assert.equal(unsafe.state.merged, false);
});

test('Dreaming 发起求证，远端已创建后重试不重复，Issue 回复可独立触发重新整理', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const f = await fixture(t);
  const issues = [];
  const host = {
    ...f.host,
    otherBounties: async () => issues,
    async createQuestion(title, body) {
      issues.push({ ...f.issue, title, body, comments: 0 });
      throw Error('Issue 已创建但响应中断');
    },
  };
  await processItem(slug, 'submission', 5, f.opts);
  const proposal = {
    bundles: [],
    outcomes: [
      { source: 'wiki/members/demo/inbox/abc.md', status: 'waiting', pages: [], reason: '缺少版本' },
    ],
    summary: '需要复核系统版本',
    edits: [],
    questions: [
      { title: '核实系统版本', body: '这次验证使用哪个版本？', sources: ['wiki/members/demo/inbox/abc.md'] },
    ],
  };
  await assert.rejects(
    dream(slug, f.stateDir, host, true, async () => proposal),
    /响应中断/,
  );
  await dream(slug, f.stateDir, host, false, async () => proposal);
  assert.equal(issues.length, 1);
  f.comments.push({ user: { login: 'mei' }, body: '版本为 3.1' });
  issues[0].comments = 1;
  await dream(slug, f.stateDir, host, false, async ({ discussions }) => {
    assert.equal(discussions[0].replies.at(-1).body, '版本为 3.1');
    return {
      bundles: [],
      outcomes: [
        {
          source: 'wiki/members/demo/inbox/abc.md',
          status: 'stored',
          reason: '收到确认',
          pages: ['wiki/repos/runner/sampling/version.md'],
        },
      ],
      summary: '补充已验证的版本',
      questions: [],
      edits: [
        {
          path: 'wiki/repos/runner/sampling/version.md',
          body: '验证版本 3.1\n[回复](' + discussions[0].url + ')',
        },
      ],
    };
  });
  assert.match(g(f.repo, ['show', 'main:wiki/repos/runner/sampling/version.md']), /验证版本 3.1/);
});

test(
  '真实 Codex + 本地 Git：首次建库、单会话补读、格式自定义、增量更正和空跑',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const { dream } = await import('../../packages/curator/dist/dreaming.js');
    const source = 'wiki/members/mei/inbox/retry.md',
      target = 'wiki/repos/payments/runbooks/retry.md';
    const f = await fixture(t, async (work) => {
      await mkdir(join(work, 'wiki/members/mei/inbox'), { recursive: true });
      await writeFile(
        join(work, source),
        '# 演练记录\n' +
          '原始采样计数日志。\n'.repeat(1600) +
          '\n经两次演练确认，payments v2 超时须使用 retry-once，重试一次后转人工。\n',
      );
      await writeFile(
        join(work, 'wiki/project/format.md'),
        '本库 payments 值班手册统一归 repos/payments/runbooks/。退款恢复操作使用 retry.md，注明适用版本、参数和固定版本来源。',
      );
    });
    const host = {
      ...f.host,
      otherBounties: async () => [],
      createQuestion: async () => assert.fail('已有充分证据'),
    };
    const { askDreaming } = await import('../../packages/curator/dist/dreaming.js');
    const invoke = () =>
      dream(slug, f.stateDir, host, false, async (ctx, tools) => {
        const decision = await askDreaming(ctx, tools);
        t.diagnostic(
          JSON.stringify({
            edits: decision.edits.map((e) => e.path),
            outcomes: decision.outcomes,
            reads: [...tools.reads.keys()],
          }),
        );
        return decision;
      });
    const first = await invoke();
    const page = g(f.repo, ['show', 'main:' + target]);
    assert.match(page, /retry-once/);
    assert.ok(page.includes(source));
    assert.deepEqual(await invoke(), first);
    g(f.work, ['switch', 'main']);
    g(f.work, ['pull', '--ff-only', 'origin', 'main']);
    const update = 'wiki/members/mei/inbox/retry-v3.md';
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

test('Dreaming 多批续跑、完整 Skill 附件、格式迁移以及防止损坏旧链接', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const inbox = 'wiki/members/lin/inbox',
    skillRoot = inbox + '/refund-check',
    dest = 'wiki/repos/api/skill/refund-check';
  const src = skillRoot + '/SKILL.md',
    script = skillRoot + '/scripts/check.sh',
    page = 'wiki/repos/api/workflow/recover.md',
    next = 'wiki/repos/api/runbooks/recover.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, skillRoot, 'scripts'), { recursive: true });
    await writeFile(join(work, src), '# 检查退款\n[脚本](scripts/check.sh)');
    await writeFile(join(work, script), 'echo ok\n', { mode: 0o755 });
    g(work, ['add', '--chmod=+x', '--', script]);
    await writeFile(join(work, skillRoot, 'sample.bin'), Buffer.from([0, 255, 9]));
    await mkdir(join(work, 'wiki/repos/api/workflow'), { recursive: true });
    await writeFile(join(work, page), '# 恢复退款');
    await writeFile(join(work, 'wiki/repos/index.md'), '[恢复](api/workflow/recover.md)');
    for (let i = 0; i < 26; i++)
      await writeFile(join(work, inbox, 'note-' + i + '.md'), '# 退款\n同一次演练。');
  });
  assert.match(g(f.repo, ['ls-tree', 'main', script]), /^100755/);
  const runs = [];
  let interrupt = true;
  const decide = async (ctx) => {
    runs.push(ctx.pending);
    if (runs.length === 2 && interrupt) throw Error('任务中断');
    return {
      summary: '处理本批',
      edits: [],
      questions: [],
      bundles: ctx.pending.includes(src) ? [{ source: src, target: dest }] : [],
      outcomes: ctx.pending.map((source) => ({
        source,
        status: source === src ? 'stored' : 'covered',
        pages: [source === src ? dest + '/SKILL.md' : page],
        reason: '已核实',
      })),
    };
  };
  await assert.rejects(dream(slug, f.stateDir, f.host, false, decide), /任务中断/);
  interrupt = false;
  await dream(slug, f.stateDir, f.host, false, decide);
  assert.equal(runs[0].length, 24);
  assert.deepEqual(runs[2], runs[1]);
  assert.equal(new Set([...runs[0], ...runs[2]]).size, 27);
  for (const name of ['SKILL.md', 'sample.bin', 'scripts/check.sh']) {
    assert.equal(
      g(f.repo, ['rev-parse', 'main:' + skillRoot + '/' + name]),
      g(f.repo, ['rev-parse', 'main:' + dest + '/' + name]),
    );
  }
  assert.match(g(f.repo, ['ls-tree', 'main', dest + '/scripts/check.sh']), /^100755/);
  g(f.work, ['switch', 'main']);
  g(f.work, ['pull', '--ff-only', 'origin', 'main']);
  await writeFile(
    join(f.work, 'wiki/project/format.md'),
    '将 workflow 中的正式页迁移到 runbooks，修复导航。',
  );
  g(f.work, ['add', '.']);
  g(f.work, ['commit', '-m', '调整格式']);
  g(f.work, ['push', 'origin', 'main']);
  const migrate = {
    summary: '迁移',
    outcomes: [],
    questions: [],
    bundles: [],
    moves: [{ from: page, to: next }],
    edits: [],
  };
  await assert.rejects(
    dream(slug, f.stateDir, f.host, false, async () => migrate),
    /遗漏/,
  );
  migrate.edits.push({ path: 'wiki/repos/index.md', body: '[恢复](api/runbooks/recover.md)' });
  await dream(slug, f.stateDir, f.host, false, async (ctx) => {
    assert.ok(ctx.formatChanged);
    assert.deepEqual(ctx.pending, []);
    return migrate;
  });
  assert.equal(g(f.repo, ['show', 'main:' + next]), '# 恢复退款');
  assert.equal(g(f.repo, ['ls-tree', 'main', page]), '');
});

test('Dreaming 缺失格式、遗漏来源、越界引用和坏链接均不推进进度', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const src = 'wiki/members/demo/inbox/note.md',
    page = 'wiki/project/note.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, 'wiki/members/demo/inbox'), { recursive: true });
    await writeFile(join(work, src), '# A\n实测');
  });
  const base = g(f.repo, ['rev-parse', 'main']);
  const out = { summary: '记录', bundles: [], questions: [], edits: [], outcomes: [] };
  await assert.rejects(
    dream(slug, f.stateDir, f.host, false, async () => out),
    /缺少处理结果/,
  );
  out.outcomes.push({ source: src, status: 'stored', reason: '实测', pages: [page] });
  for (const [body, err] of [
    ['[假来源](https://github.com/' + slug + '/blob/' + base + '/' + src + '#L99)', /越界/],
    ['[坏链接](missing.md)', /链接目标不存在/],
  ]) {
    await assert.rejects(
      dream(slug, f.stateDir, f.host, false, async () => ({ ...out, edits: [{ path: page, body }] })),
      err,
    );
  }
  for (const protectedPath of ['wiki/project/format.md', src]) {
    await assert.rejects(
      dream(slug, f.stateDir, f.host, false, async () => ({
        ...out,
        edits: [{ path: protectedPath, body: '覆盖' }],
      })),
      /可编辑/,
    );
  }
  assert.equal(g(f.repo, ['rev-parse', 'main']), base);
  g(f.work, ['switch', 'main']);
  g(f.work, ['rm', 'wiki/project/format.md']);
  g(f.work, ['commit', '-m', '缺少规范']);
  g(f.work, ['push', 'origin', 'main']);
  await assert.rejects(
    dream(slug, f.stateDir, f.host, false, () => assert.fail()),
    /缺少 wiki\/project\/format.md/,
  );
});

test(
  '真实 Codex + 本地 Git：冲突进入求证，个人经验独立收录，回复触发业务 Skill 更新',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const { dream } = await import('../../packages/curator/dist/dreaming.js');
    const a = 'wiki/members/mei/inbox/retry.md',
      b = 'wiki/members/lin/inbox/timeout.md',
      personal = 'wiki/members/lin/inbox/env.md';
    const entry = 'wiki/repos/payments/skill/check-refund/SKILL.md',
      ref = 'wiki/repos/payments/skill/check-refund/references/policy.md';
    const f = await fixture(t, async (work) => {
      for (const path of [a, b, entry, ref]) await mkdir(join(work, path, '..'), { recursive: true });
      await writeFile(join(work, a), '# 退款\n当前生产 payments v2，网关超时自动重试一次。生效条件未记录。');
      await writeFile(
        join(work, b),
        '# 退款\n当前生产 payments v2，同一网关超时自动重试三次。生效条件未记录。',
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
        join(work, 'wiki/project/format.md'),
        '个人环境归 wiki/members/<login>/environment.md。payments 退款策略在已有 check-refund Skill 的 references/policy.md 内维护；跨版本分别写明。来源以固定链接引用。',
      );
    });
    const issues = [],
      comments = [];
    const host = {
      ...f.host,
      otherBounties: async () => issues,
      comments: async () => comments,
      createQuestion: async (title, body) => {
        const issue = {
          ...f.issue,
          number: 61,
          html_url: 'https://github.com/' + slug + '/issues/61',
          title,
          body,
          comments: 0,
        };
        issues.push(issue);
        return issue;
      },
      comment: async (_id, body) => {
        comments.push({ user: { login: 'curator' }, body });
        issues[0].comments = comments.length;
        return comments.at(-1);
      },
    };
    const invoke = () => dream(slug, f.stateDir, host, false);
    await invoke();
    assert.equal(issues.length, 1);
    assert.match(g(f.repo, ['show', 'main:wiki/members/lin/environment.md']), /bookstore-dev/);
    comments.push({
      user: { login: 'lin' },
      body: '与网关维护者一起重放验证：生产 v2 重试一次；另一份记录版本标签错误，实为 v3，重试三次。两份记录都确认同一网关。',
    });
    issues[0].comments = 1;
    await invoke();
    const policy = g(f.repo, ['show', 'main:' + ref]);
    assert.match(policy, /v2/i);
    assert.match(policy, /v3/i);
    assert.ok(policy.includes('/issues/61'));
    assert.ok(comments.some((c) => c.body.includes('superwiki:dream-resolved')));
    assert.equal(issues.length, 1);
  },
);

test(
  '真实 Codex + 分发 CLI：curator dream 从工作器启动 Skill 并发布到隔离 Git 仓',
  { skip: !process.env.SUPERWIKI_TEST_REAL_DREAMING },
  async (t) => {
    const f = await fixture(t, async (work) => {
      await mkdir(join(work, 'wiki/members/lin/inbox'), { recursive: true });
      await writeFile(
        join(work, 'wiki/members/lin/inbox/environment.md'),
        '# Lin 的本机\n联调沙盒名为 teal-sandbox-711。仅适用于 Lin。',
      );
      await writeFile(
        join(work, 'wiki/project/format.md'),
        '个人联调环境写入 wiki/members/lin/environment.md，固定版本引用原件。',
      );
    });
    await mkdir(f.stateDir, { recursive: true });
    await installGh(
      f.stateDir,
      `const args=process.argv.slice(2);
    if(args.includes('user')) console.log('demo');
    else if(args.includes('repos/demo/knowledge'))console.log(JSON.stringify({default_branch:'main',clone_url:process.env.DREAM_TEST_REMOTE}));
    else if(args.some(a=>a.includes('/issues?')))console.log('[[]]');
    else {console.error('Unexpected fixture call',args);process.exitCode=1;}`,
    );
    const { fileURLToPath } = await import('node:url');
    const { delimiter } = await import('node:path');
    const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
    const result = JSON.parse(
      execFileSync(process.execPath, [cli, 'curator', 'dream', '--repo', slug, '--json'], {
        env: {
          ...process.env,
          PATH: f.stateDir + delimiter + process.env.PATH,
          SUPERWIKI_CURATOR_HOME: f.stateDir,
          DREAM_TEST_REMOTE: f.repo,
        },
        encoding: 'utf8',
        timeout: 300000,
      }),
    );
    assert.equal(result.dreaming.commit, g(f.repo, ['rev-parse', 'main']));
    assert.match(g(f.repo, ['show', 'main:wiki/members/lin/environment.md']), /teal-sandbox-711/);
  },
);

test('Dreaming 同时触发仅发布一次，已处理来源被更正或撤回时复核原页', async (t) => {
  const { dream } = await import('../../packages/curator/dist/dreaming.js');
  const source = 'wiki/members/demo/inbox/limit.md',
    page = 'wiki/repos/api/rule/limit.md';
  const f = await fixture(t, async (work) => {
    await mkdir(join(work, 'wiki/members/demo/inbox'), { recursive: true });
    await writeFile(join(work, source), '# 配额\n版本 A 配额为 7。');
  });
  let calls = 0;
  const edit = async (ctx) => {
    calls++;
    if (calls > 1) assert.deepEqual(ctx.affectedPages, [page]);
    const removed = ctx.removed.includes(source);
    return {
      summary: '复核配额',
      questions: [],
      bundles: [],
      edits: [
        {
          path: page,
          body: removed
            ? '原记录已撤回。'
            : ctx.pages[source] + '\n[出处](' + ctx.sourceURL + source + '#L2)',
        },
      ],
      outcomes: [
        {
          source,
          status: removed ? 'skipped' : 'stored',
          reason: removed ? '来源撤回' : '已验证',
          pages: [page],
        },
      ],
    };
  };
  const invoke = () => dream(slug, f.stateDir, f.host, false, edit);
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
  assert.equal(g(f.repo, ['show', 'main:' + page]), '原记录已撤回。');
});
