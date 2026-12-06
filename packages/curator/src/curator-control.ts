import { resolve } from 'node:path';
import { requestCommand } from './curator-mailbox.js';
import { setTimeout as wait } from 'node:timers/promises';
import { binding, repoSlug } from '@superwiki/core';
import { kinds, storeTaskSelection, saveConfig, type Config } from './config.js';
import { ensureState, paths, readJson, storeJson, type Task, type Status, type Options } from './state.js';
import { rememberReviewProject, reviewSkillStatus } from './review-skill.js';
import { acquire, owner, readOwner, spawnWorker } from './worker-process.js';
import { curatorStatus } from './curator-status.js';

export async function setCuratorTask(
  repoInput: string,
  kind: Task,
  enabled: boolean,
  opts: Options & { projectDir?: string },
) {
  if (!kinds.includes(kind) || typeof enabled !== 'boolean') throw Error('任务设置无效');
  const dir = await ensureState(repoSlug(repoInput), opts);
  const lock = await owner(dir.lock);
  if (lock && !lock.configuring && !lock.once) {
    const snapshot = await readJson<Status>(dir.status);
    if (snapshot?.startedAt === lock.startedAt && (!snapshot.tasks || !(kind in snapshot.tasks)))
      throw Error('请先关闭旧版团队自动化，再设置任务开关');
  }
  if (kind === 'reviewSkill' && enabled)
    await rememberReviewProject(
      { repo: repoInput, projectId: opts.projectId, projectDir: opts.projectDir },
      'enable',
    );
  await storeTaskSelection(dir.root, kind, enabled);
  if (lock && !lock.configuring && !lock.once) {
    try {
      await requestCommand(dir.root, lock.token, 'refresh');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return curatorStatus(repoInput, opts);
}
export async function configureCurator(repoInput: string, config: Config, opts: Options) {
  const dir = await ensureState(repoSlug(repoInput), opts);
  const lease = await acquire(dir.lock, 'configuring');
  if (!lease) throw Error('请先停止本机自动处理，再更改触发配置');
  try {
    await saveConfig(dir.config, config);
  } finally {
    await lease.release();
  }
}

export async function controlCurator(repoInput: string, command: 'scan' | 'stop', opts: Options) {
  if (command !== 'scan' && command !== 'stop') throw Error('未知的自动处理操作');
  if (opts.kind !== undefined && !kinds.includes(opts.kind)) throw Error('未知任务');
  const dir = paths(repoSlug(repoInput), opts);
  const lock = await owner(dir.lock);
  if (!lock) {
    if (command === 'stop' && (await residentSince(dir))) {
      await storeJson(dir.resident, false);
      return;
    }
    throw Error('本机尚未启动自动处理');
  }
  if (lock.once || lock.configuring) throw Error('当前无法操作团队自动化，请稍后重试');
  // Commands are scoped to this worker so a delayed request cannot affect its successor.
  try {
    if (command === 'stop') await storeJson(dir.resident, false);
    await requestCommand(dir.root, lock.token, command === 'scan' && opts.kind ? opts.kind : command);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      throw Error('当前进程的控制目录不可用，请检查进程状态');
    throw error;
  }
}

// A resident lease left by an older version is evidence that the worker was interrupted.
export async function residentSince(dir: ReturnType<typeof paths>) {
  const saved = await readJson<string | false>(dir.resident);
  if (saved !== undefined) return saved;
  const old = await readOwner(dir.lock);
  return old && !old.once && !old.configuring && old.startedAt;
}

export async function resumeCurator(repo: string, opts: Options, prepare?: () => void | Promise<unknown>) {
  const dir = paths(repoSlug(repo), opts);
  if (!(await residentSince(dir))) return;
  const state = await curatorStatus(repo, opts);
  if (state.running || state.scanningOnce || !Object.values(state.tasks).some(Boolean)) return;
  await prepare?.();
  if (!(await residentSince(dir))) return;
  return startCurator(repo, opts);
}

export async function startCurator(repoInput: string, opts: Options): Promise<Status> {
  const repo = repoSlug(repoInput);
  const current = await curatorStatus(repo, opts);
  if (current.running) {
    if (opts.once) await controlCurator(repo, 'scan', opts);
    return current;
  }
  if (current.scanningOnce) throw Error('正在手动扫描，请稍后重试');
  const dir = await ensureState(repo, opts);
  const args = ['--repo', repo, '--project-id', opts.projectId];
  if (opts.once) args.push('--once');
  if (opts.kind) args.push('--task', opts.kind);
  const stateDir = opts.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME;
  if (stateDir) args.push('--state-dir', resolve(stateDir));
  if (opts.pollIntervalMs !== undefined) args.push('--interval-ms', String(opts.pollIntervalMs));
  const child = await spawnWorker(args, dir.log, dir.root);
  if (opts.once) {
    const { code, error } = await child.finished;
    if (error) throw error;
    const result = await curatorStatus(repo, opts);
    if (code !== 0) throw Error(result.lastError || '手动扫描失败，请检查 ' + dir.log);
    return result;
  }
  child.detach();
  for (let i = 0; i < 100; i++) {
    if (child.exit?.error) throw child.exit.error;
    const state = await curatorStatus(repo, opts);
    if (state.activeMode) return state;
    if (child.exit && !state.running)
      throw new Error(state.lastError || '自动处理进程已退出，请检查 ' + dir.log);
    await wait(75);
  }
  throw new Error('自动处理进程尚未就绪，请检查 ' + dir.log);
}
export async function configureReviewSkill(
  project: Parameters<typeof rememberReviewProject>[0],
  enabled: boolean,
) {
  const { repo, projectId } = typeof project === 'string' ? await binding(project) : project;
  await setCuratorTask(repo, 'reviewSkill', enabled, {
    projectId,
    projectDir: typeof project === 'string' ? project : project.projectDir,
  });
  return reviewSkillStatus(project);
}
