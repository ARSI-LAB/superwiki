import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { readJson } from './runtime-files.js';
import { spawnWorker, owner } from './worker-process.js';
import {
  workerPaths,
  type MemberTask as Task,
  type WorkerPaths,
  type MemberPaths,
  type MemberProgress,
} from './member-state.js';

export async function launchMemberWorker(member: MemberPaths, task: Task, once = false) {
  const p = workerPaths(member, task);
  await mkdir(p.root, { recursive: true, mode: 0o700 });
  if (await owner(p.lock)) return;
  const readyFile = p.ready;
  const previousReady = await readJson<string>(readyFile);
  const logFile = join(member.root, 'assistant.log');
  const child = await spawnWorker(
    [
      '--repo',
      member.project.repo,
      '--project-id',
      member.project.projectId,
      '--member-project',
      member.project.projectDir,
      '--member-login',
      member.project.memberLogin,
      '--member-task',
      task,
      ...(once ? ['--once'] : []),
    ],
    logFile,
  );
  child.detach();
  for (let i = 0; i < 100; i++) {
    if (child.exit?.error) throw child.exit.error;
    const ready = await readJson<string>(readyFile);
    if (ready && ready !== previousReady) return;
    if (child.exit) break;
    await wait(80);
  }
  throw Error((await readJson<MemberProgress>(p.progress))?.error || '助手无法启动，请查看 ' + logFile);
}

export async function stopMemberWorker(p: WorkerPaths) {
  if (!(await owner(p.lock))) return;
  // Workers check this flag even while a Codex task is in progress.
  await writeFile(p.stop, '', { mode: 0o600 });
  for (let i = 0; i < 120 && (await owner(p.lock)); i++) await wait(100);
  if (await owner(p.lock)) throw Error('助手正在停止，请稍后重试。');
}
