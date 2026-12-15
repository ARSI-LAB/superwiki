import test from 'node:test';
import assert from 'node:assert/strict';
import { planChanges, submissionBatches } from '../../packages/collector/dist/personal-plan.js';

function plan(input) {
  return planChanges({
    scope: 'repo-a',
    pages: new Map(),
    visible: new Map(),
    occupied: new Set(),
    groups: [],
    conflicts: [],
    edits: [],
    ...input,
  });
}
const edit = (name, after, before = null) => ({ name, before, after, reason: '整理' });

test('跨项目同名时避开本轮提议的文件名，只改本地链接和争议目标，不修改工作区原始结果', () => {
  const occupied = new Set(['CAFÉ.MD', 'intro.md']);
  const name = 'cafe\u0301.md';
  const note = edit(name, '# 经验');
  const first = plan({ occupied, edits: [note] }).changes[0].name;
  assert.match(first, /^cafe\u0301-[a-f0-9]{8}\.md$/);
  const next = first.replace(/\.md$/, '-2.md');
  const body = (target) =>
    [
      '[正文](./' + target + '#标题 "' + name + '")',
      '[参考]: <' + target + '>',
      '[外链](https://example.test/' + name + ')',
      '保持原文 ' + name + ' 和 `[示例](' + name + ')`',
      '~~~markdown',
      '[示例](' + name + ')',
      '~~~',
    ].join('\n');
  const edits = [edit('intro.md', body(name), '旧版'), note, edit(first, '# 另一份经验')];
  const conflicts = [{ targets: ['member/' + name, 'member/intro.md'] }];
  const result = plan({ occupied, visible: new Map([['intro.md', { body: '旧版' }]]), edits, conflicts });
  assert.deepEqual(result.changes, [
    edit('intro.md', body(next), '旧版'),
    edit(next, '# 经验'),
    edit(first, '# 另一份经验'),
  ]);
  assert.deepEqual(result.conflicts[0].targets, ['member/' + next, 'member/intro.md']);
  assert.equal(edits[0].after, body(name));
  assert.equal(note.name, name);
  assert.equal(conflicts[0].targets[0], 'member/' + name);
});

test('重审只保留成员手改及重新提议的文件，其他开放投稿各自保留完整差异', () => {
  const refresh = {
    id: 'first',
    scope: 'repo-a',
    previousHead: 'initial',
    changes: [edit('manual.md', '旧稿'), edit('dropped.md', '旧稿')],
  };
  const second = {
    id: 'second',
    scope: 'repo-a',
    published: {},
    changes: [edit('second.md', '初稿'), edit('kept.md', '附件')],
  };
  const foreign = { ...refresh, id: 'foreign', scope: 'repo-b', changes: second.changes };
  const result = plan({
    refresh,
    groups: [refresh, second, foreign],
    visible: new Map([['second.md', { group: 'second' }]]),
    pages: new Map([['manual.md', { localFile: 'draft', body: '成员手改', remote: '已归档' }]]),
    edits: [edit('second.md', '续改'), edit('new.md', '新稿')],
  });
  assert.deepEqual(result.related, [refresh, second]);
  const batches = submissionBatches(result);
  assert.deepEqual(
    batches.map(({ prior, changes }) => [prior?.id, changes]),
    [
      ['second', [edit('second.md', '续改'), edit('kept.md', '附件')]],
      [undefined, [edit('new.md', '新稿')]],
      ['first', [edit('manual.md', '成员手改', '已归档')]],
    ],
  );
});

test('仅跳过本项目已拒绝的相同差异和无效改动', () => {
  const changes = [edit('topic.md', '判断', '初始')];
  const rejected = { scope: 'repo-a', closed: true, rejected: true, changes };
  const edits = [...changes, edit('noop.md', '未改', '未改')];
  assert.deepEqual(submissionBatches(plan({ groups: [rejected], edits })), []);
  const other = { ...rejected, scope: 'repo-b' };
  assert.deepEqual(submissionBatches(plan({ groups: [other], edits }))[0].changes, changes);
  const revised = [edit('topic.md', '修正判断', '初始')];
  assert.deepEqual(submissionBatches(plan({ groups: [rejected], edits: revised }))[0].changes, revised);
});
