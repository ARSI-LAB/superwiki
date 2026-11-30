import { spawn } from 'node:child_process';
import { mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { findBinding, git, locked, writeJson } from '@superwiki/core';
import { acquire, digest, owner, readJson } from './state.js';
import { webhook } from './webhook.js';
import { collectExperience, sharePending, scanBounties, reviewReply } from './member-tasks.js';
import {
  memberPaths,
  configAt,
  optionsFor,
  dailySlot,
  reviewSlot,
  repliesAt,
  type MemberProgress,
  type MemberPaths,
  type MemberOptions,
  type MemberConfig,
} from './member-state.js';

export type { MemberOptions } from './member-state.js';
type Task = 'review' | 'scan';
const tasks: Task[] = ['review', 'scan'];

function workerPaths(p: MemberPaths, task: Task) {
  const root = join(p.root, 'worker-' + task);
  return { root, lock: join(root, 'process.lock'), progress: join(root, 'progress.json') };
}
type WorkerPaths = ReturnType<typeof workerPaths>;
function active(config: MemberConfig, task: Task) {
  return config.enabled && (task === 'review' ? config.reviewEnabled : config.bountyEnabled);
}
type Progress = MemberProgress & { input?: string };
async function taskProgress(p: MemberPaths, task: Task): Promise<Progress> {
  return (await readJson<Progress>(workerPaths(p, task).progress)) ?? {};
}
async function taskStatus(p: MemberPaths, task: Task) {
  const [progress, lock, requested, manualAt] = await Promise.all([
    taskProgress(p, task),
    owner(workerPaths(p, task).lock),
    exists(join(p.root, task)),
    readJson<string>(join(p.root, task + '-manual.json')),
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
async function launch(member: MemberPaths, task: Task, once = false) {
  const p = workerPaths(member, task);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  if (await owner(p.lock)) return;
  const readyFile = join(p.root, 'ready.json');
  const previousReady = await readJson<string>(readyFile);
  const log = await open(join(member.root, 'assistant.log'), 'a', 0o600);
  const entry = process.env.SUPERWIKI_CURATOR_ENTRY ?? fileURLToPath(new URL('./run.js', import.meta.url));
  try {
    const child = spawn(
      process.execPath,
      [
        entry,
        '--member-project',
        member.project.projectDir,
        '--member-task',
        task,
        ...(once ? ['--once'] : []),
      ],
      {
        detached: true,
        windowsHide: true,
        stdio: ['ignore', log.fd, log.fd],
        env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
      },
    );
    let error: Error | undefined;
    child.once('error', (e) => {
      error = e;
    });
    child.unref();
    for (let i = 0; i < 100; i++) {
      if (error) throw error;
      const ready = await readJson<string>(readyFile);
      if (ready && ready !== previousReady) return;
      if (child.exitCode !== null) break;
      await wait(80);
    }
    throw Error(
      (await readJson<MemberProgress>(p.progress))?.error ||
        '助手无法启动，请查看 ' + join(member.root, 'assistant.log'),
    );
  } finally {
    await log.close();
  }
}

async function stop(p: WorkerPaths) {
  if (!(await owner(p.lock))) return;
  // Workers check this flag even while a Codex task is in progress.
  await writeFile(join(p.root, 'stop'), '', { mode: 0o600 });
  for (let i = 0; i < 120 && (await owner(p.lock)); i++) await wait(100);
  if (await owner(p.lock)) throw Error('助手正在停止，请稍后重试。');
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
      await stop(workerPaths(p, task));
    if (!active(config, task)) await rm(join(p.root, task), { force: true });
  }
  await writeJson(p.config, config);
  await startWorkers(p, config);
}
async function startWorkers(p: MemberPaths, config: MemberConfig) {
  for (const task of tasks) {
    if (!active(config, task)) continue;
    await rm(join(workerPaths(p, task).root, 'stop'), { force: true });
    await launch(p, task);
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
    const request = join(p.root, task);
    if (
      (await owner(worker.lock)) &&
      (!resident || (await taskProgress(p, task)).activity || (await exists(request)))
    )
      throw Error('该任务正在运行或已排队。');
    await rm(join(worker.root, 'stop'), { force: true });
    if (resident) await writeFile(request, '', { mode: 0o600 });
    try {
      await launch(p, task, !resident);
    } catch (error) {
      if (resident) await rm(request, { force: true });
      throw error;
    }
    await writeJson(join(p.root, task + '-manual.json'), new Date().toISOString());
  });
}
async function exists(file: string) {
  return stat(file).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    },
  );
}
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
  const worker = workerPaths(p, task);
  async function verifyBinding() {
    const bound = await findBinding(project);
    if (bound?.repo !== p.project.repo || bound.memberLogin !== config.login)
      throw Error('项目绑定已变化，请重新开启助手。');
  }
  const progress = await taskProgress(p, task);
  const release = await acquire(worker.lock);
  if (!release) return;
  const controller = new AbortController();
  const stopWorker = () => controller.abort();
  const monitor = setInterval(() => {
    void exists(join(worker.root, 'stop'))
      .then((found) => {
        if (found) stopWorker();
      })
      .catch(stopWorker);
  }, 250);
  process.once('SIGTERM', stopWorker);
  process.once('SIGINT', stopWorker);
  let releaseBounties: (() => Promise<void>) | undefined;
  let server: ReturnType<typeof webhook> | undefined;
  const persist = () => writeJson(worker.progress, progress);
  let saved = '';
  let fullScan = config.bountyMode === 'poll' || config.bountyMode === 'webhook';
  let retryAt = 0;
  const pending = new Set<number>();
  try {
    if (!once && task === 'scan') {
      releaseBounties = await acquire(p.bountyLock);
      if (!releaseBounties)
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
    await writeJson(join(worker.root, 'ready.json'), (await owner(worker.lock))!.token);
    progress.error = undefined;
    while (!controller.signal.aborted) {
      const now = new Date();
      const requestFile = join(p.root, task);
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
      try {
        await releaseBounties?.();
      } finally {
        await release();
      }
    }
  }
  if (once)
    await locked(join(p.root, 'settings.lock'), async () => {
      if (active(await configAt(p), task)) await launch(p, task);
    });
}
