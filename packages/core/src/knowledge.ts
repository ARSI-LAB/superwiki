import { isUtf8 } from 'node:buffer';
import { createReadStream } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative } from 'node:path';
import { defaultHead, git, gitBytes, writeGitBlob, repoSlug, repoURL } from './adapters.js';
import { batchLimit, readGitBlobs } from './git-blobs.js';
import {
  binding,
  checked,
  local,
  locked,
  projectRoot,
  renameLocal,
  readJson,
  sameWikiProject,
  sha,
  writeJson,
  type Project,
} from './local.js';

import { sessionEvidenceDate } from './session-source.js';
import { searchKnowledge } from './wiki-links.js';
import { markdownTitle } from './wiki-format.js';
import { readWikiTree, type WikiBlob } from './wiki-tree.js';
import { trackWikiUsage } from './wiki-usage.js';

type WikiLocation = Pick<Project, 'projectDir' | 'repo' | 'projectId'>;

export interface Snapshot {
  title: string;
  formatPath: string;
  projectId: string;
  repo: string;
  commit: string;
  // The cache may be shared across commits with identical project files and format.md.
  cacheCommit?: string;
  root: string;
  syncedAt: string;
  stale: boolean;
  syncError?: string;
}
export async function snapshotState(p: WikiLocation): Promise<Snapshot | null> {
  const state = await readJson<Snapshot>(await local(p, 'state/current.json'));
  return state &&
    sameWikiProject(state, p) &&
    sha(state.commit) &&
    (state.cacheCommit === undefined || sha(state.cacheCommit))
    ? state
    : null;
}

async function loadSnapshot(
  p: WikiLocation,
  checkout: string,
  commit: string,
  previous?: Snapshot | null,
): Promise<Snapshot> {
  const cache = await local(p, 'cache');
  await mkdir(cache, { recursive: true });
  const files = await readWikiTree(checkout, commit, p.projectId);
  const prior = previous?.cacheCommit ?? previous?.commit;
  const key = prior && prior !== commit && (await matchesTree(join(cache, prior), files)) ? prior : commit;
  if (key === commit) await materialize(checkout, commit, cache, files);
  const root = join(cache, key, p.projectId);
  const marker = await readFile(join(root, 'PROJECT.md'));
  if (!isUtf8(marker) || marker.includes(0)) throw Error('请将 PROJECT.md 保存为 UTF-8 文本。');
  return {
    title: markdownTitle(marker.toString(), p.projectId),
    repo: p.repo,
    projectId: p.projectId,
    formatPath: join(cache, key, 'format.md'),
    commit,
    ...(key !== commit && { cacheCommit: key }),
    root,
    syncedAt: new Date().toISOString(),
    stale: false,
  };
}

async function cachedUnderLock(p: WikiLocation): Promise<Snapshot | null> {
  const state = await snapshotState(p);
  if (!state) return null;
  try {
    const snapshot = await loadSnapshot(p, await local(p, 'wiki-git'), state.commit, state);
    const verified = {
      ...snapshot,
      syncedAt: state.syncedAt,
      stale: !!state.stale,
      ...(state.stale && state.syncError && { syncError: state.syncError }),
    };
    if (verified.cacheCommit !== state.cacheCommit)
      await writeJson(await local(p, 'state/current.json'), verified);
    return verified;
  } catch (error) {
    throw new Error(
      '无法校验或修复已缓存的 Wiki 提交 ' +
        state.commit +
        '：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
}

export async function cached(p: WikiLocation) {
  return locked(await local(p, 'state/sync.lock'), () => cachedUnderLock(p));
}

export async function mirror(p: WikiLocation) {
  const target = await local(p, 'wiki-git');
  await mkdir(target, { recursive: true });
  try {
    await lstat(join(target, '.git'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    if ((await readdir(target)).length) throw new Error('Wiki 检出目录包含未知文件。');
    await git(target, ['init', '--quiet']);
  }
  await checked(target, '.git/config');
  if (relative(target, await projectRoot(target)) !== '') throw new Error('本地 Wiki 检出无效。');
  const remotes = (await git(target, ['remote'])).split('\n');
  if (remotes.includes('origin')) {
    const origin = repoSlug(await git(target, ['config', '--get', 'remote.origin.url']));
    if (origin.toLowerCase() !== p.repo.toLowerCase()) {
      throw new Error('本地 Wiki 检出的远端与项目绑定不符。');
    }
  } else await git(target, ['remote', 'add', 'origin', repoURL(p.repo) + '.git']);
  return target;
}

async function matchesTree(destination: string, files: Map<string, WikiBlob>) {
  let found = 0;
  async function walk(dir: string, prefix: string): Promise<boolean> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix ? prefix + '/' + entry.name : entry.name;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(await walk(path, name))) return false;
      } else {
        const expected = files.get(name);
        if (!entry.isFile() || !expected) return false;
        const stat = await lstat(path);
        if (
          stat.size !== expected.size ||
          (process.platform !== 'win32' && Boolean(stat.mode & 0o100) !== expected.executable)
        )
          return false;
        const hash = createHash(expected.oid.length === 40 ? 'sha1' : 'sha256').update(
          'blob ' + stat.size + '\0',
        );
        if (stat.size < batchLimit) hash.update(await readFile(path));
        else for await (const chunk of createReadStream(path)) hash.update(chunk);
        if (hash.digest('hex') !== expected.oid) return false;
        found++;
      }
    }
    return true;
  }

  try {
    return (await lstat(destination)).isDirectory() && (await walk(destination, '')) && found === files.size;
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code || '')) return false;
    throw err;
  }
}

