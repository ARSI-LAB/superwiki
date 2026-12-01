import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { locked, writeJson } from '@superwiki/core';
import { digest, readJson } from './runtime-files.js';
import { owner } from './worker-process.js';
import { launchMemberWorker, stopMemberWorker } from './member-process.js';
import { reviewReply } from './member-tasks.js';
import { dailySlot } from './config.js';
import {
  active,
  configAt,
  exists,
  memberPaths,
  optionsFor,
  repliesAt,
  taskProgress,
  tasks,
  workerPaths,
  type MemberPaths,
  type MemberOptions,
  type MemberConfig,
  type MemberTask as Task,
} from './member-state.js';

async function taskStatus(p: MemberPaths, task: Task) {
  const worker = workerPaths(p, task);
  const [progress, lock, requested, manualAt] = await Promise.all([
    taskProgress(p, task),
    owner(worker.lock),
    exists(worker.request),
    readJson<string>(worker.manualAt),
  ]);
  return { ...progress, lock, requested, manualAt };
}
async function snapshot(p: MemberPaths) {
  const [{ secret, ...config }, review, scan, replies] = await Promise.all([
    configAt(p),
    taskStatus(p, 'review'),
    taskStatus(p, 'scan'),
    repliesAt(p),
  ]);
  const workers = {
    review: active(config, 'review') && Boolean(review.lock),
    scan: active(config, 'scan') && Boolean(scan.lock),
  };
  const taskBusy = {
    review: Boolean(review.lock && (!workers.review || review.activity || review.requested)),
    scan: Boolean(scan.lock && (!workers.scan || scan.activity || scan.requested)),
  };
  return {
    config: { ...config, hasSecret: Boolean(secret) },
    workers,
    taskBusy,
    running: workers.review || workers.scan,
    progress: {
      reviewManualAt: review.manualAt,
      scanManualAt: scan.manualAt,
      lastReview: review.lastReview,
      nextReview: workers.review ? review.nextReview : undefined,
      result: review.result,
      lastScan: scan.lastScan,
      nextScan:
        workers.scan && config.bountyMode === 'daily'
          ? dailySlot(config.bountyTime, new Date(), true)
          : undefined,
      lastDelivery: scan.lastDelivery,
      activity: [review.lock && review.activity, scan.lock && scan.activity].filter(Boolean).join(' · '),
      error: [review.error, scan.error].filter(Boolean).join(' · '),
    },
    replies: Object.values(replies)
      .filter((r) => r.status === 'ready')
      .sort((a, b) => a.number - b.number),
  };
}
export async function memberStatus(project: string) {
  return snapshot(await memberPaths(project));
}
export async function memberReply(
  project: string,
  number: number,
  version: string,
  body: string,
  action: 'save' | 'send' | 'dismiss' | 'draft',
) {
  return reviewReply(await memberPaths(project), number, version, body, action);
}
function settings(config: MemberConfig, task: Task) {
  return task === 'review'
    ? [config.frequency, config.frequency === 'interval' ? config.reviewMinutes : config.time]
    : [config.bountyMode, config.bountyTime, config.pollMinutes, config.port, config.secret];
}
async function applyConfig(p: MemberPaths, old: MemberConfig, config: MemberConfig) {
  for (const task of tasks) {
    if (
      active(old, task) &&
      (!active(config, task) || digest(settings(old, task)) !== digest(settings(config, task)))
    )
      await stopMemberWorker(workerPaths(p, task));
    if (!active(config, task)) await rm(workerPaths(p, task).request, { force: true });
  }
  await writeJson(p.config, config);
  await startWorkers(p, config);
}
async function startWorkers(p: MemberPaths, config: MemberConfig) {
  for (const task of tasks) {
    if (!active(config, task)) continue;
    await rm(workerPaths(p, task).stop, { force: true });
    await launchMemberWorker(p, task);
  }
}
export async function configureMember(
  project: string,
  control: boolean | { task: Task; enabled: boolean } | undefined,
  patch: Partial<MemberOptions> = {},
) {
  const single = typeof control === 'object' && control !== null ? control : undefined;
  if (
    control !== undefined &&
    typeof control !== 'boolean' &&
    !(single && tasks.includes(single.task) && typeof single.enabled === 'boolean')
  )
    throw Error('请选择开启或关闭的助手任务。');
  const p = await memberPaths(project);
  return locked(join(p.root, 'settings.lock'), async () => {
    const old = await configAt(p);
    let enabled = typeof control === 'boolean' ? control : undefined;
    if (single) {
      // Starting one task from a paused assistant must leave its sibling off.
      if (single.task === 'review') {
        patch = { ...patch, reviewEnabled: single.enabled, bountyEnabled: active(old, 'scan') };
      } else {
        patch = { ...patch, bountyEnabled: single.enabled, reviewEnabled: active(old, 'review') };
      }
      enabled = single.enabled || undefined;
    }
    const config = optionsFor(old, patch);
    config.enabled = enabled ?? old.enabled;
    if (config.enabled && !config.reviewEnabled && !config.bountyEnabled) {
      if (enabled) throw Error('请先开启至少一项任务的自动化开关。');
      config.enabled = false;
    }
    const intervalChanged =
      config.frequency === 'interval' &&
      (old.frequency !== 'interval' || old.reviewMinutes !== config.reviewMinutes);
    const reviewStarted = active(config, 'review') && (!active(old, 'review') || intervalChanged);
    if (config.enabled && (!old.enabled || reviewStarted)) config.enabledAt = new Date().toISOString();
    if (
      active(config, 'scan') &&
      config.bountyMode === 'daily' &&
      (!active(old, 'scan') || old.bountyMode !== 'daily' || old.bountyTime !== config.bountyTime)
    )
      config.bountyEnabledAt = new Date().toISOString();
    if (config.enabled && !old.enabled) config.lastEnabledAt = config.enabledAt;
    try {
      await applyConfig(p, old, config);
    } catch (error) {
      await applyConfig(p, config, old);
      throw error;
    }
    return snapshot(p);
  });
}
export async function resumeMember(project: string) {
  const p = await memberPaths(project);
  return locked(join(p.root, 'settings.lock'), async () => {
    const config = await configAt(p);
    if (!config.enabled) return false;
    await startWorkers(p, config);
    return true;
  });
}
export async function requestMemberTask(project: string, task: Task) {
  if (!tasks.includes(task)) throw Error('未知助手任务。');
  const p = await memberPaths(project);
  await locked(join(p.root, 'settings.lock'), async () => {
    const config = await configAt(p);
    const worker = workerPaths(p, task);
    const resident = active(config, task);
    const request = worker.request;
    if (
      (await owner(worker.lock)) &&
      (!resident || (await taskProgress(p, task)).activity || (await exists(request)))
    )
      throw Error('该任务正在运行或已排队。');
    await rm(worker.stop, { force: true });
    if (resident) await writeFile(request, '', { mode: 0o600 });
    try {
      await launchMemberWorker(p, task, !resident);
    } catch (error) {
      if (resident) await rm(request, { force: true });
      throw error;
    }
    await writeJson(worker.manualAt, new Date().toISOString());
  });
}
