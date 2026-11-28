import { spawn } from 'node:child_process';
import { mkdir, open, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { findBinding, git, locked, writeJson } from '@superwiki/core';
import { acquire, digest, owner, readJson } from './state.js';
import { webhook } from './webhook.js';
import { collectExperience, scanBounties, reviewReply } from './member-tasks.js';
import { memberPaths, configAt, optionsFor, reviewSlot, repliesAt, type MemberProgress, type MemberPaths, type MemberOptions } from './member-state.js';

export type { MemberOptions } from './member-state.js';
async function snapshot(p: MemberPaths) {
  const [{secret, ...config}, progress, lock, replies] = await Promise.all([configAt(p), readJson<MemberProgress>(p.progress), owner(p.lock), repliesAt(p)]);
  return { config: { ...config, hasSecret: Boolean(secret) }, running: Boolean(lock), progress: { ...progress, activity: lock ? progress?.activity : undefined },
    replies: Object.values(replies).filter(r => r.status === 'ready').sort((a,b) => a.number - b.number) };
}
export async function memberStatus(project: string) { return snapshot(await memberPaths(project)); }
export async function memberReply(project: string, number: number, version: string, body: string, action: 'save'|'send'|'dismiss') {
  return reviewReply(await memberPaths(project), number, version, body, action);
}
async function launch(p: MemberPaths) {
  if (await owner(p.lock)) return;
  const log = await open(join(p.root, 'assistant.log'), 'a', 0o600);
  const entry = process.env.SUPERWIKI_CURATOR_ENTRY ?? fileURLToPath(new URL('./run.js', import.meta.url));
  try {
    const child = spawn(process.execPath, [entry, '--member-project', p.project.projectDir], { detached: true, windowsHide: true,
      stdio: ['ignore', log.fd, log.fd], env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) } });
    let error: Error | undefined;
    child.once('error', e => { error = e; });
    child.unref();
    for (let i = 0; i < 100; i++) {
      if (error) throw error;
      const lock = await owner(p.lock);
      if (lock && await readJson<string>(join(p.root, 'ready.json')) === lock.token) return;
      if (child.exitCode !== null) break;
      await wait(80);
    }
    throw Error((await readJson<MemberProgress>(p.progress))?.error || '助手无法启动，请查看 ' + join(p.root, 'assistant.log'));
  } finally { await log.close(); }
}

