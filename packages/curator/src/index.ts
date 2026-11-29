export { codexCommand } from './agent.js';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, open, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync, watch, unlinkSync, type FSWatcher } from 'node:fs';
import { publicConfig, readConfig, saveConfig, validateWebhook, type Config } from './config.js';
import { spawn } from 'node:child_process';
import { repoSlug } from '@superwiki/core';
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
  type Options,
  type Result,
  type Status,
} from './state.js';
import { makeHost } from './github.js';
import { webhook } from './webhook.js';

export type { Config as CuratorConfig } from './config.js';
export { answerKnowledgeQuestion } from './agent.js';
export { processItem } from './process-item.js';
export { signed, webhook } from './webhook.js';
export type { Options as CuratorOptions, Result as CuratorResult, Status as CuratorStatus } from './state.js';
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function pollInterval(opts: Options) {
  const interval = Number(opts.pollIntervalMs ?? process.env.SUPERWIKI_CURATOR_INTERVAL_MS ?? 45_000);
  return Number.isSafeInteger(interval) && interval >= 100 ? interval : undefined;
}
function lastActivity(result: Result) {
  return Math.max(Date.parse(result.at), Date.parse(result.assignments?.[0]?.at ?? result.at));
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
    running: Boolean(lock && !lock.configuring),
    logFile: dir.log,
    config: publicConfig(config),
    recent: (snapshot?.recent ?? []).filter(
      (r) => r.kind !== 'bounty' || ['unassigned', 'assigned', 'closed'].includes(r.status),
    ),
  };
  if (lock && !lock.configuring) {
    if (existsSync(join(dir.root, 'control-' + lock.token, 'stop'))) status.stopping = true;
    status.pid = lock.pid;
    status.startedAt = lock.startedAt;
    if (snapshot?.startedAt === lock.startedAt && snapshot.pid === lock.pid) {
      status.config = snapshot.config ?? status.config;
      status.activeMode = snapshot.activeMode;
      status.pollIntervalMs = snapshot.pollIntervalMs;
      status.listenPort = snapshot.listenPort;
      if (status.listenPort && receipt?.startedAt === lock.startedAt) status.delivery = receipt.delivery;
    }
  } else status.pollIntervalMs = pollInterval(opts);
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
  const dir = paths(repoSlug(repoInput), opts);
  const lock = await owner(dir.lock);
  if (!lock) throw Error('本机尚未启动自动处理');
  // Commands are scoped to this worker so a delayed request cannot affect its successor.
  try {
    await writeFile(join(dir.root, 'control-' + lock.token, command), '', { mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw Error('当前进程的控制目录不可用，请检查进程状态');
    throw error;
  }
}

export async function startCurator(repoInput: string, opts: Options = {}): Promise<Status> {
  const repo = repoSlug(repoInput);
  const current = await curatorStatus(repo, opts);
  if (current.running) return current;
  const dir = await ensureState(repo, opts);
  const entry = process.env.SUPERWIKI_CURATOR_ENTRY ?? fileURLToPath(new URL('./run.js', import.meta.url));
  const args = [entry, '--repo', repo];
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
  const interval = pollInterval(opts);
  const dir = await ensureState(repo, opts);
  const release = await acquire(dir.lock);
  if (!release) return curatorStatus(repo, opts);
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
    if (config.mode === 'poll' && interval === undefined) {
      throw new Error('轮询间隔至少为 100 毫秒');
    }
    const lock = (await owner(dir.lock))!;
    const status = await curatorStatus(repo, opts);
    if (!opts.once) {
      controlDir = join(dir.root, 'control-' + lock.token);
      await mkdir(controlDir, { mode: 0o700 });
      const commands = controlDir;
      watcher = watch(commands, (_event, name) => {
        // Some platforms report only that the directory changed.
        for (const command of ['scan', 'stop']) {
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
          scanRequested = true;
          wake?.();
        }
      });
      if (config.mode === 'webhook') {
        validateWebhook(config);
        let pending = Promise.resolve();
        server = webhook(repo, config.secret, enqueue, (delivery) => {
          const saved = pending.then(() => storeJson(dir.delivery, { startedAt: lock.startedAt, delivery }));
          pending = saved.catch(() => {});
          return saved;
        });
        await new Promise<void>((ok, fail) => {
          server!.once('error', fail);
          server!.listen(config.port, '127.0.0.1', ok);
        });
        status.listenPort = config.port;
      }
      status.activeMode = config.mode;
      if (config.mode === 'poll') status.pollIntervalMs = interval;
      delete status.lastError;
      await storeJson(dir.status, status);
    }
    let nextPoll = 0;
    do {
      const errors: string[] = [];
      if (scanRequested || (config.mode === 'poll' && Date.now() >= nextPoll)) {
        if (scanRequested) observed.clear();
        scanRequested = false;
        try {
          const [prs, bounties, pending] = await Promise.all([
            host.openSubmissions(),
            host.openBounties(),
            readdir(dir.items),
          ]);
          const open = new Set(prs.map((p) => p.number));
          for (const p of prs) {
            terminal.delete(p.number);
            enqueue(
              'submission',
              p.number,
              digest([p.head.sha, p.base.ref, p.updated_at, p.draft, p.labels]),
            );
          }
          for (const b of bounties)
            enqueue(
              'bounty',
              b.number,
              digest([b.updated_at, b.comments, b.labels, b.title, b.body, b.assignees]),
            );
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
          status.lastPollAt = new Date().toISOString();
        } catch (error) {
          errors.push((error as Error).message);
        }
        if (interval !== undefined) nextPoll = Date.now() + interval;
      }
      while (!stopped && queue.size) {
        const [key, value] = queue.entries().next().value!;
        queue.delete(key);
        try {
          const result = await processItem(repo, value[0], value[1], { ...opts, host });
          if (value[2] && result.status !== 'changed')
            observed.set(key, { version: value[2], at: Date.now() });
          if (value[0] === 'submission' && ['merged', 'closed'].includes(result.status))
            terminal.add(value[1]);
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
        status.lastError = errors.join('\n').slice(0, 4000);
        if (!opts.once) console.error(new Date().toISOString(), status.lastError);
      } else delete status.lastError;
      await storeJson(dir.status, status);
      if (opts.once || stopped) break;
      // A webhook can arrive during the status write or while this process is idle.
      if (!queue.size && !scanRequested && !stopped)
        await new Promise<void>((resolve) => {
          const timer =
            config.mode === 'poll' ? setTimeout(resolve, Math.max(5, nextPoll - Date.now())) : undefined;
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
