import type { Status } from './state.js';
import { dailySlot, kinds, type Task, type Schedule } from './config.js';

export interface Deadline {
  nextScan?: string;
  dailyTime?: string;
}

function nextScan(schedule: Schedule, interval: number | undefined, now: number) {
  if (schedule.mode === 'daily') return dailySlot(schedule.time, new Date(now), true);
  if (!interval) throw Error('轮询间隔至少为 100 毫秒');
  return new Date(now + interval).toISOString();
}

export function startSchedule(
  schedule: Schedule,
  interval: number | undefined,
  now: number,
  prior?: Deadline,
): Deadline {
  if (
    schedule.mode === 'daily' &&
    prior?.dailyTime === schedule.time &&
    prior.nextScan &&
    Number.isFinite(Date.parse(prior.nextScan))
  )
    return { dailyTime: schedule.time, nextScan: prior.nextScan };
  return {
    dailyTime: schedule.mode === 'daily' ? schedule.time : undefined,
    nextScan: nextScan(schedule, interval, now),
  };
}

export function finishSchedule(
  schedule: Schedule,
  interval: number | undefined,
  deadline: string,
  started: number,
  finished: number,
  manual: boolean,
  failed: boolean,
) {
  if (manual && Date.parse(deadline) > started) return deadline;
  if (failed && schedule.mode === 'daily') return new Date(finished + 60_000).toISOString();
  return nextScan(schedule, interval, finished);
}

type History = NonNullable<Status['history']>;

export function planScans(
  status: Pick<Status, 'config' | 'tasks' | 'intervals' | 'history'>,
  previous: Status['tasks'],
  requested: ReadonlySet<Task>,
  now: number,
  mode: 'once' | 'resume' | 'resident',
) {
  const { config, tasks, intervals } = status;
  const history = (status.history ??= {});
  const starting = new Set<Task>();
  const due: Task[] = [];
  for (const kind of kinds) {
    if (requested.has(kind)) due.push(kind);
    if (mode === 'once') continue;
    const row = (history[kind] ??= {});
    if (!tasks[kind]) {
      delete row.nextScan;
      delete row.dailyTime;
      continue;
    }
    const schedule = config.tasks[kind].schedule;
    if (!previous[kind]) {
      starting.add(kind);
      Object.assign(row, startSchedule(schedule, intervals[kind], now, mode === 'resume' ? row : undefined));
    }
    if (
      !requested.has(kind) &&
      ((starting.has(kind) && schedule.mode === 'poll') || Date.parse(row.nextScan!) <= now)
    )
      due.push(kind);
  }
  return { starting, due, requested, started: now, mode, history };
}

export type ScanPlan = ReturnType<typeof planScans>;

export function finishScans(
  status: Status,
  plan: ScanPlan,
  result: { attempted: Task[]; failed: ReadonlySet<Task>; stopped: boolean; pending: boolean },
) {
  for (const kind of result.attempted) {
    // Stopping can leave queued items or the conflict review unfinished.
    if (result.stopped && (result.pending || kind === 'submission' || kind === 'dreaming')) continue;
    const row = plan.history[kind]!;
    const failed = result.failed.has(kind);
    if (!failed) row.lastScan = status.lastPollAt = new Date().toISOString();
    if (plan.mode !== 'once' && status.tasks[kind])
      row.nextScan = finishSchedule(
        status.config.tasks[kind].schedule,
        status.intervals[kind],
        row.nextScan!,
        plan.started,
        Date.now(),
        plan.requested.has(kind),
        failed,
      );
  }
}

export function nextWake(tasks: Status['tasks'], history: History) {
  return Math.min(...kinds.filter((kind) => tasks[kind]).map((kind) => Date.parse(history[kind]!.nextScan!)));
}
