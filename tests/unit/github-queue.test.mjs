import assert from 'node:assert/strict';
import test from 'node:test';
import { recheckEmptyQueue } from '../../packages/curator/dist/github.js';

test('GitHub 队列首读为空时在同一轮复读，取得结果后停止', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const items = await recheckEmptyQueue(async () => (++calls === 1 ? [] : [42]), signal);
  assert.deepEqual(items, [42]);
  assert.equal(calls, 2);
});

test('停止工作器时取消空队列复读', async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    recheckEmptyQueue(async () => {
      calls++;
      controller.abort();
      return [];
    }, controller.signal),
    { name: 'AbortError' },
  );
  assert.equal(calls, 1);
});
