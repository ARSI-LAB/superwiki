import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findBinding, locked, writeJson } from '@superwiki/core';
import { digest, readJson } from './runtime-files.js';
import { dailySlot, validateWebhook } from './config.js';

export interface MemberOptions {
  autoShare: boolean;
  sensitiveCheck: boolean;
  reviewEnabled: boolean;
  bountyEnabled: boolean;
  frequency: 'interval' | 'daily';
  time: string;
  reviewMinutes: number;
  bountyTime: string;
  bountyMode: 'daily' | 'poll' | 'webhook';
  pollMinutes: number;
  port: number;
  secret?: string;
}
export const memberDefaults: MemberOptions = {
  autoShare: false,
  sensitiveCheck: true,
  reviewEnabled: true,
  bountyEnabled: true,
  frequency: 'daily',
  time: '18:00',
  reviewMinutes: 30,
  bountyMode: 'poll',
  bountyTime: '18:00',
  pollMinutes: 30,
  port: 8788,
};
export interface MemberConfig extends MemberOptions {
  enabled: boolean;
  login: string;
  since: string;
  enabledAt: string;
  bountyEnabledAt?: string;
  lastEnabledAt?: string;
}
export interface Reply {
  number: number;
  title: string;
  url: string;
  version: string;
  body: string;
  status: 'ready' | 'sent' | 'dismissed';
  login: string;
}
export interface MemberProgress {
  lastReview?: string;
  lastScan?: string;
  activity?: string;
  error?: string;
  result?: string;
  nextReview?: string;
  lastDelivery?: string;
}
export async function memberPaths(cwd: string) {
  const project = await findBinding(cwd);
  if (!project) throw Error('请先在本地代码目录完成 superwiki project join。');
  if (!project.memberLogin)
    throw Error(
      '使用个人助手前，请在项目设置中选择「设置个人目录」，或执行 superwiki project join ' +
        project.repo +
        '。',
    );
  const base = process.env.SUPERWIKI_MEMBER_HOME || join(homedir(), '.superwiki', 'assistants');
  const bountyLock = join(
    base,
    digest([project.repo.toLowerCase(), project.memberLogin.toLowerCase()]) + '.bounty.lock',
  );
  const root = join(
    base,
    digest([project.projectDir, project.repo.toLowerCase(), project.memberLogin.toLowerCase()]),
  );
  return {
    root,
    project,
    bountyLock,
    config: join(root, 'config.json'),
    replies: join(root, 'replies.json'),
  };
}
export type MemberPaths = Awaited<ReturnType<typeof memberPaths>>;
export async function configAt(p: MemberPaths): Promise<MemberConfig> {
  type OlderOptions = 'reviewMinutes' | 'bountyTime' | 'reviewEnabled' | 'bountyEnabled';
  type StoredConfig = Omit<MemberConfig, 'frequency' | 'bountyMode' | OlderOptions> &
    Partial<Pick<MemberConfig, OlderOptions>> & {
      frequency: MemberOptions['frequency'] | 'weekdays' | 'manual';
      bountyMode: MemberOptions['bountyMode'] | 'off';
    };
  const stored = await readJson<StoredConfig>(p.config);
  if (stored) {
    return optionsFor(
      {
        ...memberDefaults,
        ...stored,
        frequency:
          stored.frequency === 'weekdays' || stored.frequency === 'manual' ? 'daily' : stored.frequency,
        reviewEnabled:
          stored.frequency === 'manual' ? false : (stored.reviewEnabled ?? memberDefaults.reviewEnabled),
        bountyMode: stored.bountyMode === 'off' ? 'poll' : stored.bountyMode,
        bountyEnabled:
          stored.bountyMode === 'off' ? false : (stored.bountyEnabled ?? memberDefaults.bountyEnabled),
      },
      {},
    );
  }
  return {
    ...memberDefaults,
    enabled: false,
    login: p.project.memberLogin!,
    enabledAt: new Date().toISOString(),
    since: new Date(Date.now() - 7 * 86400_000).toISOString(),
  };
}
export function optionsFor(old: MemberConfig, patch: Partial<MemberOptions>): MemberConfig {
  const next = { ...old };
  for (const k of [
    'autoShare',
    'sensitiveCheck',
    'reviewEnabled',
    'bountyEnabled',
    'frequency',
    'time',
    'reviewMinutes',
    'bountyMode',
    'bountyTime',
    'pollMinutes',
    'port',
  ] as const) {
    if (patch[k] !== undefined) Object.assign(next, { [k]: patch[k] });
  }
  if (typeof next.autoShare !== 'boolean' || typeof next.sensitiveCheck !== 'boolean')
    throw Error('请选择自动分享及敏感信息检查方式。');
  if (typeof next.reviewEnabled !== 'boolean' || typeof next.bountyEnabled !== 'boolean')
    throw Error('请选择要启用的助手任务。');
  if (patch.secret) next.secret = patch.secret;
  if (!['daily', 'interval'].includes(next.frequency) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time))
    throw Error('请选择整理频率并填写本地时间 HH:MM。');
  if (!Number.isInteger(next.reviewMinutes) || next.reviewMinutes < 1 || next.reviewMinutes > 10080)
    throw Error('整理间隔为 1 到 10080 分钟。');
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.bountyTime)) throw Error('请填写提问检查的本机时间 HH:MM。');
  if (
    !['poll', 'webhook', 'daily'].includes(next.bountyMode) ||
    !Number.isInteger(next.pollMinutes) ||
    next.pollMinutes < 1 ||
    next.pollMinutes > 10080
  )
    throw Error('请选择提问触发方式，轮询间隔为 1 到 10080 分钟。');
  if (next.bountyEnabled && next.bountyMode === 'webhook')
    validateWebhook({ mode: 'webhook', port: next.port, secret: next.secret ?? '', publicUrl: '' });
  return next;
}