async function stop(p: MemberPaths) {
  // Workers check this flag even while a Codex task is in progress.
  await writeFile(join(p.root, 'stop'), '', { mode: 0o600 });
  for (let i = 0; i < 120 && await owner(p.lock); i++) await wait(100);
  if (await owner(p.lock)) throw Error('助手正在停止，请稍后重试。');
}
export async function configureMember(project: string, enabled: boolean | undefined, patch: Partial<MemberOptions> = {}) {
  if (enabled !== undefined && typeof enabled !== 'boolean') throw Error('请选择开启或关闭助手。');
  const p = await memberPaths(project);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  return locked(join(p.root, 'settings.lock'), async () => {
    const old = await configAt(p);
    enabled ??= old.enabled;
    const config = optionsFor(old, patch);
    config.enabled = enabled;
    if (enabled && !old.enabled) config.enabledAt = new Date().toISOString();
    if (!enabled) await writeJson(p.config, config);
    if (!enabled || digest(old) !== digest(config)) await stop(p);
    if (enabled) await writeJson(p.config, config);
    if (enabled) {
      await rm(join(p.root, 'stop'), { force: true });
      try { await launch(p); }
      catch (e) {
        await writeJson(p.config, { ...config, enabled: false });
        throw e;
      }
    } else {
      for (const task of ['review','scan']) await rm(join(p.root, task), { force: true });
    }
    return snapshot(p);
  });
}
export async function resumeMember(project: string) {
  const p = await memberPaths(project);
  if (!(await configAt(p)).enabled) return;
  await locked(join(p.root, 'settings.lock'), async () => {
    if ((await configAt(p)).enabled) {
      await rm(join(p.root, 'stop'), { force: true });
      await launch(p);
    }
  });
}
export async function requestMemberTask(project: string, task: 'review'|'scan') {
  if (!['review','scan'].includes(task)) throw Error('未知助手任务。');
  const p = await memberPaths(project);
  await locked(join(p.root, 'settings.lock'), async () => {
    if (!(await configAt(p)).enabled) throw Error('请先开启本项目的助手。');
    await launch(p);
    await writeFile(join(p.root, task), '', { mode: 0o600 });
  });
}
async function exists(file: string) {
  return stat(file).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
}
async function experienceInput(p: MemberPaths) {
  const dir = p.project.projectDir;
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const dirty = await git(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all']);
  const files = dirty.split('\0').filter(Boolean).map(line => join(dir, line.slice(3)));
  for (const root of ['memories','memories_v2'])
    for (const name of ['MEMORY.md','memory_summary.md','rollout_summaries']) files.push(join(home,root,name));
  // A changed tracked file can remain " M" through many edits.
  const stamps = [];
  for (const file of files) {
    const info = await stat(file).catch(() => undefined);
    stamps.push([file, info?.mtimeMs, info?.size]);
  }
  return digest([await git(dir,['rev-parse','--verify','HEAD']).catch(() => ''), dirty, stamps]);
}
export async function runMember(project: string) {
  const p = await memberPaths(project);
  const config = await configAt(p);
  if (!config.enabled) return;
  async function verifyBinding() {
    const bound = await findBinding(project);
    if (bound?.repo !== p.project.repo || bound.memberLogin !== config.login)
      throw Error('项目绑定已变化，请重新开启助手。');
  }
  const progress: MemberProgress & { input?: string } = await readJson(p.progress) ?? {};
  const release = await acquire(p.lock);
  if (!release) return;
  const controller = new AbortController();
  const stopWorker = () => controller.abort();
  const monitor = setInterval(() => { void exists(join(p.root, 'stop')).then(found => { if (found) stopWorker(); }).catch(stopWorker); }, 250);
  process.once('SIGTERM', stopWorker);
  process.once('SIGINT', stopWorker);
  let releaseBounties: (() => Promise<void>) | undefined;
  let server: ReturnType<typeof webhook> | undefined;
  const persist = () => writeJson(p.progress, progress);
  let saved = '';
  let scan = config.bountyMode !== 'off', retryReview = 0, retryScan = 0;
  const pending = new Set<number>();
  try {
    if (config.bountyMode !== 'off') {
      releaseBounties = await acquire(p.bountyLock);
      if (!releaseBounties) throw Error('本机已有另一个检出在跟进该团队分派给你的 Bounty。请选择「仅手动」，或先关闭另一检出的自动跟进。');
    }
    if (config.bountyMode === 'webhook') {
      server = webhook(p.project.repo, config.secret!, (kind, number) => {
        if (kind === 'bounty') pending.add(number);
      }, async delivery => { progress.lastDelivery = delivery.at; });
      await new Promise<void>((ok, fail) => {
        server!.once('error', fail);
        server!.listen(config.port, '127.0.0.1', ok);
      });
    }
    await writeJson(join(p.root, 'ready.json'), (await owner(p.lock))!.token);
    progress.error = undefined;
    while (!controller.signal.aborted) {
      const now = new Date(), slot = reviewSlot(config, now);
      const manual = await exists(join(p.root, 'review'));
      const requested = await exists(join(p.root, 'scan'));
      progress.nextReview = reviewSlot(config, now, true);
      const review = manual || (slot && slot > (progress.lastReview ?? '') && slot >= config.enabledAt);
      const polling = config.bountyMode === 'poll' && now.getTime() - Date.parse(progress.lastScan ?? '1970-01-01') >= config.pollMinutes * 60000;
      if (review && (manual || Date.now() >= retryReview)) {
        try {
          await rm(join(p.root,'review'), {force:true});
          await verifyBinding();
          progress.activity = '正在整理项目经验';
          await persist();
          const input = await experienceInput(p);
          const count = !manual && input === progress.input ? 0 : await collectExperience(p, progress.lastReview ?? config.since, controller.signal);
          progress.input = input;
          progress.lastReview = now.toISOString();
          progress.result = count ? '已准备 ' + count + ' 份经验草稿' : '没有新的可分享经验';
          progress.error = undefined;
        } catch (e) { progress.error = String(e); retryReview = Date.now() + 5 * 60_000; }
      }
      if (!controller.signal.aborted && (requested || scan || polling || pending.size) && (requested || Date.now() >= retryScan)) {
        const numbers = [...pending];
        pending.clear();
        const full = requested || scan || polling;
        scan = false;
        try {
          await rm(join(p.root,'scan'), {force:true});
          await verifyBinding();
          progress.activity = '正在检查分派给我的 Bounty';
          await persist();
          await scanBounties(p, full ? undefined : numbers, controller.signal);
          progress.lastScan = now.toISOString();
          if (!review) progress.error = undefined;
        } catch (e) { progress.error = String(e); retryScan = Date.now() + 60_000; scan = true; }
      }
      progress.activity = undefined;
      const data = digest(progress);
      if (data !== saved) { await persist(); saved = data; }
      await wait(1000);
    }
  } catch (e) { progress.error = String(e); throw e; }
  finally {
    clearInterval(monitor);
    process.off('SIGTERM', stopWorker); process.off('SIGINT', stopWorker);
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise<void>(resolve => server!.close(() => resolve()));
    }
    progress.activity = undefined;
    try { await persist(); } finally { try { await releaseBounties?.(); } finally { await release(); } }
  }
}
