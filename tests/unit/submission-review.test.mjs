import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeReadiness, submissionRoute } from '../../packages/curator/dist/submission-review.js';

const repo = { full_name: 'team/wiki' };
const pull = {
  state: 'open',
  labels: [],
  assignees: [],
  user: { login: 'Lin' },
  author_association: 'MEMBER',
  head: { repo, sha: 'current', ref: 'share' },
  base: { repo },
};
const human = { labels: [{ name: 'needs-human' }] };
const amend = { needsChanges: true };
function route(fields = {}, review = {}) {
  return submissionRoute({ ...pull, ...fields }, repo.full_name, 'wiki', {
    needsChanges: false,
    revised: false,
    escalated: false,
    ...review,
  });
}

test('改稿后要求重新审阅，已有其他人工审阅者时保留分派', () => {
  const revision = { amend: true, head: 'previous', owners: ['lin'] };
  assert.equal(route({}, { revision }).next, 'manual');
  const author = { ...human, assignees: [{ login: 'LIN' }] };
  assert.equal(route(author, { revised: true }).next, 'manual');
  const reviewer = { ...human, assignees: [{ login: 'Li' }] };
  assert.equal(route(reviewer, { revised: true }).next, 'human');
});

test('修改请求交作者助手，保留作者已认领或同一请求已升级的人工任务', () => {
  assert.deepEqual(route(human, amend), { next: 'assign-author', author: 'lin' });
  assert.equal(route({ ...human, assignees: [{ login: 'Lin' }] }, amend).next, 'human');
  assert.equal(route(human, { ...amend, escalated: true }).next, 'human');
});

test('只有同一版本、负责人和改稿状态才续用助手任务', () => {
  const assigned = { assignees: [{ login: 'Li' }] };
  const revision = { head: 'current', owners: ['li'], amend: true };
  assert.deepEqual(route(assigned, { ...amend, revision }), {
    next: 'assistant',
    owners: ['li'],
    amend: true,
    sameTask: true,
  });
  assert.equal(route(assigned, { revision }).sameTask, false);
  assert.equal(
    route(assigned, { ...amend, revision: { ...revision, owners: ['lin'] } }).next,
    'assign-author',
  );
  assert.equal(route(assigned, { ...amend, revision: { ...revision, amend: false } }).next, 'assign-author');
});

test('同仓成员投稿可进入目录检查，裁决和非成员投稿不自动改稿或合入', () => {
  assert.equal(route().next, 'inspect');
  assert.equal(route({ head: { ...pull.head, ref: 'decisions/wiki/1' } }, amend).next, 'manual');
  assert.equal(route({ author_association: 'CONTRIBUTOR' }, amend).next, 'manual');
  assert.equal(route({ head: { ...pull.head, repo: null } }).next, 'manual');
});

test('合入前依次判断审阅、在途检查、失败项和分支状态', () => {
  const failure = { status: 'COMPLETED', conclusion: 'FAILURE' };
  const running = { statusCheckRollup: [failure, { status: 'IN_PROGRESS' }] };
  assert.equal(mergeReadiness(running, true).next, 'manual');
  assert.equal(mergeReadiness({ ...running, reviewDecision: 'REVIEW_REQUIRED' }, false).next, 'manual');
  assert.equal(mergeReadiness(running, false, 'blocked').next, 'wait');
  assert.equal(mergeReadiness({ statusCheckRollup: [{ state: 'EXPECTED' }] }, false).next, 'wait');
  assert.match(mergeReadiness({ statusCheckRollup: [failure] }, false, 'blocked').reason, /自动检查/);
  assert.equal(mergeReadiness({ statusCheckRollup: [{ state: 'ERROR' }] }, false).next, 'manual');
  assert.match(mergeReadiness({}, false, 'behind').reason, /behind/);
  assert.equal(mergeReadiness({}, false).next, 'ready');
});
