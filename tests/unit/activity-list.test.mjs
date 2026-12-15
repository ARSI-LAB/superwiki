import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activityItems,
  activityRoute,
  githubListPath,
  searchActivities,
  selectedActivity,
} from '../../apps/desktop/src/renderer/activity-list.ts';

const assigned = {
  kind: 'bounty',
  number: 7,
  assignedToMe: true,
  myAction: '核对',
  curatorReply: 'Check ARM',
};
const closed = { kind: 'bounty', number: 8, assignedToMe: true, authoredByMe: true, state: 'closed' };
const review = { kind: 'submission', number: 9, authoredByMe: false, myAction: '审阅' };
const receipt = { kind: 'submission', number: 12, state: 'unknown' };
const dispute = { kind: 'conflict', number: 16, authoredByMe: true };
const snapshot = { items: [assigned, closed, review, receipt, dispute], teamTasks: [dispute, review] };

test('活动入口只为全部团队问题读取全员列表，非法筛选回到全部', () => {
  const route = (path) => activityRoute(new URL(path, 'https://desktop.invalid'));
  assert.deepEqual(route('/bounties?filter=other&item=-1'), {
    filter: 'all',
    source: 'bounties',
    linkedItem: null,
  });
  assert.equal(route('/bounties?filter=authored').source, 'personal');
  assert.deepEqual(route('/submissions?filter=assigned&item=12'), {
    filter: 'all',
    source: 'personal',
    linkedItem: 12,
  });
});

test('区分个人待办、团队认领和离线投稿记录，PR 筛选不会混入争议 Issue', () => {
  assert.deepEqual(activityItems(snapshot, 'tasks', '全部', 'all', false), [assigned, review]);
  assert.deepEqual(activityItems(snapshot, 'teamTasks', 'Issue', 'all', false), [dispute]);
  assert.deepEqual(activityItems(snapshot, 'tasks', 'PR', 'all', false), [review]);
  assert.deepEqual(activityItems(snapshot, 'submissions', '全部', 'all', false), [receipt, dispute]);
});

test('团队问题在当前列表内查回复和编号，外链沿用项目和开放条件', () => {
  const items = activityItems(snapshot, 'bounties', '全部', 'assigned', true);
  assert.deepEqual(items, [assigned]);
  assert.deepEqual(searchActivities(items, ' arm '), [assigned]);
  assert.deepEqual(searchActivities(items, '#8'), []);
  assert.deepEqual(activityItems(snapshot, 'bounties', '全部', 'authored', true), [closed]);
  const url = new URL(githubListPath('shop', 'bounties', 'assigned', true, '#7 & ARM'), 'https://github.com');
  assert.equal(
    url.searchParams.get('q'),
    'is:issue label:project:shop label:bounty assignee:@me is:open #7 & ARM',
  );
});

test('直达问题可以不在历史列表内，同编号优先展示最新内容，关闭后不重开', () => {
  const old = { ...assigned, updatedAt: '2026-12-01' };
  const latest = { ...assigned, updatedAt: '2026-12-02' };
  assert.equal(selectedActivity([], 7, latest), latest);
  assert.equal(selectedActivity([old], 7, latest), latest);
  assert.equal(selectedActivity([latest], 7, old), latest);
  assert.equal(selectedActivity([closed], 8, latest), closed);
  assert.equal(selectedActivity([old], null, latest), undefined);
});
