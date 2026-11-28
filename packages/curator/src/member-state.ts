import { homedir } from 'node:os';
import { join } from 'node:path';
import { findBinding, locked, writeJson } from '@superwiki/core';
import { digest, readJson } from './state.js';
import { validateWebhook } from './config.js';

export interface MemberOptions {
  reviewEnabled: boolean;
  bountyEnabled: boolean;
  frequency: 'weekdays' | 'daily' | 'manual';
  time: string;
  bountyMode: 'poll' | 'webhook' | 'off';
  pollMinutes: number;
  port: number;
  secret?: string;
}
export const memberDefaults: MemberOptions = {
  reviewEnabled: true, bountyEnabled: true, frequency: 'weekdays', time: '18:00', bountyMode: 'poll', pollMinutes: 30, port: 8788,
};
export interface MemberConfig extends MemberOptions { enabled: boolean; login: string; since: string; enabledAt: string; lastEnabledAt?: string }
export interface Reply {
  number: number; title: string; url: string; version: string; body: string;
  status: 'ready' | 'sent' | 'dismissed'; login: string;
}
export interface MemberProgress {
  lastReview?: string; lastScan?: string; activity?: string; error?: string; result?: string;
  nextReview?: string; lastDelivery?: string;
}
export async function memberPaths(cwd: string) {
  const project = await findBinding(cwd);
  if (!project) throw Error('请先在本地代码目录完成 superwiki join。');
  if (!project.memberLogin) throw Error('使用个人助手前，请在项目设置中选择「设置个人目录」，或执行 superwiki join ' + project.repo + '。');
  const base = process.env.SUPERWIKI_MEMBER_HOME || join(homedir(), '.superwiki', 'assistants');
  const bountyLock = join(base, digest([project.repo.toLowerCase(), project.memberLogin.toLowerCase()]) + '.bounty.lock');
  const root = join(base,
    digest([project.projectDir, project.repo.toLowerCase(), project.memberLogin.toLowerCase()]));
  return { root, project, bountyLock, config: join(root, 'config.json'), lock: join(root, 'process.lock'),
    progress: join(root, 'progress.json'), replies: join(root, 'replies.json') };
}
export type MemberPaths = Awaited<ReturnType<typeof memberPaths>>;
export async function configAt(p: MemberPaths): Promise<MemberConfig> {
  const stored = await readJson<MemberConfig>(p.config);
  if (stored) return { ...memberDefaults, ...stored };
  return { ...memberDefaults, enabled: false, login: p.project.memberLogin!,
    enabledAt: new Date().toISOString(), since: new Date(Date.now() - 7 * 86400_000).toISOString() };
}
export function optionsFor(old: MemberConfig, patch: Partial<MemberOptions>): MemberConfig {
  const next = { ...old };
  for (const k of ['reviewEnabled', 'bountyEnabled', 'frequency', 'time', 'bountyMode', 'pollMinutes', 'port'] as const) {
    if (patch[k] !== undefined) Object.assign(next, { [k]: patch[k] });
  }
  if (typeof next.reviewEnabled !== 'boolean' || typeof next.bountyEnabled !== 'boolean') throw Error('请选择要启用的助手任务。');
  if (patch.secret) next.secret = patch.secret;
  if (!['daily', 'weekdays', 'manual'].includes(next.frequency) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time))
    throw Error('请选择整理频率并填写本地时间 HH:MM。');
  if (!['off','poll','webhook'].includes(next.bountyMode) || !Number.isInteger(next.pollMinutes) || next.pollMinutes < 1 || next.pollMinutes > 10080)
    throw Error('请选择提问触发方式，轮询间隔为 1 到 10080 分钟。');
  // A switch from manual to a schedule also works for callers that only send the mode.
  if (next.frequency === 'manual') next.reviewEnabled = false;
  else if (old.frequency === 'manual' && patch.reviewEnabled === undefined) next.reviewEnabled = true;
  if (next.bountyMode === 'off') next.bountyEnabled = false;
  else if (old.bountyMode === 'off' && patch.bountyEnabled === undefined) next.bountyEnabled = true;
  if (next.bountyEnabled && next.bountyMode === 'webhook') validateWebhook({ mode: 'webhook', port: next.port, secret: next.secret ?? '', publicUrl: '' });
  return next;
}

/** Latest or next wall-clock slot, including the Friday slot after a weekend of sleep. */
export function reviewSlot(config: MemberOptions, now: Date, next = false) {
  if (!config.reviewEnabled || config.frequency === 'manual') return;
  const slot = new Date(now);
  const [h, m] = config.time.split(':').map(Number);
  slot.setHours(h, m, 0, 0);
  if (next ? slot <= now : slot > now) slot.setDate(slot.getDate() + (next ? 1 : -1));
  while (config.frequency === 'weekdays' && [0, 6].includes(slot.getDay())) slot.setDate(slot.getDate() + (next ? 1 : -1));
  return slot.toISOString();
}
export async function repliesAt(p: MemberPaths) {
  return await readJson<Record<string, Reply>>(p.replies) ?? {};
}
export function changeReplies<T>(p: MemberPaths, fn: (rows: Record<string, Reply>) => Promise<T>) {
  return locked(join(p.root, 'reply.lock'), async () => {
    const rows = await repliesAt(p);
    const result = await fn(rows);
    await writeJson(p.replies, rows);
    return result;
  });
}
