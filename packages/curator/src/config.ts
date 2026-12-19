import { locked } from '@superwiki/core';
import { readJson, storeJson } from './runtime-files.js';

export type Schedule = { mode: 'daily'; time: string } | { mode: 'poll'; intervalMinutes: number };
export const kinds = ['submission', 'bounty', 'reviewSkill', 'dreaming'] as const;
export type Task = (typeof kinds)[number];
export interface Config {
  tasks: Record<Task, { enabled: boolean; schedule: Schedule }>;
  reviewSkillViaFork: boolean;
}
export type ScheduleChange =
  | { kind: Task; mode: Schedule['mode'] }
  | { kind: Task; schedule: Schedule }
  | { kind: 'reviewSkill'; reviewSkillViaFork: boolean };

export function byTask<T>(get: (kind: Task) => T): Record<Task, T> {
  return Object.fromEntries(kinds.map((kind) => [kind, get(kind)])) as Record<Task, T>;
}
function validate(schedule: Schedule): Schedule {
  if (
    schedule?.mode === 'daily' &&
    typeof schedule.time === 'string' &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time)
  )
    return { mode: 'daily', time: schedule.time };
  if (
    schedule?.mode === 'poll' &&
    Number.isInteger(schedule.intervalMinutes) &&
    schedule.intervalMinutes >= 1 &&
    schedule.intervalMinutes <= 10080
  )
    return { mode: 'poll', intervalMinutes: schedule.intervalMinutes };
  throw Error('请选择有效的本机时间或 1 到 10080 的整数分钟');
}
function defaultSchedule(kind: Task, mode: Schedule['mode']): Schedule {
  if (mode === 'daily') return { mode, time: '18:00' };
  if (mode === 'poll')
    return { mode, intervalMinutes: kind === 'submission' || kind === 'bounty' ? 3 : 1440 };
  throw Error('触发方式无效');
}
export async function readConfig(file: string): Promise<Config> {
  const saved = await readJson<Config>(file);
  if (!saved?.tasks)
    return {
      tasks: byTask((kind) =>
        kind === 'submission' || kind === 'bounty'
          ? { enabled: true, schedule: defaultSchedule(kind, 'poll') }
          : { enabled: false, schedule: defaultSchedule(kind, 'daily') },
      ),
      reviewSkillViaFork: false,
    };
  if (typeof saved.reviewSkillViaFork !== 'boolean') throw Error('检视 PR 提交方式无效');
  return {
    reviewSkillViaFork: saved.reviewSkillViaFork,
    tasks: byTask((kind) => {
      const task = saved.tasks[kind];
      if (typeof task?.enabled !== 'boolean') throw Error('任务设置无效');
      return { enabled: task.enabled, schedule: validate(task.schedule) };
    }),
  };
}
export function updateConfig(
  file: string,
  change: ScheduleChange | { kind: Task; enabled: boolean; exclusive?: boolean },
) {
  return locked(file + '.lock', async () => {
    const config = await readConfig(file);
    if (!kinds.includes(change.kind)) throw Error('任务设置无效');
    const task = config.tasks[change.kind];
    if ('enabled' in change && typeof change.enabled === 'boolean') {
      if (change.exclusive) for (const kind of kinds) config.tasks[kind].enabled = false;
      task.enabled = change.enabled;
    } else if ('mode' in change) task.schedule = defaultSchedule(change.kind, change.mode);
    else if ('schedule' in change) task.schedule = validate(change.schedule);
    else if (
      'reviewSkillViaFork' in change &&
      change.kind === 'reviewSkill' &&
      typeof change.reviewSkillViaFork === 'boolean'
    )
      config.reviewSkillViaFork = change.reviewSkillViaFork;
    else throw Error('任务设置无效');
    await storeJson(file, config);
  });
}
export function dailySlot(time: string, now: Date, next = false) {
  const slot = new Date(now);
  const [h, m] = time.split(':').map(Number);
  slot.setHours(h, m, 0, 0);
  if (next ? slot <= now : slot > now) slot.setDate(slot.getDate() + (next ? 1 : -1));
  return slot.toISOString();
}
