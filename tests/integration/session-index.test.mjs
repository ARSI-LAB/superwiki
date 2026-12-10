import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { createProjectSessionList } from '../../packages/collector/dist/index.js';

const exec = promisify(execFile);

test(
  'Windows 扩展路径下的 Codex 会话仍会出现在项目历史列表',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), 'superwiki-session-index-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 6 }));
    const project = path.join(root, 'project');
    const trace = path.join(root, 'trace');
    await Promise.all([mkdir(project), mkdir(trace)]);
    await exec('git', ['init', '-q'], { cwd: project });

    const updated = Date.now();
    const db = new DatabaseSync(path.join(trace, 'state_5.sqlite'));
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        title TEXT,
        name TEXT,
        cwd TEXT,
        archived INTEGER,
        source TEXT,
        agent_role TEXT,
        updated_at_ms INTEGER,
        updated_at INTEGER
      )
    `);
    db.prepare(
      'INSERT INTO threads (id,title,name,cwd,archived,source,agent_role,updated_at_ms) VALUES (?,?,?,?,?,?,?,?)',
    ).run(
      'extended-path-thread',
      'fallback title',
      '扩展路径会话',
      path.toNamespacedPath(project),
      0,
      'vscode',
      null,
      updated,
    );
    db.close();

    const previous = process.env.SUPERWIKI_CODEX_TRACE_HOME;
    process.env.SUPERWIKI_CODEX_TRACE_HOME = trace;
    t.after(() => {
      if (previous === undefined) delete process.env.SUPERWIKI_CODEX_TRACE_HOME;
      else process.env.SUPERWIKI_CODEX_TRACE_HOME = previous;
    });

    assert.deepEqual(await createProjectSessionList(project)(), {
      hasMore: false,
      rows: [
        {
          id: 'extended-path-thread',
          title: '扩展路径会话',
          updated: new Date(updated).toISOString(),
        },
      ],
    });
  },
);