export function reviewSlot(config: MemberConfig, now: Date, next = false) {
  if (!config.reviewEnabled) return;
  if (config.frequency === 'interval') {
    const start = Date.parse(config.enabledAt);
    const period = config.reviewMinutes * 60_000;
    const elapsed = Math.max(0, Math.floor((now.getTime() - start) / period));
    if (!next && elapsed === 0) return;
    return new Date(start + (elapsed + (next ? 1 : 0)) * period).toISOString();
  }
  return dailySlot(config.time, now, next);
}

export async function repliesAt(p: MemberPaths) {
  return (await readJson<Record<string, Reply>>(p.replies)) ?? {};
}
export function changeReplies<T>(p: MemberPaths, fn: (rows: Record<string, Reply>) => Promise<T>) {
  return locked(join(p.root, 'reply.lock'), async () => {
    const rows = await repliesAt(p);
    const result = await fn(rows);
    await writeJson(p.replies, rows);
    return result;
  });
}

export type MemberTask = 'review' | 'scan';
export const tasks: MemberTask[] = ['review', 'scan'];

export function workerPaths(p: MemberPaths, task: MemberTask) {
  const root = join(p.root, 'worker-' + task);
  return {
    root,
    lock: join(root, 'process.lock'),
    progress: join(root, 'progress.json'),
    ready: join(root, 'ready.json'),
    stop: join(root, 'stop'),
    request: join(p.root, task),
    manualAt: join(p.root, task + '-manual.json'),
  };
}
export type WorkerPaths = ReturnType<typeof workerPaths>;
export function active(config: MemberConfig, task: MemberTask) {
  return config.enabled && (task === 'review' ? config.reviewEnabled : config.bountyEnabled);
}
type Progress = MemberProgress & { input?: string };
export async function taskProgress(p: MemberPaths, task: MemberTask): Promise<Progress> {
  return (await readJson<Progress>(workerPaths(p, task).progress)) ?? {};
}

export async function exists(file: string) {
  return stat(file).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    },
  );
}
