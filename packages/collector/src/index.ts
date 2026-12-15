import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { binding, githubCodeName, local, locked, readJson, writeJson } from '@superwiki/core';
export { collectorSettings, saveCollectorSettings, type CollectorSettingsInput } from './provider.js';
export { hasKnownCredential, redactExperienceText } from './privacy.js';
export {
  localDraftPreview,
  listDrafts,
  draftListing,
  readDraft,
  saveDraft,
  trashDraft,
  preview,
  previewForPublish,
  publish,
} from './personal-drafts.js';
import {
  checkoutScope,
  confirmScope,
  pendingCandidates,
  saveMaterials,
  consolidateScope,
  scopeOf,
  outcome,
  sourceFile,
  threadWithdrawn,
} from './personal-store.js';
import { ledgerPath, readLedger } from './personal-catalog.js';
import { extract } from './model.js';
import type { Candidate } from './personal-types.js';
export { consolidateProject } from './personal-store.js';
import { renderSession } from './render.js';
import { datedSessionSource, sessionSourceLine } from './source-date.js';
import { codexFiles, readSessionFile, type SessionFile } from './sessions.js';
import { SessionProjects, type SessionProject } from './session-project.js';

export { createProjectSessionList } from './session-index.js';
import { indexedRollout } from './session-index.js';

async function projectSession(projectDir: string, path: string, id?: string) {
  const project = await binding(projectDir);
  const file = await readSessionFile(path);
  if (id !== undefined && file.meta.threadId !== id) throw Error('所选会话已变化，请重新选择。');
  const route = await new SessionProjects(undefined, project).forProject(file.meta);
  if (!route) throw Error('所选会话与当前项目不符，请选择属于当前项目的 Codex 会话。');
  return { route, file };
}

export async function inspectProjectSessionFile(projectDir: string, path: string) {
  const { file } = await projectSession(projectDir, await realpath(path));
  return { id: file.meta.threadId, path: file.path, name: basename(path) };
}

