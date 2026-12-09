import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, conflictIssueTitle, shareConflictIssue } from '../../packages/core/dist/index.js';
import { dream } from '../../packages/curator/dist/dreaming.js';
import { reconcileConflicts } from '../../packages/curator/dist/experience-conflicts.js';
import { installGh } from './fixtures/install-gh.mjs';

test('争议标题沿用具体问句，缺少问题的栏目名不能投稿', () => {
  const question = '报告中应该如何展示受控样本？';
  assert.equal(conflictIssueTitle(question), question);
  assert.equal(conflictIssueTitle('待决问题', question + '\n\n另一段说明。'), question);
  assert.throws(() => conflictIssueTitle('待决问题', '两个方案的结果见下文。'), /具体问题/);
  assert.throws(() => conflictIssueTitle('争议'), /具体问题/);
});

for (const team of [false, true]) {
  test((team ? '团队' : '成员') + '争议在 Issue 决定，审核 PR 只改正文，合并后关闭 Issue', async (t) => {
    const repo = 'example/wiki',
      project = 'storefront';
    const root = await mkdtemp(path.join(tmpdir(), 'wiki-decision-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const dir = path.join(root, 'wiki'),
      bin = path.join(root, 'bin'),
      bare = path.join(root, 'remote.git'),
      store = path.join(root, 'host.json');
    await Promise.all([mkdir(dir), mkdir(bin)]);
    await installGh(bin, new URL('./fixtures/conflicts-gh.mjs', import.meta.url));
    const env = { PATH: process.env.PATH, GH_STATE: process.env.GH_STATE, GH_BARE: process.env.GH_BARE };
    t.after(() => {
      for (const [name, value] of Object.entries(env))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
    process.env.PATH = bin + path.delimiter + process.env.PATH;
    process.env.GH_STATE = store;
    process.env.GH_BARE = bare;
    const author = team ? 'curator-test' : 'anna',
      target = project + (team ? '/memory/identifier.md' : '/members/anna/identifier.md');
    const save = (data) => writeFile(store, JSON.stringify(data)),
      state = async () => JSON.parse(await readFile(store, 'utf8'));
    await save({ author, comments: [] });
    await git(dir, ['init', '-q', '-b', 'main']);
    await git(dir, ['init', '--bare', '-q', '-b', 'main', bare]);
    for (const [file, body] of [
      ['format.md', '# 格式'],
      [project + '/PROJECT.md', '# 项目'],
      [target, '# 标识符\n'],
    ]) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), body);
    }
    await git(dir, ['add', '.']);
    await git(dir, [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'seed',
    ]);
    await git(dir, ['push', bare, 'main']);
    const base = await git(dir, ['rev-parse', 'HEAD']);
    const d = {
      id: (team ? 'tc-' : 'pc-') + 'b'.repeat(24),
      login: team ? 'team' : author,
      scope: team ? 'team' : 'personal',
      question: '应保留前导零吗？',
      observations: ['007', '7'],
      sources: ['源 A', '源 B'],
      options: ['文本比较', '数值比较'],
      targets: [target],
    };
    let issue;
    if (team) {
      const host = {
        meta: async () => ({ default_branch: 'main', clone_url: bare }),
        login: async () => author,
        teamIssues: async () => {
          const i = (await state()).issue;
          return i ? [i] : [];
        },
        comments: async () => (await state()).comments,
      };
      const prefix = 'https://github.com/' + repo + '/blob/' + base + '/';
      const body = [
        '# ' + d.question,
        '## 双方观察',
        '- 007',
        '- 7',
        '## 来源',
        '- [A](' + prefix + target + '#L1)',
        '- [B](' + prefix + 'format.md#L1)',
        '## 选项',
        '- 文本',
        '- 数值',
        '## 受影响页面',
        '- ' + target,
      ].join('\n');
      const rootState = path.join(root, 'dream-state');
      const report = await dream(repo, project, rootState, host, true, async (work) => {
        await mkdir(path.join(work, 'conflicts'), { recursive: true });
        await writeFile(path.join(work, 'conflicts', 'identifiers.md'), body);
        return '待授权决定';
      });
      issue = (await state()).issue;
      assert.deepEqual(report.conflicts, [issue.html_url]);
      assert.equal(report.commit, base);
      const pending = await dream(repo, project, rootState, host, true, async (work) => {
        await writeFile(path.join(work, target), '# 提前覆盖');
        return '检查待裁决页面';
      });
      assert.equal(pending.commit, base);
    } else {
      issue = await shareConflictIssue(repo, project, d, author, root);
      await save({ ...(await state()), listLag: true });
      assert.equal((await shareConflictIssue(repo, project, d, author, root)).number, issue.number);
      await save({ ...(await state()), listLag: false });
    }
    assert.ok(issue.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual(issue.assignees, team ? [] : [{ login: author }]);
    assert.ok(issue.body.includes('## 双方观察'));
    async function run(decision = 'resolved') {
      return reconcileConflicts(
        repo,
        project,
        dir,
        base,
        { default_branch: 'main', clone_url: bare },
        async (ctx) => {
          assert.deepEqual(
            ctx.humanOpinions.map((c) => c.text),
            ctx.humanOpinions.length === 2 ? ['保留前导零', '确认修订后重开'] : ['保留前导零'],
          );
          assert.equal(ctx.source, issue.html_url);
          return {
            status: decision,
            investigation: '已确认文本比较。',
            question: '',
            edits: decision === 'resolved' ? [{ path: target, body: '# 标识符\n\n默认按文本比较。' }] : [],
          };
        },
      );
    }
    const addComment = async (login, body) => {
      const s = await state();
      s.comments.push({
        id: s.comments.length + 1,
        body,
        user: { login },
        updated_at: new Date().toISOString(),
      });
      await save(s);
    };
    await addComment('stranger', '选数值');
    assert.equal((await run())[0].status, 'ask');
    assert.equal((await state()).pr, undefined);
    await addComment(team ? 'maintainer' : 'anna', '保留前导零');
    if (!team) {
      assert.equal((await run('clarify'))[0].status, 'clarify');
      const count = (await state()).comments.length;
      assert.equal((await run('clarify'))[0].url, issue.html_url);
      assert.equal((await state()).comments.length, count);
      assert.equal((await state()).pr, undefined);
    }
    const result = (await run())[0];
    assert.equal(result.status, 'resolved');
    const pr = (await state()).pr;
    assert.equal(pr.isDraft, false);
    assert.ok(pr.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual(pr.assignees, []);
    assert.ok(!(await state()).issue.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual((await state()).issue.assignees, []);
    assert.equal(await git(dir, ['--git-dir', bare, 'diff', '--name-only', base, pr.headRefName]), target);
    assert.match(
      await git(dir, ['--git-dir', bare, 'show', pr.headRefName + ':' + target]),
      /issues\/7#issuecomment-/,
    );
    assert.equal((await run())[0].url, result.url);
    const requested = await state();
    requested.pr.assignees = [{ login: 'reviewer' }];
    requested.pr.reviews = [
      { state: 'CHANGES_REQUESTED', body: '请注明核实范围。', submittedAt: new Date().toISOString() },
    ];
    await save(requested);
    assert.equal((await run())[0].status, 'resolved');
    assert.deepEqual((await state()).pr.assignees, []);
    assert.equal((await run())[0].url, result.url);
    const closed = await state();
    closed.pr.state = 'CLOSED';
    closed.pr.closedAt = new Date().toISOString();
    await save(closed);
    assert.equal((await run())[0].status, 'pr-closed');
    assert.ok((await state()).issue.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual((await state()).issue.assignees, team ? [] : [{ login: author }]);
    await addComment(team ? 'maintainer' : 'anna', '确认修订后重开');
    assert.equal((await run())[0].status, 'resolved');
    const s = await state();
    assert.equal(s.pr.state, 'OPEN');
    assert.ok(!s.issue.labels.some((l) => l.name === 'needs-human'));
    await git(dir, [
      '--git-dir',
      bare,
      'update-ref',
      'refs/heads/main',
      await git(dir, ['--git-dir', bare, 'rev-parse', pr.headRefName]),
      base,
    ]);
    assert.equal(await git(dir, ['--git-dir', bare, 'ls-tree', 'main', '--', 'storefront/curator']), '');
    s.pr.state = 'MERGED';
    await save(s);
    assert.equal((await run())[0].status, 'MERGED');
    assert.equal((await state()).issue.state, 'closed');
    assert.deepEqual(await run(), []);
  });
}
