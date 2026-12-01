import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { findBinding, git, locked, writeJson } from '@superwiki/core';
import { acquire, type WorkerLease } from './worker-process.js';
import { digest } from './runtime-files.js';
import { webhook } from './webhook.js';
import { collectExperience, sharePending, scanBounties } from './member-tasks.js';
import { dailySlot } from './config.js';
import { launchMemberWorker } from './member-process.js';
import {
  memberPaths,
  configAt,
  reviewSlot,
  active,
  exists,
  workerPaths,
  taskProgress,
  tasks,
  type MemberTask as Task,
  type MemberPaths,
  type MemberConfig,
} from './member-state.js';

async function experienceInput(p: MemberPaths) {
  const dir = p.project.projectDir;
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const dirty = await git(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']);
  const files = dirty
    .split('\0')
    .filter(Boolean)
    .map((line) => join(dir, line.slice(3)));
  for (const root of ['memories', 'memories_v2'])
    for (const name of ['MEMORY.md', 'memory_summary.md', 'rollout_summaries'])
      files.push(join(home, root, name));
  // A changed tracked file can remain " M" through many edits.
  const stamps = [];
  for (const file of files) {
    const info = await stat(file).catch(() => undefined);
    stamps.push([file, info?.mtimeMs, info?.size]);
  }
  return digest([await git(dir, ['rev-parse', '--verify', 'HEAD']).catch(() => ''), dirty, stamps]);
}
export async function runMember(project: string, task: Task, once = false) {
  const p = await memberPaths(project);
  const config = await configAt(p);
  if (!tasks.includes(task) || (!once && !active(config, task))) return;
  const lease = await acquire(workerPaths(p, task).lock, once ? 'once' : 'resident');
  if (!lease) return;
  try {
    await runOwnedMember(p, task, config, lease, once);
  } finally {
    await lease.release();
  }
  if (once)
    await locked(join(p.root, 'settings.lock'), async () => {
      if (active(await configAt(p), task)) await launchMemberWorker(p, task);
    });
}

async function runOwnedMember(
  p: MemberPaths,
  task: Task,
  config: MemberConfig,
  lease: WorkerLease,
  once: boolean,
) {
  const worker = workerPaths(p, task);
  async function verifyBinding() {
    const bound = await findBinding(p.project.projectDir);
    if (bound?.repo !== p.project.repo || bound.memberLogin !== config.login)
      throw Error('项目绑定已变化，请重新开启助手。');
  }
  const progress = await taskProgress(p, task);
  const controller = new AbortController();
  const stopWorker = () => controller.abort();
  const monitor = setInterval(() => {
    void exists(worker.stop)
      .then((found) => {
        if (found) stopWorker();
      })
      .catch(stopWorker);
  }, 250);
  process.once('SIGTERM', stopWorker);
  process.once('SIGINT', stopWorker);
  let bountyLease: WorkerLease | undefined;
  let server: ReturnType<typeof webhook> | undefined;
  const persist = () => writeJson(worker.progress, progress);
  let saved = '';
  let fullScan = config.bountyMode === 'poll' || config.bountyMode === 'webhook';
  let retryAt = 0;
  const pending = new Set<number>();
  try {
    if (!once && task === 'scan') {
      bountyLease = await acquire(p.bountyLock);
      if (!bountyLease)
        throw Error('本机已有另一个检出在自动跟进分派给你的团队提问。请先关闭另一检出的「自动跟进提问」。');
    }
    if (!once && task === 'scan' && config.bountyMode === 'webhook') {
      server = webhook(
        p.project.repo,
        config.secret!,
        (kind, number) => {
          if (kind === 'bounty') pending.add(number);
        },
        async (delivery) => {
          progress.lastDelivery = delivery.at;
        },
      );
      await new Promise<void>((ok, fail) => {
        server!.once('error', fail);
        server!.listen(config.port, '127.0.0.1', ok);
      });
    }
    await writeJson(worker.ready, lease.token);
    progress.error = undefined;
    while (!controller.signal.aborted) {
      const now = new Date();
      const requestFile = worker.request;
      const manual = once || (await exists(requestFile));
      try {
        if (task === 'review') {
          const slot = reviewSlot(config, now);
          progress.nextReview = once ? undefined : reviewSlot(config, now, true);
          const due = slot && slot > (progress.lastReview ?? '') && slot >= config.enabledAt;
          if (manual || (due && now.getTime() >= retryAt)) {
            progress.activity = '正在整理项目经验';
            await persist();
            await rm(requestFile, { force: true });
            await verifyBinding();
            const input = await experienceInput(p);
            const count =
              !manual && input === progress.input
                ? 0
                : await collectExperience(p, progress.lastReview ?? config.since, controller.signal);
            const sharing = await sharePending(p, controller.signal);
            progress.input = input;
            progress.lastReview = now.toISOString();
            progress.result = count ? '已准备 ' + count + ' 份经验草稿' : '没有新的可分享经验';
            if (sharing) progress.result += ' · ' + sharing;
            progress.error = undefined;
          }
        } else {
          const polling =
            config.bountyMode === 'poll' &&
            now.getTime() - Date.parse(progress.lastScan ?? '1970-01-01') >= config.pollMinutes * 60000;
          const slot = config.bountyMode === 'daily' && dailySlot(config.bountyTime, now);
          const dailyDue =
            slot && slot >= (config.bountyEnabledAt ?? config.enabledAt) && slot > (progress.lastScan ?? '');
          if (manual || ((fullScan || dailyDue || polling || pending.size) && now.getTime() >= retryAt)) {
            const numbers = manual || fullScan || dailyDue || polling ? undefined : [...pending];
            pending.clear();
            progress.activity = '正在检查分派给我的团队提问';
            await persist();
            await rm(requestFile, { force: true });
            await verifyBinding();
            await scanBounties(p, numbers, controller.signal);
            progress.lastScan = now.toISOString();
            progress.error = undefined;
            fullScan = false;
          }
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          progress.error = String(e);
          retryAt = Date.now() + (task === 'review' ? 5 : 1) * 60_000;
          if (task === 'scan' && config.bountyMode !== 'daily') fullScan = true;
        }
      }
      progress.activity = undefined;
      const data = digest(progress);
      if (data !== saved) {
        await persist();
        saved = data;
      }
      if (once) break;
      await wait(1000);
    }
  } catch (e) {
    progress.error = String(e);
    throw e;
  } finally {
    clearInterval(monitor);
    process.off('SIGTERM', stopWorker);
    process.off('SIGINT', stopWorker);
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    progress.activity = undefined;
    try {
      await persist();
    } finally {
      await bountyLease?.release();
    }
  }
}
