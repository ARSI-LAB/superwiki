import { reviewSkillStatus } from './review-skill.js';
import { stopRequested } from './curator-mailbox.js';
import { repoSlug } from '@superwiki/core';
import { kinds, byTask, readConfig, type Config, type Schedule } from './config.js';
import { readDreamReport } from './dreaming.js';
import { owner } from './worker-process.js';
import { paths, readJson, type Options, type Status } from './state.js';

export function pollInterval(opts: Options, schedule: Schedule) {
  if (schedule.mode === 'daily') return undefined;
  const interval = Number(opts.pollIntervalMs ?? schedule.intervalMinutes * 60_000);
  return Number.isSafeInteger(interval) && interval >= 100 ? interval : undefined;
}
export function scheduleStatus(
  tasks: Status['tasks'],
  config: Config,
  intervals: Status['intervals'],
  running: boolean,
) {
  const selected = kinds.filter((kind) => tasks[kind]);
  const first = selected[0];
  if (!first) return { activeMode: undefined, pollIntervalMs: undefined };
  const mode = config.tasks[first].schedule.mode;
  const commonMode = selected.every((kind) => config.tasks[kind].schedule.mode === mode)
    ? mode
    : ('mixed' as const);
  return {
    activeMode: running ? commonMode : undefined,
    pollIntervalMs:
      commonMode === 'poll' && selected.every((kind) => intervals[kind] === intervals[first])
        ? intervals[first]
        : undefined,
  };
}
export async function curatorStatus(repoInput: string, opts: Options): Promise<Status> {
  const status = await workerStatus(repoInput, opts);
  // Review evaluation outlives the scan that started it. Surface the terminal
  // result through the existing notice without copying process output to the UI.
  if (!status.lastError && (status.tasks.reviewSkill || status.history?.reviewSkill)) {
    const review = await reviewSkillStatus({ repo: status.repo, projectId: opts.projectId }).catch(
      () => null,
    );
    if (review?.job?.phase === 'failed' || (review?.job?.phase === 'ready' && review.job.error)) {
      const message =
        review.job.phase === 'failed' ? '检视 Skill 评测失败。' : '检视 Skill 提交失败，已保留候选。';
      status.lastError = message + '可运行 superwiki review-skill status --json 查看详情。';
    }
  }
  for (const kind of kinds) {
    const row = status.history?.[kind];
    if (!row) continue;
    const { schedule, enabled } = status.config.tasks[kind];
    if (
      !status.running ||
      !status.activeMode ||
      status.stopping ||
      !enabled ||
      row.dailyTime !== (schedule.mode === 'daily' ? schedule.time : undefined)
    )
      delete row.nextScan;
    delete row.dailyTime;
  }
  return status;
}

// Manual runs must preserve resident deadlines even when the worker is offline.
export async function workerStatus(repoInput: string, opts: Options): Promise<Status> {
  const repo = repoSlug(repoInput);
  const dir = paths(repo, opts);
  const [lock, snapshot, config] = await Promise.all([
    owner(dir.lock),
    readJson<Status>(dir.status),
    readConfig(dir.config),
  ]);
  const sameWorker =
    lock &&
    !lock.configuring &&
    !lock.once &&
    snapshot?.startedAt === lock.startedAt &&
    snapshot.pid === lock.pid;
  const status: Status = {
    repo,
    projectId: opts.projectId,
    tasks: byTask((kind) => config.tasks[kind].enabled),
    running: Boolean(lock && !lock.configuring && !lock.once),
    scanningOnce: lock?.once || undefined,
    history: snapshot?.history,
    lastEnabledAt: snapshot?.lastEnabledAt ?? snapshot?.startedAt,
    lastManualAt: snapshot?.lastManualAt,
    dreaming: await readDreamReport(dir.root),
    logFile: dir.log,
    config,
    intervals: byTask((kind) => pollInterval(opts, config.tasks[kind].schedule)),
    recent: (snapshot?.recent ?? []).filter(
      (r) => r.kind !== 'bounty' || ['unassigned', 'assigned', 'closed'].includes(r.status),
    ),
  };
  if (lock && !lock.configuring && !lock.once) {
    if (stopRequested(dir.root, lock.token) || !Object.values(status.tasks).some(Boolean))
      status.stopping = true;
    status.pid = lock.pid;
    status.startedAt = lock.startedAt;
    if (sameWorker) {
      status.intervals = snapshot.intervals ?? status.intervals;
      status.activeMode = snapshot.activeMode;
      status.pollIntervalMs = snapshot.pollIntervalMs;
    }
  } else {
    Object.assign(status, scheduleStatus(status.tasks, config, status.intervals, false));
  }
  if (snapshot?.lastPollAt) status.lastPollAt = snapshot.lastPollAt;
  if (snapshot?.lastError) {
    status.lastError = snapshot.lastError;
    status.failedTasks = snapshot.failedTasks;
  }
  return status;
}
