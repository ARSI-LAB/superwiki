import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workRoute, workChanged, reviewStatus, projectPull } from '../../packages/core/dist/index.js';

const work = (human, ...owners) => ({
  number: 7,
  state: 'OPEN',
  labels: human ? [{ name: 'Needs-Human' }] : [],
  assignees: owners.map((login) => ({ login })),
});
test('同一事项只进入一个队列，人工按接收人去重，不从作者、审阅请求或评论推断', () => {
  const rows = [
    [work(false), 'curator', false, false],
    [work(false, 'lin', 'Zhou'), 'assistant', false, true],
    [work(true), 'team', false, false],
    [work(true, 'Lin', 'lin', 'zhou'), 'personal', true, false],
    [work(true, 'zhou'), 'personal', false, false],
    [{ ...work(true, 'lin'), state: 'closed' }, 'inactive', false, false],
    [{ ...work(true, 'lin'), isDraft: true }, 'inactive', false, false],
    [{ ...work(true, 'lin'), merged: true }, 'inactive', false, false],
  ];
  for (const [row, queue, mine, automatic] of rows) {
    const route = workRoute(
      {
        ...row,
        author: { login: 'lin' },
        reviewRequests: [{ login: 'lin' }],
        comments: [{ body: '已完成' }],
      },
      'LIN',
    );
    assert.deepEqual([route.queue, route.mine, route.automatic], [queue, mine, automatic]);
  }
  assert.deepEqual(workRoute(work(true, 'Lin', 'lin', 'zhou')).owners, ['lin', 'zhou']);
  assert.equal(workChanged(work(true, 'lin', 'zhou'), work(true, 'ZHOU', 'lin')), false);
  assert.equal(workChanged(work(true, 'lin'), work(true, 'zhou')), true);
  assert.equal(workChanged(work(true), work(false)), true);
  assert.equal(workChanged({ ...work(true), updated_at: '1' }, { ...work(true), updated_at: '2' }), true);
});
test('显式项目标签优先，其他项目和多重标签不能混入当前队列', () => {
  assert.equal(projectPull(work(true), 'one', ['one/a']), true);
  assert.equal(projectPull({ labels: [{ name: 'project:two' }] }, 'one', ['one/a']), false);
  assert.equal(projectPull({ labels: [{ name: 'project:two' }, { name: 'project:one' }] }, 'one', []), false);
});
test('PR 修改意见按提交和审阅者判断，其他人的批准不能覆盖未解决的请求', () => {
  const reviews = [
    { state: 'CHANGES_REQUESTED', commit: { oid: 'a' }, author: { login: 'lin' } },
    { state: 'APPROVED', author: { login: 'zhou' } },
  ];
  assert.ok(reviewStatus({ reviews }, 'a').needsChanges);
  assert.ok(reviewStatus({ reviews }, 'b').revised);
  reviews.push({ state: 'APPROVED', author: { login: 'lin' } });
  assert.equal(reviewStatus({ reviews }, 'a').needsChanges, false);
});

test('人工交接只认本轮本人回帖，退出或转交须有团队认领记录', async () => {
  const { humanStep } = await import('../../packages/core/dist/issue-replies.js');
  const lin = { login: 'Lin' },
    zhou = { login: 'zhou' };
  const assigned = { event: 'assigned', actor: lin, assignee: lin, created_at: '2026-12-09T10:00:00Z' };
  const human = { event: 'labeled', label: { name: 'Needs-Human' }, created_at: '2026-12-09T10:00:00Z' };
  const answer = { event: 'commented', user: lin, body: '本人拒绝。' };
  const direct = [
    assigned,
    answer,
    human,
    { ...answer, user: zhou },
    { ...answer, body: '<!-- superwiki:member-handoff ' + 'a'.repeat(64) + ' -->' },
  ];
  assert.deepEqual(humanStep(direct, 'lin'), { transferable: false, replied: false });
  assert.deepEqual(humanStep([...direct, answer], 'LIN'), { transferable: false, replied: true });
  assert.equal(humanStep([human, assigned], 'lin').transferable, false);
  const claim = [human, { ...assigned, created_at: '2026-12-09T10:00:01Z' }];
  assert.equal(humanStep(claim, 'lin').transferable, true);
  const release = { ...assigned, event: 'unassigned', created_at: '2026-12-09T10:00:02Z' };
  const handoff = { ...assigned, assignee: zhou, created_at: release.created_at };
  const directZhou = { ...handoff, actor: { login: 'manager' } };
  assert.equal(humanStep([...claim, release, directZhou], 'zhou').transferable, false);
  assert.equal(humanStep([...claim, directZhou], 'zhou').transferable, false);
  assert.equal(humanStep([...claim, directZhou], 'lin').transferable, true);
  assert.equal(
    humanStep([...claim, release, { ...handoff, created_at: '2026-12-09T11:00:00Z' }], 'zhou').transferable,
    false,
  );
  assert.equal(humanStep([...claim, handoff, release], 'zhou').transferable, true);
  assert.equal(humanStep([...claim, release, handoff], 'zhou').transferable, true);
  // GitHub recorded the add and self-removal from one transfer in adjacent seconds.
  const nextSecond = '2026-12-09T10:00:03Z';
  const removeSelf = { ...release, created_at: nextSecond };
  assert.equal(humanStep([...claim, handoff, removeSelf], 'zhou').transferable, true);
  assert.equal(
    humanStep([...claim, release, { ...handoff, created_at: nextSecond }], 'zhou').transferable,
    false,
  );
  assert.equal(humanStep([...claim, directZhou, removeSelf], 'zhou').transferable, false);
  assert.equal(
    humanStep([...claim, handoff, { ...release, created_at: '2026-12-09T10:00:04Z' }], 'zhou').transferable,
    false,
  );
  const transferred = [
    ...claim,
    answer,
    { event: 'unassigned', assignee: lin },
    { event: 'assigned', assignee: zhou, actor: lin },
  ];
  assert.deepEqual(humanStep(transferred, 'zhou'), { transferable: true, replied: false });
  assert.deepEqual(humanStep(transferred, 'lin'), { transferable: false, replied: false });
  assert.deepEqual(humanStep([...transferred, { ...human, event: 'unlabeled' }, human], 'zhou'), {
    transferable: false,
    replied: false,
  });
});
