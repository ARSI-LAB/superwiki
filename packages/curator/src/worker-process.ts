import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, stat, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { locked } from '@superwiki/core';
import { setTimeout as wait } from 'node:timers/promises';
import { readJson } from './runtime-files.js';

export async function spawnWorker(args: string[], logFile: string, cwd?: string) {
  const entry = process.env.SUPERWIKI_CURATOR_ENTRY ?? fileURLToPath(new URL('./run.js', import.meta.url));
  const log = await open(logFile, 'a', 0o600);
  try {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', log.fd, log.fd],
      env: { ...process.env, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
    });
    type Exit = { code: number | null; error?: Error };
    let exit: Exit | undefined;
    const finished = new Promise<Exit>((done) => {
      child.once('error', (error) => {
        exit = { code: null, error };
        done(exit);
      });
      child.once('exit', (code) => {
        exit = { code };
        done(exit);
      });
    });
    return {
      finished,
      get exit() {
        return exit;
      },
      detach: () => child.unref(),
    };
  } finally {
    await log.close();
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
export async function readOwner(file: string) {
  try {
    return await readJson<Owner>(file);
  } catch (error) {
    // Another process may have created the lease but not yet written its contents.
    if (error instanceof SyntaxError) return;
    throw error;
  }
}
export async function owner(file: string) {
  const value = await readOwner(file);
  return value && alive(value.pid) ? value : undefined;
}
// Exclusive creation also covers simultaneous starts by CLI and Electron.
export interface WorkerLease {
  token: string;
  startedAt: string;
  release(): Promise<void>;
}

export async function acquire(
  file: string,
  mode: 'resident' | 'once' | 'configuring' = 'resident',
): Promise<WorkerLease | undefined> {
  const token = randomUUID();
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const fh = await open(file, 'wx', 0o600);
      const startedAt = new Date().toISOString();
      try {
        await fh.writeFile(
          JSON.stringify({
            token,
            configuring: mode === 'configuring',
            once: mode === 'once',
            pid: process.pid,
            startedAt,
          }),
        );
      } finally {
        await fh.close();
      }
      return {
        token,
        startedAt,
        async release() {
          if ((await readJson<Owner>(file))?.token === token) await unlink(file);
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const current = await owner(file);
      if (current?.configuring) {
        await wait(50);
        continue;
      }
      if (current) return;
      try {
        const info = await stat(file);
        if (Date.now() - info.mtimeMs >= 1200) {
          // A second recovery must recheck under the guard before unlinking a successor's lease.
          await locked(file + '.recovery', async () => {
            const latest = await stat(file);
            if (Date.now() - latest.mtimeMs >= 1200 && !(await owner(file))) await unlink(file);
          });
        }
      } catch (missing) {
        if ((missing as NodeJS.ErrnoException).code !== 'ENOENT') throw missing;
      }
      await wait(100);
    }
  }
  throw new Error('未能取得 Curator 进程锁');
}
