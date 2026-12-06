import { stopRequested } from './curator-mailbox.js';
import { repoSlug } from '@superwiki/core';
import { kinds, taskSelection, publicConfig, readConfig, scheduleFor, type Config } from './config.js';
import { readDreamReport } from './dreaming.js';
import { owner } from './worker-process.js';
import { paths, readJson, type Delivery, type Options, type Status } from './state.js';

export function pollInterval(opts: Options, config: Pick<Config, 'intervalMinutes'>) {
  const interval = Number(
    opts.pollIntervalMs ??
      (config.intervalMinutes === undefined
        ? (process.env.SUPERWIKI_CURATOR_INTERVAL_MS ?? 3 * 60_000)
        : config.intervalMinutes * 60_000),
  );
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
  const mode = scheduleFor(config, first).mode;
  const commonMode = selected.every((kind) => scheduleFor(config, kind).mode === mode)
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
  const repo = repoSlug(repoInput);
  const dir = paths(repo, opts);
  const [lock, snapshot, config, receipt] = await Promise.all([
    owner(dir.lock),
    readJson<Status>(dir.status),
    readConfig(dir.config),
    readJson<{ startedAt: string; delivery: Delivery }>(dir.delivery),
  ]);
  const sameWorker =
    lock &&
    !lock.configuring &&
    !lock.once &&
    snapshot?.startedAt === lock.startedAt &&
    snapshot.pid === lock.pid;
  const currentConfig = (sameWorker && snapshot.config) || publicConfig(config);
  const schedules = {
    submission: scheduleFor(currentConfig, 'submission'),
    bounty: scheduleFor(currentConfig, 'bounty'),
    dreaming: scheduleFor(currentConfig, 'dreaming'),
    reviewSkill: scheduleFor(currentConfig, 'reviewSkill'),
  };
  const status: Status = {
    repo,
    projectId: opts.projectId,
    tasks: await taskSelection(dir.root),
    running: Boolean(lock && !lock.configuring && !lock.once),
    scanningOnce: lock?.once || undefined,
    history: snapshot?.history,
    lastEnabledAt: snapshot?.lastEnabledAt ?? snapshot?.startedAt,
    lastManualAt: snapshot?.lastManualAt,
    dreaming: await readDreamReport(dir.root),
    logFile: dir.log,
    config: currentConfig,
    schedules,
    intervals: {
      submission: pollInterval(opts, schedules.submission),
      bounty: pollInterval(opts, schedules.bounty),
      dreaming: pollInterval(opts, schedules.dreaming),
      reviewSkill: pollInterval(opts, schedules.reviewSkill),
    },
    recent: (snapshot?.recent ?? []).filter(
      (r) => r.kind !== 'bounty' || ['unassigned', 'assigned', 'closed'].includes(r.status),
    ),
  };
  if (lock && !lock.configuring && !lock.once) {
    if (stopRequested(dir.root, lock.token)) status.stopping = true;
    status.pid = lock.pid;
    status.startedAt = lock.startedAt;
    if (sameWorker) {
      status.intervals = snapshot.intervals ?? status.intervals;
      status.activeMode = snapshot.activeMode;
      status.pollIntervalMs = snapshot.pollIntervalMs;
      status.listenPort = snapshot.listenPort;
      if (status.listenPort && receipt?.startedAt === lock.startedAt) status.delivery = receipt.delivery;
    }
  } else {
    Object.assign(status, scheduleStatus(status.tasks, config, status.intervals, false));
  }
  if (snapshot?.lastPollAt) status.lastPollAt = snapshot.lastPollAt;
  if (snapshot?.lastError) status.lastError = snapshot.lastError;
  return status;
}
