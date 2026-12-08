import { readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { findBinding, git } from '@superwiki/core';
import { traceHome } from './sessions.js';

function within(root: string, path: string) {
  const rest = relative(root, path);
  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep);
}

async function openIndex() {
  const home = traceHome();
  const names = await readdir(home).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const name = names
    .filter((n) => /^state_\d+\.sqlite$/.test(n))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
  if (!name) throw Error('找不到本机 Codex 会话索引，可以在原会话复制并使用提示词。');
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(join(home, name), { readOnly: true });
}

export async function recentProjectSessions(projectDir: string, limit = 50) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('无效的会话数量。');
  const worktrees = (await git(projectDir, ['worktree', 'list', '--porcelain', '-z']))
    .split('\0')
    .filter((x) => x.startsWith('worktree '))
    .map((x) => x.slice(9));
  const root = await realpath(projectDir);
  const roots = new Set([root, projectDir]);
  for (const dir of worktrees) {
    if (!roots.has(dir) && !(await findBinding(dir).catch(() => true))) roots.add(dir);
  }
  const db = await openIndex();
  try {
    const folders = db.prepare('SELECT DISTINCT cwd FROM threads WHERE archived=0').all();
    const dirs: string[] = [];
    for (const { cwd } of folders) {
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) continue;
      if (roots.has(cwd)) dirs.push(cwd);
      else if ([...roots].some((dir) => within(dir, cwd))) {
        const top = await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => null);
        if (top && roots.has(top)) dirs.push(cwd);
      }
    }
    if (!dirs.length) return [];
    const columns = new Set(
      db
        .prepare('PRAGMA table_info(threads)')
        .all()
        .map((row) => row.name),
    );
    const title = columns.has('name') ? "COALESCE(NULLIF(name,''),title)" : 'title';
    const updated = columns.has('updated_at_ms')
      ? 'COALESCE(updated_at_ms, updated_at*1000)'
      : 'updated_at*1000';
    return db
      .prepare(
        `SELECT id, ${title} AS title, ${updated} AS updated FROM threads
      WHERE archived=0 AND source NOT LIKE '%subagent%' AND agent_role IS NULL
      AND cwd IN (SELECT value FROM json_each(?))
      ORDER BY updated DESC,id DESC LIMIT ?`,
      )
      .all(JSON.stringify(dirs), limit)
      .map((row) => ({
        id: String(row.id),
        title: String(row.title || row.id)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 160),
        updated: new Date(Number(row.updated)).toISOString(),
      }));
  } finally {
    db.close();
  }
}

export async function indexedRollout(id: string) {
  const db = await openIndex();
  let path;
  try {
    path = db
      .prepare(
        "SELECT rollout_path FROM threads WHERE id=? AND archived=0 AND source NOT LIKE '%subagent%' AND agent_role IS NULL",
      )
      .get(id)?.rollout_path;
  } finally {
    db.close();
  }
  if (typeof path !== 'string') throw Error('这条会话已归档或移除，请重新打开列表。');
  const root = await realpath(join(traceHome(), 'sessions'));
  const file = await realpath(path)
    .catch(() => realpath(path + '.zst'))
    .catch(() => null);
  if (!file || !within(root, file)) throw Error('找不到当前会话文件，请重新打开列表。');
  return file;
}