export async function summarizeProjectSession(
  projectDir: string,
  source: string | { id: string; path: string },
) {
  const { route, file } =
    typeof source === 'string'
      ? await projectSession(projectDir, await indexedRollout(source), source)
      : await projectSession(projectDir, source.path, source.id);
  const ready = await prepare(route, file);
  return (await complete([ready]))[0]!;
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
interface Progress {
  completed: Record<string, string | null>;
  sourceKeys?: string[];
  lastVersion?: string;
  ordinal?: number;
  pending?: {
    ordinal: number;
    version: string;
    source: Pick<Candidate, 'session' | 'thread' | 'file' | 'repo' | 'codeProject' | 'commit'>;
    experiences: Pick<Candidate, 'slug' | 'markdown'>[];
  };
}
interface Collection {
  sessionId: string;
  threadId: string;
  status: 'created' | 'updated' | 'empty' | 'unchanged' | 'skipped';
  experiences: { slug: string; sourcePath: string }[];
  draftPath: string | null;
  changeSets: { id: string; files: string[]; reason: string }[];
  conflicts: { id: string; question: string }[];
  reason?: string;
}
interface Prepared {
  project: SessionProject['project'];
  scope: string;
  keys: string[];
  result: Collection;
}
async function prepare(
  { project, remote, codeProject }: SessionProject,
  file: SessionFile,
  signal?: AbortSignal,
): Promise<Prepared> {
  const login = project.memberLogin;
  if (!login) throw Error('当前项目为只读接入，请以成员身份加入团队 Wiki。');
  const { threadId, sessionId } = file.meta;
  const codeRepo = githubCodeName(remote) ?? undefined;
  const key = hash(
    JSON.stringify([project.repo.toLowerCase(), project.projectId, login.toLowerCase(), threadId]),
  );
  const scope = scopeOf({ repo: codeRepo ?? null, codeProject });
  const state = await local(project, 'state', 'collector', key + '.json');
  return locked(state + '.lock', async () => {
    const progress: Progress = (await readJson(state)) ?? { completed: {} };
    const result: Collection = {
      sessionId,
      threadId,
      status: 'empty',
      experiences: [],
      draftPath: null,
      changeSets: [],
      conflicts: [],
    };
    const ready: Prepared = { project, scope, result, keys: [] };
    const finish = async () => {
      const saved = progress.pending!;
      const now = await binding(project.projectDir);
      if (now.repo !== project.repo || now.projectId !== project.projectId || now.memberLogin !== login)
        throw Error('采集期间项目绑定已改变。');
      const keys = await saveMaterials(
        project,
        saved.experiences.map((experience) => ({ ...saved.source, ...experience, version: saved.version })),
      );
      delete progress.pending;
      if (!keys) {
        await writeJson(state, progress);
        return false;
      }
      progress.sourceKeys = keys;
      progress.completed[saved.version] = null;
      progress.lastVersion = saved.version;
      progress.ordinal = Math.max(progress.ordinal ?? 0, saved.ordinal);
      await writeJson(state, progress);
      return true;
    };
    if (progress.pending?.experiences) await finish();
    const ledger = await confirmScope(project, codeRepo ?? null, codeProject);
    if (threadWithdrawn(ledger, scope, threadId)) {
      result.status = 'skipped';
      result.reason = '此会话已撤回，恢复来源后才能继续采集。';
      return ready;
    }
    const rendered = await renderSession(file, signal);
    const inputVersion = (identity: string) =>
      hash(
        JSON.stringify([
          'experience-list-v1',
          identity,
          threadId,
          codeRepo,
          file.meta.branch,
          rendered.version,
        ]),
      );
    const version = inputVersion(scope);
    if (codeRepo && codeProject) {
      const offline = inputVersion(scopeOf({ repo: codeRepo }));
      if (Object.hasOwn(progress.completed, offline)) {
        progress.completed[version] = progress.completed[offline];
        delete progress.completed[offline];
        if (progress.lastVersion === offline) progress.lastVersion = version;
        await writeJson(state, progress);
      }
    }
    if (
      progress.lastVersion === version ||
      Object.hasOwn(progress.completed, version) ||
      (progress.ordinal ?? 0) > file.meta.ordinal
    ) {
      ready.keys = progress.sourceKeys ?? [];
      result.status = 'unchanged';
      return ready;
    }
    const known = new Map(
      Object.values(ledger.runs)
        .map(({ candidate }) => candidate)
        .filter((c) => c.thread === threadId && scopeOf(c) === scope && !ledger.sources[c.key]?.withdrawn)
        .map(({ slug, markdown }) => [slug, markdown]),
    );
    const topics = Array.from(known, ([slug, markdown]) => ({ slug, title: markdown.split('\n', 1)[0] }));
    const experiences = await extract(file, rendered.text, signal, topics);
    const source =
      '来源：Codex 会话 `' + sessionId + '`' + (threadId === sessionId ? '' : '，线程 `' + threadId + '`');
    const datedSource = datedSessionSource(source, rendered.updatedAt, file.mtime);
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
    progress.pending = {
      ordinal: file.meta.ordinal,
      version,
      experiences: experiences.map(({ slug, summary }) => {
        const previous = known.get(slug);
        const undated = summary + '\n\n' + source + '。' + repository + '\n';
        // A newer session timestamp alone should not trigger another Inbox edit.
        const markdown =
          previous?.replace(sessionSourceLine, '$1。') === undated
            ? previous
            : summary + '\n\n' + datedSource + repository + '\n';
        return { slug, markdown };
      }),
      source: {
        session: sessionId,
        thread: threadId,
        file: file.path,
        repo: codeRepo ?? null,
        codeProject,
        commit: file.meta.commit,
      },
    };
    await writeJson(state, progress);

    if (await finish()) ready.keys = progress.sourceKeys ?? [];
    else result.status = 'skipped';
    return ready;
  });
}
async function complete(batch: Prepared[], signal?: AbortSignal) {
  if (!batch.length) return [];
  const { project, scope } = batch[0];
  const path = await ledgerPath(project);
  const before = await readLedger(path);
  const threads = new Map(batch.map((item) => [item.result.threadId, new Set(item.keys)]));
  const keys = new Set(
    Object.values(before.runs)
      .map(({ candidate }) => candidate)
      .filter((c) => threads.has(c.thread) && scopeOf(c) === scope)
      .map((c) => c.key),
  );
  const processed = await consolidateScope(project, scope, keys, signal);
  // A retry can integrate older materials missing from the latest extraction.
  for (const key of processed) threads.get(before.runs[key].candidate.thread)!.add(key);
  const ledger = await readLedger(path);
  return batch.map((item) => {
    const reported = [...threads.get(item.result.threadId)!];
    const runs = reported.map((key) => ledger.runs[key]).filter(Boolean);
    if (!runs.length) return item.result;
    return {
      ...item.result,
      experiences: runs
        .filter(({ candidate }) => !ledger.sources[candidate.key]?.withdrawn)
        .map(({ candidate }) => ({ slug: candidate.slug, sourcePath: sourceFile(path, candidate) })),
      ...outcome(ledger, runs),
      ...(!reported.some((key) => processed.has(key)) ? { status: 'unchanged' as const } : {}),
    };
  });
}
export async function collectSession(path: string, signal?: AbortSignal) {
  const file = await readSessionFile(path, signal);
  const ready = await prepare(await new SessionProjects(signal).get(file.meta), file, signal);
  return (await complete([ready], signal))[0];
}

async function discoverSessions(projectDir: string, threshold: number, signal?: AbortSignal) {
  const project = await binding(projectDir),
    projects = new SessionProjects(signal, project);
  if (!Number.isFinite(threshold)) throw Error('会话发现起点不是有效时间。');
  const latest = new Map<string, SessionFile>();
  const failures: string[] = [];
  for await (const path of codexFiles(signal)) {
    let file: SessionFile;
    try {
      if ((await stat(path)).mtimeMs < threshold) continue;
      file = await readSessionFile(path, signal);
      if (!(await projects.forProject(file.meta))) continue;
    } catch (error) {
      signal?.throwIfAborted();
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' ||
        (error as Error).message.includes('session_meta')
      )
        continue;
      failures.push('无法核对会话文件 ' + hash(path).slice(0, 10) + ' 的归属');
      continue;
    }
    const old = latest.get(file.meta.threadId);
    if (
      !old ||
      file.meta.ordinal > old.meta.ordinal ||
      (file.meta.ordinal === old.meta.ordinal && file.mtime > old.mtime)
    )
      latest.set(file.meta.threadId, file);
  }
  return { project, projects, latest, failures };
}

