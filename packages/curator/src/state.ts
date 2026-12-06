import { projectId } from '@superwiki/core';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';
import type { Mode, PublicConfig, Schedule, Task } from './config.js';

export { readJson, storeJson, digest } from './runtime-files.js';
export type { Task } from './config.js';

export type Kind = 'submission' | 'bounty';
export interface AssignmentEvent {
  id: number;
  action: 'assigned' | 'unassigned';
  login: string;
  at: string;
}
export interface Result {
  kind: Kind;
  number: number;
  status: string;
  summary: string;
  url: string;
  entryUrl?: string;
  assignments?: AssignmentEvent[];
  at: string;
}
export interface Status {
  projectId: string;
  repo: string;
  running: boolean;
  stopping?: boolean;
  scanningOnce?: boolean;
  tasks: Record<Task, boolean>;
  intervals: Partial<Record<Task, number>>;
  lastManualAt?: string;
  lastEnabledAt?: string;
  pid?: number;
  startedAt?: string;
  config: PublicConfig;
  schedules: Record<Task, Schedule>;
  activeMode?: Mode | 'daily' | 'mixed';
  history?: Partial<
    Record<
      Task,
      { lastRun?: string; lastScan?: string; lastManual?: string; nextScan?: string; dailyTime?: string }
    >
  >;
  /** Effective worker interval, or the interval a new polling worker would use. */
  pollIntervalMs?: number;
  listenPort?: number;
  delivery?: Delivery;
  lastPollAt?: string;
  lastError?: string;
  dreaming?: import('./dreaming.js').DreamReport;
  recent: Result[];
  logFile: string;
}
export interface Delivery {
  event: string;
  id?: string;
  at: string;
}
export interface Options {
  projectId: string;
  kind?: Task;
  stateDir?: string;
  pollIntervalMs?: number;
  once?: boolean;
}
export function paths(repo: string, opts: Options) {
  const root = resolve(
    opts.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME ?? join(homedir(), '.superwiki', 'curator'),
    ...repo.toLowerCase().split('/'),
    projectId(opts.projectId),
  );
  return {
    root,
    config: join(root, 'config.json'),
    delivery: join(root, 'delivery.json'),
    log: join(root, 'curator.log'),
    status: join(root, 'status.json'),
    lock: join(root, 'process.lock'),
    resident: join(root, 'resident.json'),
    items: join(root, 'items'),
    checkout: join(root, 'wiki-git'),
  };
}
export async function ensureState(repo: string, opts: Options) {
  const dir = paths(repo, opts);
  await mkdir(dir.items, { recursive: true, mode: 0o700 });
  return dir;
}
