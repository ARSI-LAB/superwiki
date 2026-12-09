import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { binding, local, type Project } from './local.js';

type UsageSource = 'skill' | 'assistant';
type UsageResult = 'success' | 'cached' | 'failed';
const weekMs = 7 * 24 * 60 * 60 * 1000;

async function usageDatabase<T>(project: Project, action: (db: DatabaseSync) => T): Promise<T> {
  const file = await local(project, 'state/wiki-usage.sqlite');
  await mkdir(dirname(file), { recursive: true });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { timeout: 500 });
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS calls (
        id INTEGER PRIMARY KEY,
        time INTEGER NOT NULL,
        source TEXT NOT NULL,
        result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS calls_time ON calls (time);
    `);
    return action(db);
  } finally {
    db.close();
  }
}

export async function wikiUsage(projectDir: string) {
  return usageDatabase(await binding(projectDir), (db) => {
    const since = Date.now() - weekMs;
    const row = db
      .prepare("SELECT count(*) AS count FROM calls WHERE source = 'skill' AND time >= ?")
      .get(since);
    return Number(row?.count ?? 0);
  });
}

export async function trackWikiUsage<T extends { stale: boolean }>(
  project: Project,
  source: UsageSource,
  run: () => Promise<T>,
): Promise<T> {
  let result: UsageResult = 'failed';
  try {
    const response = await run();
    result = response.stale ? 'cached' : 'success';
    return response;
  } finally {
    // A local statistics failure must not change the outcome of the Wiki call.
    await usageDatabase(project, (db) =>
      db.prepare('INSERT INTO calls (time, source, result) VALUES (?, ?, ?)').run(Date.now(), source, result),
    ).catch(() => {});
  }
}
