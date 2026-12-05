import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  binding,
  githubCodeName,
  local,
  locked,
  readJson,
  saveCollectedDraft,
  writeJson,
  type CollectedDraft,
} from '@superwiki/core';
import { extract } from './model.js';
import { renderSession } from './render.js';
import { codexFiles, readSessionFile, type SessionFile } from './sessions.js';
import { SessionProjects, type SessionProject } from './session-project.js';

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
interface Progress {
  completed: Record<string, string | null>;
  draft?: CollectedDraft;
  summaryHash?: string;
  pending?: { version: string; markdown: string; slug: string; target?: CollectedDraft };
}
export interface Collection {
  sessionId: string;
  threadId: string;
  status: 'created' | 'updated' | 'empty' | 'unchanged';
  draftPath: string | null;
}
async function collectBound(
  { project, remote, codeProject }: SessionProject,
  file: SessionFile,
  signal?: AbortSignal,
): Promise<Collection> {
  const login = project.memberLogin;
  if (!login) throw Error('当前项目为只读接入，请以成员身份加入团队 Wiki。');
  const { threadId, sessionId } = file.meta;
  const codeRepo = githubCodeName(remote) ?? undefined;
  const key = hash(JSON.stringify([project.repo.toLowerCase(), login.toLowerCase(), threadId]));
  const state = await local(project, 'state', 'collector', key + '.json');
  const inbox = await local(project, 'members', login, 'inbox');
  const result = (status: Collection['status'], id: string | null): Collection => ({
    sessionId,
    threadId,
    status,
    draftPath: id ? join(inbox, id + '.md') : null,
  });
  return locked(state + '.lock', async () => {
    signal?.throwIfAborted();
    const progress: Progress = (await readJson<Progress>(state)) ?? { completed: {} };
    async function finish(): Promise<Collection> {
      const pending = progress.pending!;
      const { version, markdown, slug } = pending;
      signal?.throwIfAborted();
      const now = await binding(project.projectDir);
      if (now.repo !== project.repo || now.memberLogin !== login)
        throw Error('采集期间项目绑定已改变，请重新执行。');
      let status: Collection['status'] = 'empty',
        dest: string | null = null;
      if (markdown) {
        const old = progress.draft,
          summaryHash = hash(markdown);
        if (summaryHash === progress.summaryHash && old) {
          status = 'unchanged';
          dest = old.id;
        } else {
          const id = old?.id ?? 'experience-' + hash(threadId).slice(0, 16) + '-' + slug.slice(0, 60);
          progress.draft = await saveCollectedDraft(project, id, markdown, version, old, {
            target: pending.target,
            prepare: async (target) => {
              pending.target = target;
              await writeJson(state, progress);
            },
          });
          progress.summaryHash = summaryHash;
          dest = progress.draft.id;
          status = old?.id === dest ? 'updated' : 'created';
        }
      }
      progress.completed[version] = dest;
      delete progress.pending;
      await writeJson(state, progress);
      return result(status, dest);
    }
    const resumed = progress.pending?.version;
    const recovered = progress.pending ? await finish() : undefined;
    const rendered = await renderSession(file, signal);
    const version = hash(
      JSON.stringify([
        threadId,
        sessionId,
        codeRepo,
        basename(file.meta.cwd.replaceAll('\\', '/')),
        file.meta.branch,
        rendered,
      ]),
    );
    if (resumed === version && recovered) return recovered;
    if (Object.hasOwn(progress.completed, version)) return result('unchanged', progress.completed[version]);
    const experience = await extract(file, rendered, signal);
    const source =
      '来源：Codex 会话 `' +
      sessionId +
      '`' +
      (threadId === sessionId ? '' : '，线程 `' + threadId + '`') +
      '。';
    let repository = '';
    if (codeRepo) {
      const url = 'https://github.com/' + codeRepo;
      repository = '\n\n代码仓库：[' + codeRepo + '](' + url + ')。';
      if (!file.meta.remote) repository += '仓库地址取自当前本地检出。';
      if (file.meta.commit)
        repository +=
          '会话起始提交：[' +
          file.meta.commit.slice(0, 12) +
          '](' +
          url +
          '/commit/' +
          file.meta.commit +
          ')。';
      repository += codeProject
        ? '所属代码项目：[' +
          codeProject.name +
          '](https://github.com/' +
          codeProject.name +
          ')（`github.com:' +
          codeProject.id +
          '`）。'
        : '所属代码项目待核实。';
    }
    const markdown = experience.summary
      ? experience.summary.trimEnd() + '\n\n' + source + repository + '\n'
      : '';
    progress.pending = { version, markdown, slug: experience.slug };
    await writeJson(state, progress);
    return finish();
  });
}

export async function collectSession(path: string, signal?: AbortSignal) {
  const file = await readSessionFile(path, signal);
  return collectBound(await new SessionProjects(signal).get(file.meta), file, signal);
}

export async function collectRecentSessions(projectDir: string, since: string, signal?: AbortSignal) {
  const project = await binding(projectDir),
    projects = new SessionProjects(signal, project);
  const threshold = Date.parse(since);
  if (!Number.isFinite(threshold)) throw Error('会话发现起点不是有效时间。');
  const latest = new Map<string, SessionFile>();
  for await (const path of codexFiles(signal)) {
    const info = await stat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
      return null;
    });
    if (!info || info.mtimeMs < threshold) continue;
    const file = await readSessionFile(path, signal).catch((error: Error) => {
      signal?.throwIfAborted();
      if (error.message.includes('session_meta')) return null;
      throw error;
    });
    if (!file || !(await projects.forProject(file.meta))) continue;
    const old = latest.get(file.meta.threadId);
    if (
      !old ||
      file.meta.ordinal > old.meta.ordinal ||
      (file.meta.ordinal === old.meta.ordinal && file.mtime > old.mtime)
    )
      latest.set(file.meta.threadId, file);
  }
  const results: Collection[] = [],
    failures: string[] = [];
  for (const file of latest.values()) {
    try {
      results.push(await collectBound(await projects.get(file.meta), file, signal));
    } catch (error) {
      signal?.throwIfAborted();
      failures.push(file.meta.threadId + '：' + (error as Error).message);
    }
  }
  if (failures.length) throw Error(failures.join('\n'));
  return results;
}
