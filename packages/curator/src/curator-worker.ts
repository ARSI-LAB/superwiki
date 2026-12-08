import { join } from 'node:path';
import { reviewExperienceConflicts } from './experience-conflicts.js';
import { listenForCommands } from './curator-mailbox.js';
import { repoSlug, conflictIssues } from '@superwiki/core';
import { dailySlot, kinds, taskSelection, readConfig, scheduleFor } from './config.js';
import { controlCurator, residentSince } from './curator-control.js';
import { curatorStatus, pollInterval, scheduleStatus } from './curator-status.js';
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
  const items = createItemQueue(repo, dir, opts, host, () => wake?.());
  function stop() {
    stopped = true;
    wake?.();
  }
  const stopSignals = ['SIGTERM', 'SIGINT'] as const;
  for (const signal of stopSignals) process.on(signal, stop);
  let closeMailbox: (() => Promise<void>) | undefined;
  let mailboxError: Error | undefined;
  try {
    const config = await readConfig(dir.config);
    const intervalFor = (kind: Task) => pollInterval(opts, scheduleFor(config, kind));
    const nextAt = (kind: Task) => {
      const schedule = scheduleFor(config, kind);
      if (schedule.mode === 'daily') return Date.parse(dailySlot(schedule.time, new Date(), true));
      const interval = intervalFor(kind);
      if (!interval) throw Error('轮询间隔至少为 100 毫秒');
      return Date.now() + interval;
    };
    const next = {
      submission: nextAt('submission'),
      bounty: nextAt('bounty'),
      dreaming: nextAt('dreaming'),
      reviewSkill: nextAt('reviewSkill'),
    };
    const manual = new Set<Task>();
    const status = await curatorStatus(repo, opts);
    let previous = { submission: false, bounty: false, reviewSkill: false, dreaming: false };
    const history = (status.history ??= {});
    const prior = enabledSince ? await readJson<Status>(dir.status) : undefined;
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
      Object.assign(status, scheduleStatus(status.tasks, config, status.intervals, true));
      await storeJson(dir.resident, status.lastEnabledAt);
      delete status.lastError;
      await storeJson(dir.status, status);
    }
    let firstPass = true;
    let nextConflictCheck = 0;
    do {
      const errors: string[] = [];
      scanRequested = false;
      const enabled = await taskSelection(dir.root);
      status.tasks = enabled;
      if (!opts.once) Object.assign(status, scheduleStatus(enabled, config, status.intervals, true));
      const requested = new Set(manual);
      manual.clear();
      const now = Date.now();
      const starting = (kind: Task) => enabled[kind] && !previous[kind];
      if (!opts.once) {
        for (const kind of kinds) {
          const row = (history[kind] ??= {});
          if (!enabled[kind]) {
            delete row.nextScan;
            delete row.dailyTime;
          } else if (starting(kind)) {
            const schedule = scheduleFor(config, kind);
            const oldTime =
              row.dailyTime ?? (prior?.schedules?.[kind]?.mode === 'daily' && prior.schedules[kind].time);
            const saved = firstPass && enabledSince && oldTime === schedule.time && row.nextScan;
            next[kind] =
              schedule.mode === 'daily' && saved && Number.isFinite(Date.parse(saved))
                ? Date.parse(saved)
                : nextAt(kind);
            row.dailyTime = schedule.mode === 'daily' ? schedule.time : undefined;
            row.nextScan = Number.isFinite(next[kind]) ? new Date(next[kind]).toISOString() : undefined;
          }
        }
        if (firstPass || kinds.some(starting)) await storeJson(dir.status, status);
      }
      firstPass = false;
      const tasks = kinds.filter(
        (kind) =>
          requested.has(kind) ||
          (enabled[kind] &&
            !opts.once &&
            ((starting(kind) && scheduleFor(config, kind).mode === 'poll') || now >= next[kind])),
      );
      if (!Object.values(enabled).some(Boolean) && !requested.size) {
        if (!opts.once) {
          await storeJson(dir.resident, false);
          await storeJson(dir.status, status);
        }
        break;
      }
      const failed = new Set<Task>();
      for (const kind of tasks) {
        const row = (history[kind] ??= {});
        row.lastRun = new Date().toISOString();
        if (requested.has(kind)) row.lastManual = status.lastManualAt;
        try {
          if (kind === 'dreaming') {
            status.dreaming = await dream(repo, opts.projectId, dir.root, host, requested.has(kind));
          } else if (kind === 'reviewSkill') {
            const review = await reviewSkillStatus({ repo, projectId: opts.projectId });
            if (review.job?.phase !== 'running' && review.job?.phase !== 'publishing') {
              await generateReviewSkill({ repo, projectId: opts.projectId }, opts.stateDir);
            }
          } else {
            await items.scan(kind, requested.has(kind), starting(kind));
          }
        } catch (error) {
          failed.add(kind);
          errors.push((error as Error).message);
        }
      }
      const hadItems = items.pending;
      const itemErrors = await items.drain(status, () => stopped);
      const pendingConflicts = (
        await readJson<{ open?: boolean }>(join(dir.root, 'experience-conflicts.json'))
      )?.open;
      if (
        tasks.includes('dreaming') ||
        (pendingConflicts && (hadItems || (!opts.once && now >= nextConflictCheck))) ||
        tasks.includes('submission')
      ) {
        nextConflictCheck = Date.now() + 60_000;
        try {
          if (
            pendingConflicts ||
            tasks.includes('dreaming') ||
            (await conflictIssues(repo, opts.projectId, 'open')).length
          )
            await reviewExperienceConflicts(repo, opts);
        } catch (error) {
          failed.add('submission');
          errors.push((error as Error).message);
        }
      }
      for (const error of itemErrors) {
        failed.add(error.kind);
        errors.push(error.message);
      }
      for (const kind of tasks) {
        if (stopped && items.pending) continue;
        if (!failed.has(kind)) history[kind]!.lastScan = status.lastPollAt = new Date().toISOString();
        if (!requested.has(kind) || next[kind] <= now) {
          next[kind] =
            failed.has(kind) && scheduleFor(config, kind).mode === 'daily'
              ? Date.now() + 60_000
              : nextAt(kind);
        }
      }
      if (!opts.once)
        for (const kind of kinds) {
          const row = (history[kind] ??= {});
          row.nextScan =
            enabled[kind] && Number.isFinite(next[kind]) ? new Date(next[kind]).toISOString() : undefined;
        }
      previous = enabled;

      if (errors.length) {
        status.lastError = [...new Set(errors)].join('\n').slice(0, 4000);
        if (!opts.once) console.error(new Date().toISOString(), status.lastError);
      } else if (tasks.length) delete status.lastError;
      await storeJson(dir.status, status);
      if (opts.once || stopped) break;
      if (!items.pending && !manual.size && !scanRequested && !stopped)
        await new Promise<void>((resolve) => {
          const deadline = Math.min(
            pendingConflicts ? nextConflictCheck : Infinity,
            ...kinds.filter((kind) => enabled[kind]).map((kind) => next[kind]),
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
    const status = await curatorStatus(repo, opts);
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