async function materialize(checkout: string, commit: string, cache: string, files: Map<string, WikiBlob>) {
  const destination = join(cache, commit);
  if (await matchesTree(destination, files)) return;
  const stage = await mkdtemp(join(cache, '.snapshot-'));
  const backup = join(cache, '.replaced-' + randomUUID());
  let moved = false;
  try {
    const entries = Array.from(files, ([name, blob]) => ({ name, ...blob }));
    for (const blob of entries) {
      if (blob.size < batchLimit) continue;
      const file = join(stage, ...blob.name.split('/'));
      await mkdir(dirname(file), { recursive: true });
      await writeGitBlob(checkout, blob, file, blob.executable ? 0o755 : 0o644);
    }
    for await (const [blob, contents] of readGitBlobs(
      checkout,
      entries.filter((b) => b.size < batchLimit),
    )) {
      const file = join(stage, ...blob.name.split('/'));
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, contents, { flag: 'wx', mode: blob.executable ? 0o755 : 0o644 });
    }
    // The replacement is fully staged before moving the incomplete copy aside.
    try {
      await renameLocal(destination, backup);
      moved = true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    try {
      await renameLocal(stage, destination);
    } catch (e) {
      if (moved) await renameLocal(backup, destination);
      throw e;
    }
    if (moved) await rm(backup, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function syncBound(p: WikiLocation) {
  return locked(await local(p, 'state/sync.lock'), async () => {
    const file = await local(p, 'state/current.json');
    const previous = await snapshotState(p);
    const checkout = await mirror(p);
    let fetched = false;
    try {
      const branch = await defaultHead(checkout);
      const ref = 'refs/remotes/origin/' + branch;
      await git(checkout, ['fetch', '--no-tags', 'origin', '+refs/heads/' + branch + ':' + ref]);
      fetched = true;
      const commit = await git(checkout, ['rev-parse', ref]);
      if (!sha(commit)) throw new Error('Git 返回了无效提交标识。');
      const snapshot = await loadSnapshot(p, checkout, commit, previous);
      await writeJson(file, snapshot);
      return snapshot;
    } catch (error) {
      if (!previous) throw error;
      const syncError = error instanceof Error ? error.message : String(error);
      await writeJson(file, { ...previous, stale: true, syncError });
      // Invalid incoming content must remain visible to the caller. Only network failures use offline mode.
      if (!fetched) {
        const fallback = await cachedUnderLock(p);
        if (fallback) return fallback;
      }
      throw error;
    }
  });
}

export async function sync(projectDir: string, fromAgent = false) {
  const project = await binding(projectDir);
  return fromAgent ? trackWikiUsage(project, 'skill', () => syncBound(project)) : syncBound(project);
}
export async function getProject(projectDir: string) {
  const p = await binding(projectDir);
  return {
    ...p,
    draftDir: await local(p, 'drafts'),
    memberDir: p.memberLogin ? await local(p, 'members', p.memberLogin) : undefined,
    snapshot: await cached(p),
  };
}

export async function listKnowledge(projectDir: string, query = '', refresh = false) {
  const p = await binding(projectDir);
  return listTeamKnowledge(p, query, refresh);
}

export async function listTeamKnowledge(p: WikiLocation, query = '', refresh = false) {
  const snapshot = refresh ? await syncBound(p) : ((await cached(p)) ?? (await syncBound(p)));
  const entries: { path: string; title: string; body: string }[] = [];
  const omitted: string[] = [];
  async function walk(dir: string) {
    for (const child of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, child.name);
      if (child.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!child.isFile() || !child.name.toLowerCase().endsWith('.md')) continue;
      const path = relative(snapshot.root, full).split(/[/\\]/).join(posix.sep);
      const bytes = await readFile(full);
      if (!isUtf8(bytes) || bytes.includes(0)) {
        omitted.push(path);
        continue;
      }
      const body = bytes.toString();
      const author = /^members\/([^/]+)\//i.exec(path)?.[1];
      const date = author && sessionEvidenceDate(body);
      const title = markdownTitle(body, child.name);
      entries.push({
        path,
        body,
        title: author ? ['成员经验', author, date, title].filter(Boolean).join(' · ') : title,
      });
    }
  }
  await walk(snapshot.root);
  entries.sort((a, b) =>
    a.path === 'PROJECT.md' ? -1 : b.path === 'PROJECT.md' ? 1 : a.path.localeCompare(b.path),
  );
  return { snapshot, entries: searchKnowledge(entries, query), ...(omitted.length && { omitted }) };
}

export async function snapshotImage(projectDir: string, commit: string, path: string) {
  const p = await binding(projectDir);
  const state = await snapshotState(p);
  if (!state || state.commit !== commit) throw Error('快照版本已变化，请刷新知识库。');
  const extension = path.split('.').at(-1)?.toLowerCase() ?? '';
  const mime: Record<string, string> = {
    png: 'png',
    jpg: 'jpeg',
    jpeg: 'jpeg',
    webp: 'webp',
    gif: 'gif',
    avif: 'avif',
  };
  if (!Object.hasOwn(mime, extension)) return null;
  const repo = await local(p, 'wiki-git');
  const file = (await readWikiTree(repo, commit, p.projectId)).get(p.projectId + '/' + path);
  if (!file || file.size > 8 * 1024 * 1024) return null;
  const bytes = await gitBytes(repo, ['cat-file', 'blob', file.oid]);
  return 'data:image/' + mime[extension] + ';base64,' + bytes.toString('base64');
}
