import { join } from 'node:path';
import { readJson, storeJson } from './runtime-files.js';

export type Mode = 'poll';
export interface Schedule {
  mode: Mode | 'daily';
  time: string;
  intervalMinutes?: number;
}
export const kinds = ['submission', 'bounty', 'reviewSkill', 'dreaming'] as const;
export type Task = (typeof kinds)[number];
export interface Config {
  reviewSkillViaFork?: boolean;
  schedules?: Partial<Record<Task, Schedule>>;
  mode: Mode;
  intervalMinutes?: number;
}
export async function readConfig(file: string): Promise<Config> {
  const saved = await readJson<Config>(file);
  const schedules: Config['schedules'] = {};
  for (const kind of kinds) {
    const schedule = saved?.schedules?.[kind];
    if (schedule) schedules[kind] = { ...schedule, mode: schedule.mode === 'daily' ? 'daily' : 'poll' };
  }
  return {
    mode: 'poll',
    intervalMinutes: saved?.intervalMinutes,
    schedules,
    reviewSkillViaFork: saved?.reviewSkillViaFork ?? false,
  };
}

export function scheduleFor(
  config: Pick<Config, 'schedules' | 'mode' | 'intervalMinutes'>,
  kind: Task,
): Schedule {
  return (
    config.schedules?.[kind] ??
    (kind === 'reviewSkill' || kind === 'dreaming'
      ? { mode: 'daily', time: '18:00', intervalMinutes: 1440 }
      : { mode: config.mode, time: '18:00', intervalMinutes: config.intervalMinutes })
  );
}

export async function saveConfig(file: string, input: Config) {
  const current = await readConfig(file);
  if (input.mode !== 'poll') throw Error('触发方式无效');
  if (
    input.mode === 'poll' &&
    input.intervalMinutes !== undefined &&
    (!Number.isInteger(input.intervalMinutes) || input.intervalMinutes < 1 || input.intervalMinutes > 10080)
  )
    throw Error('任务间隔须为 1 到 10080 的整数分钟');
  if (input.schedules) {
    const schedules = { ...current.schedules };
    for (const [key, schedule] of Object.entries(input.schedules)) {
      if (
        (key !== 'submission' && key !== 'bounty' && key !== 'reviewSkill' && key !== 'dreaming') ||
        !schedule ||
        !['daily', 'poll'].includes(schedule.mode) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time) ||
        (schedule.intervalMinutes !== undefined &&
          (!Number.isInteger(schedule.intervalMinutes) ||
            schedule.intervalMinutes < 1 ||
            schedule.intervalMinutes > 10080))
      )
        throw Error('请选择触发方式、有效的本机时间和 1 到 10080 的整数分钟');
      schedules[key] = {
        mode: schedule.mode,
        time: schedule.time,
        intervalMinutes: schedule.intervalMinutes,
      };
    }
    const config = { ...current, schedules };
    if (input.schedules.reviewSkill && input.reviewSkillViaFork !== undefined) {
      if (typeof input.reviewSkillViaFork !== 'boolean') throw Error('检视 PR 提交方式无效');
      config.reviewSkillViaFork = input.reviewSkillViaFork;
    }
    await storeJson(file, config);
    return;
  }
  const config = { ...current, intervalMinutes: input.intervalMinutes ?? current.intervalMinutes };
  await storeJson(file, config);
}

export function dailySlot(time: string, now: Date, next = false) {
  const slot = new Date(now);
  const [h, m] = time.split(':').map(Number);
  slot.setHours(h, m, 0, 0);
  if (next ? slot <= now : slot > now) slot.setDate(slot.getDate() + (next ? 1 : -1));
  return slot.toISOString();
}

function taskFlag(root: string, task: Task) {
  return join(root, task + '-enabled.json');
}
export function storeTaskSelection(root: string, task: Task, enabled: boolean) {
  return storeJson(taskFlag(root, task), enabled);
}
export async function taskSelection(root: string): Promise<Record<Task, boolean>> {
  const selected = { submission: true, bounty: true, reviewSkill: false, dreaming: false };
  await Promise.all(
    kinds.map(async (task) => {
      selected[task] = (await readJson<boolean>(taskFlag(root, task))) ?? selected[task];
    }),
  );
  return selected;
}