function failureReason(error: unknown) {
  const detail = String(error).match(
    /Codex JSONL 第 \d+ 行格式无效|Codex 续写历史的边界无效|缺少 Codex 续写引用的历史分段|\b[45]\d\d\b/,
  )?.[0];
  return detail ? '（' + detail + '）' : '';
}

export async function collectRecentSessions(projectDir: string, since: string, signal?: AbortSignal) {
  const { project, projects, latest, failures } = await discoverSessions(
    projectDir,
    Date.parse(since),
    signal,
  );
  let canShare = !failures.length;
  const failedThreads = new Set<string>();
  const batches = new Map<string, Prepared[]>(),
    results = new Map<string, Collection>();
  for (const file of latest.values()) {
    try {
      const ready = await prepare(await projects.get(file.meta), file, signal);
      // Keep discovery order even when several code projects are consolidated in separate batches.
      results.set(ready.result.threadId, ready.result);
      const batch = batches.get(ready.scope) ?? [];
      batch.push(ready);
      batches.set(ready.scope, batch);
    } catch (error) {
      signal?.throwIfAborted();
      failedThreads.add(file.meta.threadId);
      const reason = failureReason(error);
      if (!reason) canShare = false;
      failures.push('会话 ' + hash(file.meta.threadId).slice(0, 10) + ' 整理失败' + reason);
    }
  }
  // A successful extraction can outlive the rollout file or the scan window.
  // Resume those sources only on scheduled/bulk runs, never on single-thread requests.
  if (project.memberLogin) {
    const scope = await checkoutScope(project, true);
    const ledger = await readLedger(await ledgerPath(project));
    const pending = new Map<string, Prepared>();
    for (const c of pendingCandidates(ledger, scope)) {
      if (latest.has(c.thread)) continue;
      let item = pending.get(c.thread);
      if (!item) {
        item = {
          project,
          scope,
          keys: [],
          result: {
            threadId: c.thread,
            sessionId: c.session,
            status: 'unchanged',
            experiences: [],
            draftPath: null,
            changeSets: [],
            conflicts: [],
          },
        };
        pending.set(c.thread, item);
        results.set(c.thread, item.result);
      }
      item.keys.push(c.key);
    }
    if (pending.size) batches.set(scope, [...(batches.get(scope) ?? []), ...pending.values()]);
  }
  for (const batch of batches.values()) {
    try {
      for (const result of await complete(batch, signal)) results.set(result.threadId, result);
    } catch (error) {
      signal?.throwIfAborted();
      canShare = false;
      for (const item of batch) results.delete(item.result.threadId);
      failures.push('本轮经验整合失败' + failureReason(error));
    }
  }
  const blocked = new Set<string>();
  if (failedThreads.size) {
    const ledger = await readLedger(await ledgerPath(project));
    for (const group of Object.values(ledger.groups))
      if (group.keys.some((key) => failedThreads.has(ledger.runs[key].candidate.thread)))
        blocked.add(group.id);
  }
  return { sessions: [...results.values()], failures, blocked, canShare };
}
