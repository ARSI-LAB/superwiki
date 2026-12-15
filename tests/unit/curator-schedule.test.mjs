import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  planScans,
  finishScans,
  nextWake,
  startSchedule,
  finishSchedule,
} from '../../packages/curator/dist/schedule.js';
import { byTask, updateConfig, readConfig } from '../../packages/curator/dist/config.js';

test('每日任务恢复原定时间，提前手动执行不推迟日程，到期失败一分钟后重试', () => {
  const now = +new Date(2030, 1, 1, 12);
  const schedule = { mode: 'daily', time: '18:00' };
  const row = startSchedule(schedule, undefined, now);
  const slot = +new Date(2030, 1, 1, 18);
  assert.equal(Date.parse(row.nextScan), slot);
  assert.equal(finishSchedule(schedule, undefined, row.nextScan, now, now + 1000, true, false), row.nextScan);
  assert.deepEqual(startSchedule(schedule, undefined, slot + 1000, row), row);
  assert.equal(
    Date.parse(finishSchedule(schedule, undefined, row.nextScan, slot, slot + 1000, false, true)),
    slot + 61000,
  );
  assert.equal(
    Date.parse(startSchedule({ ...schedule, time: '19:00' }, undefined, slot, row).nextScan),
    slot + 3600000,
  );
  assert.equal(
    Date.parse(
      finishSchedule(
        { mode: 'poll', intervalMinutes: 3 },
        180000,
        row.nextScan,
        slot,
        slot + 1000,
        false,
        false,
      ),
    ),
    slot + 181000,
  );
});
test('并发调整日程、启停和提交方式互不覆盖，拒绝无效日程', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sw-schedule-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'config.json');
  const kind = 'reviewSkill';
  const schedule = { mode: 'poll', intervalMinutes: 42 };
  await Promise.all(
    [
      { kind, schedule },
      { kind, enabled: true },
      { kind, reviewSkillViaFork: true },
    ].map((change) => updateConfig(file, change)),
  );
  const config = await readConfig(file);
  assert.deepEqual(config.tasks[kind], { enabled: true, schedule });
  assert.equal(config.reviewSkillViaFork, true);
  assert.deepEqual(config.tasks.submission, {
    enabled: true,
    schedule: { mode: 'poll', intervalMinutes: 3 },
  });
  for (const invalid of [
    { mode: 'daily', time: '25:00' },
    { mode: 'poll', intervalMinutes: 0 },
    { mode: 'poll' },
  ])
    await assert.rejects(updateConfig(file, { kind, schedule: invalid }), /整数分钟/);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), config);
});

test('首次启动只立即轮询，手动请求不重复执行，禁用后不再唤醒', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'sw-plan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = await readConfig(join(root, 'config.json'));
  const tasks = byTask((kind) => kind === 'submission' || kind === 'dreaming');
  const history = {};
  const status = { config, tasks, history, intervals: { submission: 180000 } };
  const now = +new Date(2030, 1, 1, 12);
  const plan = planScans(
    status,
    byTask(() => false),
    new Set(['submission']),
    now,
    'resident',
  );
  assert.deepEqual(plan.due, ['submission']);
  assert.equal(nextWake(tasks, history), now + 180000);
  assert.deepEqual(planScans(status, tasks, new Set(), now + 180000, 'resident').due, ['submission']);
  const disabled = byTask(() => false);
  assert.deepEqual(
    planScans({ ...status, tasks: disabled }, tasks, new Set(), now + 180001, 'resident').due,
    [],
  );
  assert.equal(nextWake(disabled, history), Infinity);
  assert.equal(history.submission.nextScan, undefined);
  assert.deepEqual(
    planScans({ ...status, tasks: disabled }, disabled, new Set(['dreaming']), now, 'once').due,
    ['dreaming'],
  );
});

test('停止时保留未完成的队列和冲突复核日程，只更新已完成的扫描记录', (t) => {
  const now = +new Date(2030, 1, 1, 12);
  const finished = now + 5000;
  t.mock.timers.enable({ apis: ['Date'], now: finished });
  const schedule = { mode: 'poll', intervalMinutes: 1 };
  for (const [pending, completed] of [
    [true, []],
    [false, ['bounty', 'reviewSkill']],
  ]) {
    const status = {
      config: { tasks: byTask(() => ({ schedule })) },
      tasks: byTask(() => true),
      intervals: byTask(() => 60000),
    };
    const plan = planScans(
      status,
      byTask(() => false),
      new Set(),
      now,
      'resident',
    );
    finishScans(status, plan, { attempted: plan.due, failed: new Set(), stopped: true, pending });
    for (const kind of plan.due) {
      const done = completed.includes(kind);
      const row = status.history[kind];
      assert.equal(row.lastScan, done ? new Date(finished).toISOString() : undefined);
      assert.equal(Date.parse(row.nextScan), (done ? finished : now) + 60000);
    }
    assert.equal(status.lastPollAt, pending ? undefined : new Date(finished).toISOString());
  }
});

test('恢复后只有到期失败的每日任务重试，单次执行保留原定重试时间', (t) => {
  const now = +new Date(2030, 1, 1, 12);
  const finished = now + 5000;
  t.mock.timers.enable({ apis: ['Date'], now: finished });
  const schedule = { mode: 'daily', time: '12:00' };
  const status = {
    config: { tasks: byTask(() => ({ schedule })) },
    tasks: byTask((kind) => kind === 'submission' || kind === 'bounty'),
    intervals: {},
    history: byTask(() => ({ dailyTime: schedule.time, nextScan: new Date(now).toISOString() })),
  };
  const plan = planScans(
    status,
    byTask(() => false),
    new Set(),
    now,
    'resume',
  );
  assert.deepEqual(plan.due, ['submission', 'bounty']);
  const result = { attempted: plan.due, failed: new Set(['submission']), stopped: false, pending: false };
  finishScans(status, plan, result);
  assert.equal(status.history.submission.lastScan, undefined);
  assert.equal(Date.parse(status.history.submission.nextScan), finished + 60000);
  assert.equal(Date.parse(status.history.bounty.nextScan), +new Date(2030, 1, 2, 12));
  const once = planScans(status, status.tasks, new Set(['submission']), finished, 'once');
  finishScans(status, once, { ...result, attempted: once.due, failed: new Set() });
  assert.equal(status.history.submission.lastScan, new Date(finished).toISOString());
  assert.equal(Date.parse(status.history.submission.nextScan), finished + 60000);
});
