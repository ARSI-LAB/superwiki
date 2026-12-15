import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { git, conflictIssueTitle, shareConflictIssue } from '../../packages/core/dist/index.js';
import { makeHost } from '../../packages/curator/dist/github.js';
import { dream } from '../../packages/curator/dist/dreaming.js';
import { reviewExperienceConflicts } from '../../packages/curator/dist/experience-conflicts.js';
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
    let base = await git(dir, ['rev-parse', 'HEAD']);
    const secondary = project + '/members/anna/paired.md';
    const d = {
      id: (team ? 'tc-' : 'pc-') + 'b'.repeat(24),
      login: team ? 'team' : author,
      scope: team ? 'team' : 'personal',
      question: '应保留前导零吗？',
      observations: ['007', '7'],
      sources: ['源 A', '源 B'],
      options: ['文本比较', '数值比较'],
      targets: team ? [target] : [target, secondary],
    };
    let issue;
    if (team) {
      const host = {
        ...makeHost(repo, project),
        meta: async () => ({ default_branch: 'main', clone_url: bare }),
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
        await writeFile(path.join(work, target), '# 提前覆盖 [依据](' + prefix + 'format.md#L1)');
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
    async function run(decision = 'resolved', duringInvestigation) {
      const results = await scan(decision, duringInvestigation);
      if (results[0]?.error) throw Error(results[0].error);
      return results;
    }
    async function scan(decision = 'resolved', duringInvestigation) {
      return reviewExperienceConflicts(repo, { projectId: project, stateDir: root }, async (ctx) => {
        assert.deepEqual(
          ctx.humanOpinions.map((c) => c.text),
          ctx.humanOpinions.length === 2 ? ['保留前导零', '确认修订后重开'] : ['保留前导零'],
        );
        assert.equal(ctx.source, issue.html_url);
        if (!team && ctx.revisionRequests.length) {
          assert.ok(ctx.proposedPaths.includes(secondary));
          assert.match(ctx.targets[secondary], /保留原始拼写/);
          assert.match(ctx.targets[target], /默认按文本比较/);
        }
        await duringInvestigation?.();
        return {
          status: decision,
          investigation: '已确认文本比较。',
          question: '',
          edits:
            decision === 'resolved' && !duringInvestigation
              ? [
                  {
                    path: target,
                    body:
                      '# 标识符\n\n默认按文本比较。' +
                      (ctx.revisionRequests.length ? '\n仅限已核实的字段。' : ''),
                  },
                  ...(!team && !ctx.proposedPaths.length
                    ? [{ path: secondary, body: '# 对应示例\n\n保留原始拼写。' }]
                    : []),
                ]
              : [],
        };
      });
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
    await save({ ...(await state()), brokenFirst: true });
    const batch = await scan();
    assert.equal(batch[0].status, 'failed');
    assert.match(batch[0].error, /模拟单项读取失败/);
    assert.equal(batch[1].status, 'ask');
    const report = JSON.parse(
      await readFile(path.join(root, repo, project, 'experience-conflicts.json'), 'utf8'),
    );
    assert.equal(report.open, true);
    assert.deepEqual(report.results, batch);
    if (!team) {
      await mkdir(path.join(dir, '.superwiki'), { recursive: true });
      await writeFile(
        path.join(dir, '.superwiki/config.json'),
        JSON.stringify({ repo, projectId: project, memberLogin: author }),
      );
      const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
      const proc = spawnSync(process.execPath, [cli, 'curator', 'conflicts', '--json'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, SUPERWIKI_CURATOR_HOME: root },
      });
      assert.equal(proc.status, 1, proc.stderr);
      assert.deepEqual(
        JSON.parse(proc.stdout).conflicts.map((c) => c.status),
        ['failed', 'ask'],
      );
    }
    await save({ ...(await state()), brokenFirst: false });
    assert.equal((await state()).pr, undefined);
    await addComment(team ? 'maintainer' : 'anna', '保留前导零');
    const beforeClaim = await state();
    await assert.rejects(
      run('resolved', async () => {
        const changed = await state();
        changed.issue.assignees = [{ login: 'other' }];
        await save(changed);
      }),
      /分派已变化/,
    );
    assert.equal((await state()).issue.state, 'open');
    assert.deepEqual((await state()).comments, beforeClaim.comments);
    await save(beforeClaim);
    if (!team) {
      assert.equal((await run('clarify'))[0].status, 'clarify');
      const count = (await state()).comments.length;
      assert.equal((await run('clarify', () => assert.fail('相同材料不重复调查')))[0].url, issue.html_url);
      const receipt = path.join(root, repo, project, 'decision-investigation-' + issue.number + '.json');
      const cached = JSON.parse(await readFile(receipt, 'utf8'));
      await writeFile(receipt, JSON.stringify({ ...cached, at: Date.now() - 24 * 3600_000 }));
      let reassessed = false;
      await run('clarify', () => {
        reassessed = true;
      });
      assert.equal(reassessed, true);
      assert.equal((await state()).comments.length, count);
      assert.equal((await state()).pr, undefined);
      const refreshed = await state();
      refreshed.comments.find((c) => c.user.login === author).updated_at = new Date().toISOString();
      await save(refreshed);
    }
    if (!team) {
      await save({ ...(await state()), failCreate: true });
      await assert.rejects(run(), /模拟建 PR 中断/);
      assert.equal((await state()).pr, undefined);
      await save({ ...(await state()), failCreate: false });
    }
    const result = (
      await run('resolved', team ? undefined : () => assert.fail('推送后重试应直接恢复创建 PR'))
    )[0];
    assert.equal(result.status, 'resolved');
    const pr = (await state()).pr;
    assert.equal(pr.isDraft, false);
    assert.ok(pr.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual(pr.assignees, []);
    assert.ok(!(await state()).issue.labels.some((l) => l.name === 'needs-human'));
    assert.deepEqual((await state()).issue.assignees, []);
    assert.equal(
      await git(dir, ['--git-dir', bare, 'diff', '--name-only', base, pr.headRefName]),
      d.targets.join('\n'),
    );
    const secondaryBlob = () => git(dir, ['--git-dir', bare, 'rev-parse', pr.headRefName + ':' + secondary]);
    const originalSecondary = team ? undefined : await secondaryBlob();
    assert.match(
      await git(dir, ['--git-dir', bare, 'show', pr.headRefName + ':' + target]),
      /issues\/7#issuecomment-/,
    );
    assert.equal((await run())[0].url, result.url);
    const requested = await state();
    requested.pr.assignees = [{ login: 'reviewer' }];
    await save(requested);
    const other = project + '/members/anna/other.md';
    await mkdir(path.dirname(path.join(dir, other)), { recursive: true });
    await writeFile(path.join(dir, other), '# 无关经验');
    await git(dir, ['add', other]);
    await git(dir, [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      '无关经验',
    ]);
    await git(dir, ['push', bare, 'main']);
    base = await git(dir, ['rev-parse', 'HEAD']);
    await run('resolved', () => assert.fail('无关 Wiki 改动不重做调查'));
    requested.comments.find((c) => c.user.login === (team ? 'maintainer' : author)).updated_at =
      new Date().toISOString();
    await save(requested);
    await run();
    assert.equal((await state()).pr.headRefOid, requested.pr.headRefOid);
    assert.deepEqual((await state()).pr.assignees, requested.pr.assignees);
    if (!team) {
      // An independent edit to the same page must not be overwritten by a later review.
      const commit = async (message) => {
        await git(dir, ['add', secondary]);
        await git(dir, [
          '-c',
          'user.name=test',
          '-c',
          'user.email=test@example.invalid',
          'commit',
          '-qm',
          message,
        ]);
        await git(dir, ['push', bare, 'main']);
      };
      await writeFile(path.join(dir, secondary), '# 主干独立修改');
      await commit('新增同名经验');
      await assert.rejects(
        run('resolved', () => assert.fail('冲突稿件不能自动改写')),
        /主干与裁决稿同时修改/,
      );
      assert.equal(await secondaryBlob(), originalSecondary);
      assert.equal(await git(dir, ['--git-dir', bare, 'show', 'main:' + secondary]), '# 主干独立修改');
      await rm(path.join(dir, secondary));
      await commit('维护者已处理重名');
      base = await git(dir, ['rev-parse', 'HEAD']);
    }
    requested.pr.reviews = [
      { state: 'CHANGES_REQUESTED', body: '请注明核实范围。', submittedAt: new Date().toISOString() },
    ];
    await save(requested);
    await assert.rejects(
      run('resolved', async () => {
        const changed = await state();
        changed.pr.reviews.push({ state: 'COMMENTED', body: '稍等' });
        await save(changed);
      }),
      /审阅或分派已变化/,
    );
    assert.equal((await state()).pr.isDraft, false);
    assert.equal((await state()).issue.state, 'open');
    await save({ ...requested, lagHead: requested.pr.headRefOid });
    await assert.rejects(run(), /审阅或分派/);
    assert.notEqual((await state()).pr.headRefOid, requested.pr.headRefOid);
    if (!team) assert.equal(await secondaryBlob(), originalSecondary);
    if (team) {
      const takeover = await state();
      takeover.pr.assignees = [{ login: 'replacement' }];
      await save(takeover);
    }
    assert.equal(
      (await run('resolved', () => assert.fail('已推送的版本不应重新调查')))[0].status,
      'resolved',
    );
    assert.deepEqual((await state()).pr.assignees, team ? [{ login: 'replacement' }] : []);
    assert.equal((await run())[0].url, result.url);
    const claimed = await state();
    claimed.pr.assignees = [{ login: 'new-reviewer' }];
    await save(claimed);
    await run();
    assert.deepEqual((await state()).pr.assignees, claimed.pr.assignees);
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
    s.pr.mergedAt = '2026-12-15T01:10:00Z';
    s.events = [{ id: 1, event: 'reopened', created_at: '2026-12-15T01:09:00Z' }];
    await save(s);
    assert.equal((await run())[0].status, 'MERGED');
    assert.equal((await state()).issue.state, 'closed');
    assert.deepEqual(await run(), []);
    const reopened = await state();
    reopened.issue.state = 'open';
    reopened.events.push({ id: 2, event: 'reopened', created_at: '2026-12-15T01:11:00Z' });
    await save(reopened);
    await addComment(team ? 'maintainer' : author, '新增反例，请重新核对。');
    for (let i = 0; i < 2; i++) {
      assert.equal((await run('resolved', () => assert.fail('不能沿用已合入的 PR')))[0].status, 'reopened');
      const pending = await state();
      assert.equal(pending.issue.state, 'open');
      assert.ok(pending.issue.labels.some((l) => l.name === 'needs-human'));
      assert.equal(pending.pr.state, 'MERGED');
    }
  });
}
