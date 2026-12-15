import { planScans, finishSchedule, nextWake } from './schedule.js';
import { join } from 'node:path';
import { reviewExperienceConflicts } from './experience-conflicts.js';
import { listenForCommands } from './curator-mailbox.js';
import { repoSlug } from '@superwiki/core';
import { kinds, byTask, readConfig } from './config.js';
import { controlCurator, residentSince } from './curator-control.js';
import { curatorStatus, workerStatus, scheduleStatus } from './curator-status.js';
import { acquire } from './worker-process.js';
import { ensureState, readJson, storeJson, type Options, type Status, type Task } from './state.js';
import { makeHost } from './github.js';
import { generateReviewSkill, reviewSkillStatus } from './review-skill.js';
import { dream } from './dreaming.js';
import { createItemQueue } from './item-queue.js';

export async function runCurator(repoInput: string, opts: Options): Promise<Status> {
  const repo = repoSlug(repoInput);
  const dir = await ensureState(repo, opts);
  const enabledSince = !opts.once && (await residentSince(dir));
  const lease = await acquire(dir.lock, opts.once ? 'once' : 'resident');
  if (!lease) {
    if (opts.once) await controlCurator(repo, 'scan', opts);
    return curatorStatus(repo, opts);
  }
  const host = makeHost(repo, opts.projectId);
  let wake: (() => void) | undefined,
    stopped = false,
    scanRequested = true;
  const discovery = new AbortController();
  const items = createItemQueue(repo, dir, opts, host, () => wake?.());
  function stop() {
    stopped = true;
    discovery.abort();
    wake?.();
  }
  const stopSignals = ['SIGTERM', 'SIGINT'] as const;
  for (const signal of stopSignals) process.on(signal, stop);
  let closeMailbox: (() => Promise<void>) | undefined;
  let mailboxError: Error | undefined;
  try {
    const manual = new Set<Task>();
    const status = await workerStatus(repo, opts);
    let previous = byTask(() => false);
    const history = (status.history ??= {});

    if (opts.once) {
      status.lastManualAt = new Date().toISOString();
      for (const kind of kinds) if (opts.kind ? opts.kind === kind : status.tasks[kind]) manual.add(kind);
    }
    if (!opts.once) {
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
    }
    let firstPass = true;
    let nextConflictCheck = 0;
    do {
      const errors: string[] = [];
      scanRequested = false;
      const config = await readConfig(dir.config);
      status.config = config;
      const enabled = byTask((kind) => config.tasks[kind].enabled);
      status.tasks = enabled;
      if (!opts.once) Object.assign(status, scheduleStatus(enabled, config, status.intervals, true));
      const requested = new Set(manual);
      manual.clear();
      const now = Date.now();
      const { starting, due: tasks } = planScans(
        status,
        history,
        previous,
        requested,
        now,
        opts.once ? 'once' : firstPass && enabledSince ? 'resume' : 'resident',
      );
      if (!opts.once && (firstPass || starting.size)) await storeJson(dir.status, status);
      firstPass = false;
      if (!Object.values(enabled).some(Boolean) && !requested.size) {
        if (!opts.once) {
          await storeJson(dir.resident, false);
          await storeJson(dir.status, status);
        }
        break;
      }
      const failed = new Set<Task>();
      const attempted: Task[] = [];
      for (const kind of tasks) {
        if (stopped) break;
        attempted.push(kind);
        const row = (history[kind] ??= {});
        row.lastRun = new Date().toISOString();
        if (requested.has(kind)) row.lastManual = status.lastManualAt;
        try {
          if (kind === 'dreaming') {
            status.dreaming = await dream(repo, opts.projectId, dir.root, host, requested.has(kind));
          } else if (kind === 'reviewSkill') {
            const review = await reviewSkillStatus({ repo, projectId: opts.projectId });
            if (review.job?.phase !== 'running' && review.job?.phase !== 'publishing') {
              await generateReviewSkill(
                { repo, projectId: opts.projectId },
                opts.stateDir,
                requested.has(kind),
              );
            }
          } else {
            await items.scan(kind, requested.has(kind), starting.has(kind), discovery.signal);
          }
        } catch (error) {
          const failure = error as Error;
          if (stopped && (failure.name === 'AbortError' || (failure.cause as Error)?.name === 'AbortError')) {
            failed.add(kind);
            break;
          }
          failed.add(kind);
          errors.push(failure.message);
        }
      }
      const hadItems = items.pending;
      const itemErrors = await items.drain(status, () => stopped);
      const pendingConflicts = (
        await readJson<{ open?: boolean }>(join(dir.root, 'experience-conflicts.json'))
      )?.open;
      const checkConflicts =
        attempted.includes('dreaming') ||
        (pendingConflicts && (hadItems || (!opts.once && now >= nextConflictCheck))) ||
        attempted.includes('submission');
      if (!stopped && checkConflicts) {
        nextConflictCheck = Date.now() + 60_000;
        try {
          const results = await reviewExperienceConflicts(repo, { ...opts, signal: discovery.signal });
          for (const result of results)
            if (result.status === 'failed') {
              failed.add('submission');
              errors.push(result.url + ' ' + result.error);
            }
        } catch (error) {
          failed.add('submission');
          errors.push((error as Error).message);
        }
      }
      for (const error of itemErrors) {
        failed.add(error.kind);
        errors.push(error.message);
      }
      for (const kind of attempted) {
        if (stopped && (items.pending || kind === 'submission' || kind === 'dreaming')) continue;
        if (!failed.has(kind)) history[kind]!.lastScan = status.lastPollAt = new Date().toISOString();
        if (!opts.once && enabled[kind]) {
          const row = history[kind]!;
          row.nextScan = finishSchedule(
            config.tasks[kind].schedule,
            status.intervals[kind],
            row.nextScan!,
            now,
            Date.now(),
            requested.has(kind),
            failed.has(kind),
          );
        }
      }
      previous = enabled;

      if (errors.length) {
        status.lastError = [...new Set(errors)].join('\n').slice(0, 4000);
        if (!opts.once) console.error(new Date().toISOString(), status.lastError);
      } else if (!stopped && attempted.length) delete status.lastError;
      await storeJson(dir.status, status);
      if (opts.once || stopped) break;
      if (!items.pending && !manual.size && !scanRequested && !stopped)
        await new Promise<void>((resolve) => {
          const deadline = Math.min(
            pendingConflicts ? nextConflictCheck : Infinity,
            nextWake(enabled, history),
          );
          const timer = Number.isFinite(deadline)
            ? setTimeout(resolve, Math.min(60_000, Math.max(5, deadline - Date.now())))
            : undefined;
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      wake = undefined;
    } while (!stopped);
    if (mailboxError) throw mailboxError;
  } catch (error) {
    const status = await workerStatus(repo, opts);
    status.lastError = (error as Error).message;
    await storeJson(dir.status, status);
    throw error;
  } finally {
    for (const signal of stopSignals) process.off(signal, stop);
    try {
      await closeMailbox?.();
    } finally {
      await lease.release();
    }
  }
  return curatorStatus(repo, opts);
}
