import { readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, normalize, relative, sep } from 'node:path';
import { traceHome } from './sessions.js';

export function normalizeSessionPath(value: string) {
  if (/^\\\\\?\\UNC\\/i.test(value)) return '\\\\' + value.slice(8);
  if (/^\\\\\?\\[a-z]:\\/i.test(value)) return value.slice(4);
  return value;
}

export function sessionPathVariants(value: string) {
  const plain = normalize(normalizeSessionPath(value));
  const variants = new Set([plain]);
  if (/^[a-z]:\\/i.test(plain)) variants.add('\\\\?\\' + plain);
  else if (/^\\\\[^\\]/.test(plain)) variants.add('\\\\?\\UNC\\' + plain.slice(2));
  return [...variants];
}

function within(root: string, path: string) {
  const rest = relative(normalizeSessionPath(root), normalizeSessionPath(path));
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
  if (!name) throw Error('找不到本机 Codex 会话索引。');
  const { DatabaseSync } = await import('node:sqlite');
  return new DatabaseSync(join(home, name), { readOnly: true });
}

interface SessionCursor {
  updated: number;
  id: string;
}

const pageSize = 50;

const mainSessions = "archived=0 AND source NOT LIKE '%subagent%' AND agent_role IS NULL";

type SessionIndex = Awaited<ReturnType<typeof openIndex>>;

async function sessionScope(db: SessionIndex, projectDir: string, columns: ReadonlySet<unknown>) {
  const root = await realpath(projectDir).catch(() => projectDir);
  const roots = JSON.stringify([...new Set([projectDir, root].flatMap(sessionPathVariants))]);
  const hasCatalog =
    columns.has('project_id') &&
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM sqlite_schema WHERE type='table' AND name IN ('projects', 'project_roots')",
      )
      .get()?.count === 2;
  const ids = hasCatalog
    ? db
        .prepare(
          `SELECT roots.project_id FROM project_roots AS roots JOIN projects ON projects.id = roots.project_id
          GROUP BY roots.project_id
          HAVING MIN(roots.path IN (SELECT value FROM json_each(?))) = 1`,
        )
        .all(roots)
        .map((row) => String(row.project_id))
    : null;
  return { roots, ids };
}

export function createProjectSessionList(projectDir: string) {
  let scope: Awaited<ReturnType<typeof sessionScope>> | undefined;
  let cursor: SessionCursor | undefined;

  return async (more = false) => {
    if (more && !cursor) return { rows: [], hasMore: false };
    const before = more ? cursor : undefined;
    const db = await openIndex();
    try {
      const columns = new Set(
        db
          .prepare('PRAGMA table_info(threads)')
          .all()
          .map((row) => row.name),
      );
      scope ??= await sessionScope(db, projectDir, columns);
      const title = columns.has('name') ? "COALESCE(NULLIF(name,''),title)" : 'title';
      const updated = columns.has('updated_at_ms')
        ? 'COALESCE(updated_at_ms, updated_at*1000)'
        : 'updated_at*1000';
      const cwd = 'cwd IN (SELECT value FROM json_each(?))';
      const filter = scope.ids
        ? `((project_id IS NULL AND ${cwd}) OR project_id IN (SELECT value FROM json_each(?)))`
        : cwd;
      const args = scope.ids ? [scope.roots, JSON.stringify(scope.ids)] : [scope.roots];
      const batch = db
        .prepare(
          `SELECT id, ${title} AS title, ${updated} AS updated FROM threads
          WHERE ${mainSessions} AND ${filter}
          AND (? IS NULL OR (${updated}, id) < (?, ?))
          ORDER BY updated DESC,id DESC LIMIT ?`,
        )
        .all(...args, before?.updated ?? null, before?.updated ?? null, before?.id ?? null, pageSize + 1);
      const last = batch[pageSize - 1];
      cursor =
        batch.length > pageSize && last ? { updated: Number(last.updated), id: String(last.id) } : undefined;
      return {
        hasMore: !!cursor,
        rows: batch.slice(0, pageSize).map((row) => ({
          id: String(row.id),
          title: String(row.title || row.id)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 160),
          updated: new Date(Number(row.updated)).toISOString(),
        })),
      };
    } finally {
      db.close();
    }
  };
}

export async function indexedRollout(id: string) {
  const db = await openIndex();
  let path;
  try {
    path = db
      .prepare(`SELECT rollout_path FROM threads WHERE id=? AND ${mainSessions}`)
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
