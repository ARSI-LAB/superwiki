import { startSchedule, planScans, finishScans, nextWake } from './schedule.js';
import { createCuratorScanner } from './curator-scan.js';
import { listenForCommands, stopRequested } from './curator-mailbox.js';
import { repoSlug } from '@superwiki/core';
import { kinds, byTask, readConfig } from './config.js';
import { controlCurator, residentSince } from './curator-control.js';
import { curatorStatus, workerStatus, pollInterval, scheduleStatus } from './curator-status.js';
import { acquire } from './worker-process.js';
import { ensureState, storeJson, type Options, type Status, type Task } from './state.js';

export async function runCurator(repoInput: string, opts: Options): Promise<Status> {
  const repo = repoSlug(repoInput);
  const dir = await ensureState(repo, opts);
  const enabledSince = !opts.once && (await residentSince(dir));
  const lease = await acquire(dir.lock, opts.once ? 'once' : 'resident');
  if (!lease) {
    if (opts.once) await controlCurator(repo, 'scan', opts);
    return curatorStatus(repo, opts);
  }
  let wake: (() => void) | undefined;
  let scanRequested = true;
  const discovery = new AbortController();
  const { signal } = discovery;
  const scan = createCuratorScanner(repo, dir, opts, () => wake?.());
  function stop() {
    discovery.abort();
    wake?.();
  }
  const stopSignals = ['SIGTERM', 'SIGINT'] as const;
  for (const name of stopSignals) process.on(name, stop);
  let closeMailbox: (() => Promise<void>) | undefined;
  let mailboxError: Error | undefined;
  try {
    const manual = new Set<Task>();
    const status = await workerStatus(repo, opts);
    let previous = byTask(() => false);

    if (opts.once) {
      status.lastManualAt = new Date().toISOString();
      for (const kind of kinds) if (opts.kind ? opts.kind === kind : status.tasks[kind]) manual.add(kind);
    } else {
      if (!Object.values(status.tasks).some(Boolean)) throw Error('请先选择至少一项团队任务');
      status.lastEnabledAt = enabledSince || lease.startedAt;
      closeMailbox = await listenForCommands(
        dir.root,
        lease.token,
        (command) => {
          if (command === 'stop') return stop();
          if (command === 'refresh') scanRequested = true;
          else {
            status.lastManualAt = new Date().toISOString();
            if (command === 'scan') {
              for (const kind of kinds) if (status.tasks[kind]) manual.add(kind);
            } else manual.add(command);
          }
          wake?.();
        },
        (error) => {
          mailboxError = error;
          stop();
        },
      );
      await storeJson(dir.resident, { since: status.lastEnabledAt });
      delete status.lastError;
      delete status.failedTasks;
    }
    let firstPass = true;
    do {
      scanRequested = false;
      const config = await readConfig(dir.config);
      const intervals = byTask((kind) => pollInterval(opts, config.tasks[kind].schedule));
      for (const kind of kinds) {
        const old = status.config.tasks[kind].schedule;
        const next = config.tasks[kind].schedule;
        if (
          previous[kind] &&
          (intervals[kind] !== status.intervals[kind] ||
            (next.mode === 'daily' && (old.mode !== 'daily' || old.time !== next.time)))
        ) {
          // Reschedule an active task without triggering an extra initial poll.
          const row = status.history![kind]!;
          Object.assign(row, startSchedule(next, intervals[kind], Date.now()));
        }
      }
      status.intervals = intervals;
      status.config = config;
      const enabled = byTask((kind) => config.tasks[kind].enabled);
      status.tasks = enabled;
      if (!opts.once) Object.assign(status, scheduleStatus(enabled, config, status.intervals, true));
      const requested = new Set(manual);
      manual.clear();
      const plan = planScans(
        status,
        previous,
        requested,
        Date.now(),
        opts.once ? 'once' : firstPass && enabledSince ? 'resume' : 'resident',
      );
      if (!opts.once && (firstPass || plan.starting.size)) await storeJson(dir.status, status);
      firstPass = false;
      if (!Object.values(enabled).some(Boolean) && !requested.size) {
        if (!opts.once) {
          await storeJson(dir.resident, false);
          await storeJson(dir.status, status);
        }
        break;
      }
      const result = await scan(status, plan, signal);
      finishScans(status, plan, result);
      previous = enabled;

      const { errors, attempted } = result;
      if (errors.length) {
        status.failedTasks = [...result.failed];
        status.lastError = [...new Set(errors)].join('\n').slice(0, 4000);
        if (!opts.once) console.error(new Date().toISOString(), status.lastError);
      } else if (!signal.aborted && attempted.length) {
        delete status.lastError;
        delete status.failedTasks;
      }
      await storeJson(dir.status, status);
      if (opts.once || signal.aborted) break;
      if (!result.pending && !manual.size && !scanRequested)
        await new Promise<void>((resolve) => {
          const deadline = Math.min(result.conflictDeadline, nextWake(enabled, plan.history));
          const timer = Number.isFinite(deadline)
            ? setTimeout(resolve, Math.min(60_000, Math.max(5, deadline - Date.now())))
            : undefined;
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      wake = undefined;
    } while (!signal.aborted);
    if (mailboxError) throw mailboxError;
  } catch (error) {
    const status = await workerStatus(repo, opts);
    status.lastError = (error as Error).message;
    delete status.failedTasks;
    await storeJson(dir.status, status);
    throw error;
  } finally {
    for (const name of stopSignals) process.off(name, stop);
    // A stop can arrive while startup is still writing the resident marker.
    // Only an explicit command cancels automatic recovery after a process exit.
    const explicitStop = closeMailbox && stopRequested(dir.root, lease.token);
    try {
      await closeMailbox?.();
      if (explicitStop) await storeJson(dir.resident, false);
    } finally {
      await lease.release();
    }
  }
  return curatorStatus(repo, opts);
}
