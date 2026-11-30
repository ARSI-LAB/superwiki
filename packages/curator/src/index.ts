export { codexCommand } from './agent.js';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, open, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, watch, unlinkSync, type FSWatcher } from 'node:fs';
import { dailySlot } from './member-state.js';
import {
  kinds,
  scheduleFor,
  publicConfig,
  readConfig,
  saveConfig,
  validateWebhook,
  type Config,
} from './config.js';
import { spawn } from 'node:child_process';
import { binding, repoSlug } from '@superwiki/core';
import { dream, readDreamReport } from './dreaming.js';
import { processItem } from './process-item.js';
import {
  acquire,
  digest,
  ensureState,
  owner,
  paths,
  readJson,
  storeJson,
  type Delivery,
  type Kind,
  type Task,
  type Options,
  type Result,
  type Status,
} from './state.js';
import { makeHost } from './github.js';
import {
  rememberReviewProject,
  knownReviewTarget,
  generateReviewSkill,
  reviewSkillStatus,
} from './review-skill.js';
import { webhook } from './webhook.js';

export type { Config as CuratorConfig } from './config.js';
export { answerKnowledgeQuestion } from './agent.js';
export { processItem } from './process-item.js';
export { signed, webhook } from './webhook.js';
export type { Options as CuratorOptions, Result as CuratorResult, Status as CuratorStatus } from './state.js';
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function pollInterval(opts: Options, config: Pick<Config, 'intervalMinutes'>) {
  const interval = Number(
    opts.pollIntervalMs ??
      (config.intervalMinutes === undefined
        ? (process.env.SUPERWIKI_CURATOR_INTERVAL_MS ?? 3 * 60_000)
        : config.intervalMinutes * 60_000),
  );
  return Number.isSafeInteger(interval) && interval >= 100 ? interval : undefined;
}
function scheduleStatus(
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
function lastActivity(result: Result) {
  return Math.max(Date.parse(result.at), Date.parse(result.assignments?.[0]?.at ?? result.at));
}

async function taskSelection(root: string) {
  const [submission, bounty, reviewSkill, dreaming] = await Promise.all(
    kinds.map((kind) => readJson<boolean>(join(root, kind + '-enabled.json'))),
  );
  return {
    submission: submission ?? true,
    bounty: bounty ?? true,
    reviewSkill: reviewSkill ?? false,
    dreaming: dreaming ?? false,
  };
}

export async function setCuratorTask(repoInput: string, kind: Task, enabled: boolean, opts: Options = {}) {
  if (!kinds.includes(kind) || typeof enabled !== 'boolean') throw Error('任务设置无效');
  const dir = await ensureState(repoSlug(repoInput), opts);
  const lock = await owner(dir.lock);
  if (lock && !lock.configuring && !lock.once) {
    const snapshot = await readJson<Status>(dir.status);
    if (snapshot?.startedAt === lock.startedAt && (!snapshot.tasks || !(kind in snapshot.tasks)))
      throw Error('请先关闭旧版团队助手，再设置任务开关');
  }
  if (kind === 'reviewSkill' && enabled && !(await knownReviewTarget(repoSlug(repoInput))))
    throw Error('请从已接入的代码项目启用自我改进检视Skill。');
  await storeJson(join(dir.root, kind + '-enabled.json'), enabled);
  if (lock && !lock.configuring && !lock.once) {
    try {
      await writeFile(join(dir.root, 'control-' + lock.token, 'refresh'), '');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return curatorStatus(repoInput, opts);
}
export async function curatorStatus(repoInput: string, opts: Options = {}): Promise<Status> {
  const repo = repoSlug(repoInput);
  const dir = paths(repo, opts);
  const [lock, snapshot, config, receipt] = await Promise.all([
    owner(dir.lock),
    readJson<Status>(dir.status),
    readConfig(dir.config),
    readJson<{ startedAt: string; delivery: Delivery }>(dir.delivery),
  ]);
  const status: Status = {
    repo,
    tasks: await taskSelection(dir.root),
    running: Boolean(lock && !lock.configuring && !lock.once),
    scanningOnce: lock?.once || undefined,
    history: snapshot?.history,
    lastEnabledAt: snapshot?.lastEnabledAt ?? snapshot?.startedAt,
    lastManualAt: snapshot?.lastManualAt,
    dreaming: await readDreamReport(dir.root),
    logFile: dir.log,
    config: publicConfig(config),
    intervals: {
      submission: pollInterval(opts, scheduleFor(config, 'submission')),
      bounty: pollInterval(opts, scheduleFor(config, 'bounty')),
      dreaming: pollInterval(opts, scheduleFor(config, 'dreaming')),
      reviewSkill: pollInterval(opts, scheduleFor(config, 'reviewSkill')),
    },
    recent: (snapshot?.recent ?? []).filter(
      (r) => r.kind !== 'bounty' || ['unassigned', 'assigned', 'closed'].includes(r.status),
    ),
  };
  if (lock && !lock.configuring && !lock.once) {
    if (existsSync(join(dir.root, 'control-' + lock.token, 'stop'))) status.stopping = true;
    status.pid = lock.pid;
    status.startedAt = lock.startedAt;
    if (snapshot?.startedAt === lock.startedAt && snapshot.pid === lock.pid) {
      status.config = snapshot.config ?? status.config;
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
export async function configureCurator(repoInput: string, config: Config, opts: Options = {}) {
  const dir = await ensureState(repoSlug(repoInput), opts);
  const release = await acquire(dir.lock, true);
  if (!release) throw Error('请先停止本机自动处理，再更改触发配置');
  try {
    await saveConfig(dir.config, config);
  } finally {
    await release();
  }
}

export async function controlCurator(repoInput: string, command: 'scan' | 'stop', opts: Options = {}) {
  if (command !== 'scan' && command !== 'stop') throw Error('未知的自动处理操作');
  if (opts.kind !== undefined && !kinds.includes(opts.kind)) throw Error('未知任务');
  const dir = paths(repoSlug(repoInput), opts);
  const lock = await owner(dir.lock);
  if (!lock) throw Error('本机尚未启动自动处理');
  if (lock.once || lock.configuring) throw Error('当前无法操作团队助手，请稍后重试');
  // Commands are scoped to this worker so a delayed request cannot affect its successor.
  try {
    await writeFile(
      join(
        dir.root,
        'control-' + lock.token,
        command === 'scan' && opts.kind ? 'scan-' + opts.kind : command,
      ),
      '',
      { mode: 0o600 },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw Error('当前进程的控制目录不可用，请检查进程状态');
    throw error;
  }
}

export async function startCurator(repoInput: string, opts: Options = {}): Promise<Status> {
  const repo = repoSlug(repoInput);
  const current = await curatorStatus(repo, opts);
  if (current.running) {
    if (opts.once) await controlCurator(repo, 'scan', opts);
    return current;
  }
  if (current.scanningOnce) throw Error('正在手动扫描，请稍后重试');
  const dir = await ensureState(repo, opts);
  const entry = process.env.SUPERWIKI_CURATOR_ENTRY ?? fileURLToPath(new URL('./run.js', import.meta.url));
  const args = [entry, '--repo', repo];
  if (opts.once) args.push('--once');
  if (opts.kind) args.push('--task', opts.kind);
  const stateDir = opts.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME;
  if (stateDir) args.push('--state-dir', resolve(stateDir));
  if (opts.pollIntervalMs !== undefined) args.push('--interval-ms', String(opts.pollIntervalMs));
  const log = await open(dir.log, 'a', 0o600);
  let earlyError: Error | undefined,
    exitCode: number | null = null;
  try {
    const child = spawn(process.execPath, args, {
      cwd: dir.root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    });
    if (opts.once) {
      const code = await new Promise<number | null>((done, fail) => {
        child.once('error', fail);
        child.once('exit', done);
      });
      const result = await curatorStatus(repo, opts);
      if (code !== 0) throw Error(result.lastError || '手动扫描失败，请检查 ' + dir.log);
      return result;
    }
    child.on('error', (error) => {
      earlyError = error;
    });
    child.on('exit', (code) => {
      exitCode = code;
    });
    child.unref();
  } finally {
    await log.close();
  }
  for (let i = 0; i < 100; i++) {
    if (earlyError) throw earlyError;
    const state = await curatorStatus(repo, opts);
    if (state.activeMode) return state;
    if (exitCode !== null && !state.running)
      throw new Error(state.lastError || '自动处理进程已退出，请检查 ' + dir.log);
    await wait(75);
  }
  throw new Error('自动处理进程尚未就绪，请检查 ' + dir.log);
}
export async function runCurator(repoInput: string, opts: Options = {}): Promise<Status> {
  const repo = repoSlug(repoInput);
  const dir = await ensureState(repo, opts);
  const release = await acquire(dir.lock, false, opts.once);
  if (!release) {
    if (opts.once) await controlCurator(repo, 'scan', opts);
    return curatorStatus(repo, opts);
  }
  const host = makeHost(repo);
  const queue = new Map<string, [Kind, number, string?]>();
  const observed = new Map<string, { version: string; at: number }>();
  const terminal = new Set<number>();
  let wake: (() => void) | undefined,
    stopped = false,
    scanRequested = true;
  function enqueue(kind: Kind, n: number, version?: string) {
    const key = kind + ':' + n;
    const last = observed.get(key);
    // GitHub timestamps can have second precision. Periodic full reconciliation also
    // catches edits that did not change an object's timestamp or comment count.
    if (version && last?.version === version && Date.now() - last.at < 10 * 60_000) return;
    queue.set(key, [kind, n, version ?? queue.get(key)?.[2]]);
    wake?.();
  }
  function stop() {
    stopped = true;
    wake?.();
  }
  const stopSignals = ['SIGTERM', 'SIGINT'] as const;
  for (const signal of stopSignals) process.on(signal, stop);
  let watcher: FSWatcher | undefined;
  let controlDir: string | undefined;
  let server: ReturnType<typeof webhook> | undefined;
  try {
    const config = await readConfig(dir.config);
    const intervalFor = (kind: Task) => pollInterval(opts, scheduleFor(config, kind));
    const nextAt = (kind: Task) => {
      const schedule = scheduleFor(config, kind);
      if (schedule.mode === 'daily') return Date.parse(dailySlot(schedule.time, new Date(), true));
      if (schedule.mode === 'webhook') return Infinity;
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
    let reviewEvent = false;
    const manualItems = new Set<string>();
    const lock = (await owner(dir.lock))!;
    const status = await curatorStatus(repo, opts);
    let previous = { submission: false, bounty: false, reviewSkill: false, dreaming: false };
    const history = (status.history ??= {});
    if (opts.once) {
      status.lastManualAt = new Date().toISOString();
      for (const kind of kinds) if (opts.kind ? opts.kind === kind : status.tasks[kind]) manual.add(kind);
    }
    if (!opts.once) {
      if (!Object.values(status.tasks).some(Boolean)) throw Error('请先选择至少一项团队任务');
      status.lastEnabledAt = lock.startedAt;
      controlDir = join(dir.root, 'control-' + lock.token);
      await mkdir(controlDir, { mode: 0o700 });
      const commands = controlDir;
      watcher = watch(commands, (_event, name) => {
        // Some platforms report only that the directory changed.
        for (const command of ['scan', ...kinds.map((k) => 'scan-' + k), 'stop', 'refresh']) {
          if (name && name !== command) continue;
          try {
            if (command === 'stop') {
              if (existsSync(join(commands, command))) stop();
              continue;
            }
            unlinkSync(join(commands, command));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
            throw error;
          }
          if (command === 'refresh') scanRequested = true;
          else {
            status.lastManualAt = new Date().toISOString();
            for (const kind of kinds)
              if ((command === 'scan' && previous[kind]) || command === 'scan-' + kind) manual.add(kind);
          }
          wake?.();
        }
      });
      if (kinds.some((kind) => scheduleFor(config, kind).mode === 'webhook')) {
        validateWebhook(config);
        let pending = Promise.resolve();
        server = webhook(
          repo,
          config.secret,
          (kind, n) => {
            if (scheduleFor(config, kind).mode === 'webhook') enqueue(kind, n);
          },
          (delivery) => {
            const saved = pending.then(() =>
              storeJson(dir.delivery, { startedAt: lock.startedAt, delivery }),
            );
            pending = saved.catch(() => {});
            return saved;
          },
          scheduleFor(config, 'reviewSkill').mode === 'webhook'
            ? {
                target: () => knownReviewTarget(repo),
                trigger: () => {
                  reviewEvent = true;
                  wake?.();
                },
              }
            : undefined,
        );
        await new Promise<void>((ok, fail) => {
          server!.once('error', fail);
          server!.listen(config.port, '127.0.0.1', ok);
        });
        status.listenPort = config.port;
      }
      Object.assign(status, scheduleStatus(status.tasks, config, status.intervals, true));
      delete status.lastError;
      await storeJson(dir.status, status);
    }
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
      for (const kind of kinds) if (starting(kind)) next[kind] = nextAt(kind);
      const tasks = kinds.filter(
        (kind) =>
          requested.has(kind) ||
          (enabled[kind] &&
            !opts.once &&
            ((kind === 'reviewSkill' && reviewEvent) ||
              (starting(kind) &&
                (scheduleFor(config, kind).mode === 'poll' ||
                  (kind !== 'reviewSkill' && scheduleFor(config, kind).mode === 'webhook'))) ||
              now >= next[kind])),
      );
      reviewEvent = false;
      if (!Object.values(enabled).some(Boolean) && !requested.size) break;
      for (const kind of tasks) {
        if (requested.has(kind) || starting(kind))
          for (const key of observed.keys()) if (key.startsWith(kind + ':')) observed.delete(key);
        const row = (history[kind] ??= {});
        row.lastRun = new Date().toISOString();
        if (requested.has(kind)) row.lastManual = status.lastManualAt;
        try {
          if (kind === 'dreaming') {
            status.dreaming = await dream(repo, dir.root, host, requested.has(kind));
          } else if (kind === 'reviewSkill') {
            const review = await reviewSkillStatus({ repo });
            if (review.job?.phase === 'running' || review.job?.phase === 'publishing') {
              if (scheduleFor(config, kind).mode === 'webhook') {
                next[kind] = Date.now() + 60000;
                continue;
              }
            } else {
              await generateReviewSkill({ repo }, opts.stateDir);
            }
          } else if (kind === 'bounty') {
            const bounties = await host.openBounties();
            for (const b of bounties)
              enqueue(
                'bounty',
                b.number,
                digest([b.updated_at, b.comments, b.labels, b.title, b.body, b.assignees]),
              );
          } else {
            const [prs, pending] = await Promise.all([host.openSubmissions(), readdir(dir.items)]);
            const open = new Set(prs.map((p) => p.number));
            for (const p of prs) {
              terminal.delete(p.number);
              enqueue(
                'submission',
                p.number,
                digest([p.head.sha, p.base.ref, p.updated_at, p.draft, p.labels]),
              );
            }
            // Reconcile tracked submissions that left the open feed, including direct referrals for review.
            for (const file of pending) {
              const match = /^submission-(\d+)\.json$/.exec(file);
              if (!match || terminal.has(Number(match[1])) || open.has(Number(match[1]))) continue;
              const journal = await readJson<{ result?: Result; prepared?: unknown }>(join(dir.items, file));
              if (journal?.result && ['merged', 'closed'].includes(journal.result.status))
                terminal.add(Number(match[1]));
              else if (journal?.prepared || journal?.result) {
                observed.delete('submission:' + match[1]);
                enqueue('submission', Number(match[1]));
              }
            }
          }
          row.lastScan = status.lastPollAt = new Date().toISOString();
          if (requested.has(kind))
            for (const [key, [queuedKind]] of queue) if (queuedKind === kind) manualItems.add(key);
        } catch (error) {
          errors.push((error as Error).message);
        }
        if (!requested.has(kind) || next[kind] <= now) next[kind] = nextAt(kind);
      }
      for (const kind of kinds) {
        const row = (history[kind] ??= {});
        row.nextScan =
          enabled[kind] && Number.isFinite(next[kind]) && !opts.once
            ? new Date(next[kind]).toISOString()
            : undefined;
      }
      previous = enabled;
      while (!stopped && queue.size) {
        const [key, value] = queue.entries().next().value!;
        queue.delete(key);
        try {
          if (!manualItems.delete(key) && !(await taskSelection(dir.root))[value[0]]) continue;
          (history[value[0]] ??= {}).lastRun = new Date().toISOString();
          const result = await processItem(repo, value[0], value[1], { ...opts, host });
          if (value[2] && result.status !== 'changed')
            observed.set(key, { version: value[2], at: Date.now() });
          if (value[0] === 'submission') {
            if (['merged', 'closed'].includes(result.status)) terminal.add(value[1]);
            else terminal.delete(value[1]);
          }
          if (!['skipped', 'changed', 'draft'].includes(result.status)) {
            status.recent = [
              result,
              ...status.recent.filter((r) => r.kind !== result.kind || r.number !== result.number),
            ]
              .sort((a, b) => lastActivity(b) - lastActivity(a))
              .slice(0, 60);
          }
        } catch (error) {
          errors.push(value[0] + ' #' + value[1] + ': ' + (error as Error).message);
        }
      }
      if (errors.length) {
        status.lastError = [...new Set(errors)].join('\n').slice(0, 4000);
        if (!opts.once) console.error(new Date().toISOString(), status.lastError);
      } else delete status.lastError;
      await storeJson(dir.status, status);
      if (opts.once || stopped) break;
      // A webhook can arrive during the status write or while this process is idle.
      if (!queue.size && !manual.size && !reviewEvent && !scanRequested && !stopped)
        await new Promise<void>((resolve) => {
          const deadline = Math.min(...kinds.filter((kind) => enabled[kind]).map((kind) => next[kind]));
          const timer = Number.isFinite(deadline)
            ? setTimeout(resolve, Math.max(5, deadline - Date.now()))
            : undefined;
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      wake = undefined;
    } while (!stopped);
  } catch (error) {
    const status = await curatorStatus(repo, opts);
    status.lastError = (error as Error).message;
    await storeJson(dir.status, status);
    throw error;
  } finally {
    watcher?.close();
    for (const signal of stopSignals) process.off(signal, stop);
    if (server?.listening) await new Promise<void>((done) => server!.close(() => done()));
    await release();
    if (controlDir) await rm(controlDir, { recursive: true, force: true });
  }
  return curatorStatus(repo, opts);
}

export {
  memberStatus,
  configureMember,
  resumeMember,
  requestMemberTask,
  memberReply,
  type MemberOptions,
} from './member.js';

export async function configureReviewSkill(
  project: Parameters<typeof rememberReviewProject>[0],
  enabled: boolean,
) {
  if (enabled) await rememberReviewProject(project);
  const repo = typeof project === 'string' ? (await binding(project)).repo : project.repo;
  await setCuratorTask(repo, 'reviewSkill', enabled);
  return reviewSkillStatus(project);
}
export {
  rememberReviewProject,
  generateReviewSkill,
  publishReviewSkill,
  reviewSkillSources,
  reviewSkillStatus,
  type ReviewSkillStatus,
} from './review-skill.js';
