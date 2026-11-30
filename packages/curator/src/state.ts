import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { mkdir, readFile, open, stat, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';

export { writeJson as storeJson } from '@superwiki/core';
import type { Mode, PublicConfig } from './config.js';

export type Kind = 'submission' | 'bounty';
export type Task = Kind | 'reviewSkill' | 'dreaming';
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
  activeMode?: Mode | 'daily' | 'mixed';
  history?: Partial<
    Record<Task, { lastRun?: string; lastScan?: string; lastManual?: string; nextScan?: string }>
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
  kind?: Task;
  stateDir?: string;
  pollIntervalMs?: number;
  once?: boolean;
}
export function paths(repo: string, opts: Options) {
  const root = resolve(
    opts.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME ?? join(homedir(), '.superwiki', 'curator'),
    ...repo.toLowerCase().split('/'),
  );
  return {
    root,
    config: join(root, 'config.json'),
    delivery: join(root, 'delivery.json'),
    log: join(root, 'curator.log'),
    status: join(root, 'status.json'),
    lock: join(root, 'process.lock'),
    items: join(root, 'items'),
    checkout: join(root, 'wiki-git'),
  };
}
export function digest(data: unknown) {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
export async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
}
interface Owner {
  once?: boolean;
  configuring?: boolean;
  pid: number;
  token: string;
  startedAt: string;
}
function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
export async function owner(file: string) {
  try {
    const value = await readJson<Owner>(file);
    return value && alive(value.pid) ? value : undefined;
  } catch (error) {
    if (error instanceof SyntaxError) return;
    throw error;
  }
}
// Exclusive creation also covers simultaneous starts by CLI and Electron.
export async function acquire(file: string, configuring = false, once = false) {
  const token = randomUUID();
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const fh = await open(file, 'wx', 0o600);
      try {
        await fh.writeFile(
          JSON.stringify({ token, configuring, once, pid: process.pid, startedAt: new Date().toISOString() }),
        );
      } finally {
        await fh.close();
      }
      return async () => {
        if ((await readJson<Owner>(file))?.token === token) await unlink(file);
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const current = await owner(file);
      if (current?.configuring) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        continue;
      }
      if (current) return;
      try {
        const info = await stat(file);
        if (Date.now() - info.mtimeMs >= 1200) await unlink(file);
      } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error('未能取得 Curator 进程锁');
}
export async function ensureState(repo: string, opts: Options) {
  const dir = paths(repo, opts);
  await mkdir(dir.items, { recursive: true, mode: 0o700 });
  return dir;
}
