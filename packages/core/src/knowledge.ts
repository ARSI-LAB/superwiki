import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative } from 'node:path';
import { defaultHead, git, gitBytes, repoSlug, repoURL } from './adapters.js';
import { readGitBlobs } from './git-blobs.js';
import {
  binding,
  checked,
  local,
  locked,
  projectRoot,
  renameLocal,
  readJson,
  sha,
  writeJson,
  type Project,
} from './local.js';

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
  root: string;
  syncedAt: string;
  stale: boolean;
  syncError?: string;
}
export async function snapshotState(p: WikiLocation): Promise<Snapshot | null> {
  const state = await readJson<Snapshot>(await local(p, 'state/current.json'));
  return state?.repo === p.repo && state.projectId === p.projectId && sha(state.commit) ? state : null;
}

async function cachedUnderLock(p: WikiLocation): Promise<Snapshot | null> {
  const state = await snapshotState(p);
  if (!state) return null;
  const cache = await local(p, 'cache');
  await mkdir(cache, { recursive: true });
  try {
    const checkout = await local(p, 'wiki-git');
    await materialize(checkout, state.commit, cache, await readWikiTree(checkout, state.commit, p.projectId));
  } catch (error) {
    throw new Error(
      '无法校验或修复已缓存的 Wiki 提交 ' +
        state.commit +
        '：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  const root = join(cache, state.commit, p.projectId);
  return {
    title: markdownTitle(await readFile(join(root, 'PROJECT.md'), 'utf8'), p.projectId),
    repo: p.repo,
    projectId: p.projectId,
    formatPath: join(cache, state.commit, 'format.md'),
    commit: state.commit,
    syncedAt: state.syncedAt,
    root,
    stale: !!state.stale,
    ...(state.stale && state.syncError && { syncError: state.syncError }),
  };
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
        if (process.platform !== 'win32' && Boolean((await lstat(path)).mode & 0o100) !== expected.executable)
          return false;
        const data = await readFile(path);
        const actual = createHash(expected.oid.length === 40 ? 'sha1' : 'sha256')
          .update('blob ' + data.length + '\0')
          .update(data)
          .digest('hex');
        if (actual !== expected.oid) return false;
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
    for await (const [blob, contents] of readGitBlobs(checkout, entries)) {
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
    const checkout = await mirror(p);
    let branch: string;
    try {
      branch = await defaultHead(checkout);
      const ref = 'refs/heads/' + branch;
      await git(checkout, ['fetch', '--no-tags', 'origin', '+' + ref + ':refs/remotes/origin/' + branch]);
    } catch (e) {
      const previous = await cachedUnderLock(p);
      if (!previous) throw e;
      previous.stale = true;
      previous.syncError = e instanceof Error ? e.message : String(e);
      await writeJson(await local(p, 'state/current.json'), previous);
      return previous;
    }
    const ref = 'refs/remotes/origin/' + branch;
    const commit = await git(checkout, ['rev-parse', ref]);
    if (!sha(commit)) throw new Error('Git 返回了无效提交标识。');
    const cache = await local(p, 'cache');
    await mkdir(cache, { recursive: true });
    await materialize(checkout, commit, cache, await readWikiTree(checkout, commit, p.projectId));
    const root = join(cache, commit, p.projectId);
    const snapshot: Snapshot = {
      title: markdownTitle(await readFile(join(root, 'PROJECT.md'), 'utf8'), p.projectId),
      repo: p.repo,
      projectId: p.projectId,
      commit,
      root,
      formatPath: join(cache, commit, 'format.md'),
      syncedAt: new Date().toISOString(),
      stale: false,
    };
    await writeJson(await local(p, 'state/current.json'), snapshot);
    return snapshot;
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
  async function walk(dir: string) {
    for (const child of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, child.name);
      if (child.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!child.isFile() || !child.name.toLowerCase().endsWith('.md')) continue;
      const path = relative(snapshot.root, full).split(/[/\\]/).join(posix.sep);
      const body = await readFile(full, 'utf8');
      const author = /^members\/([^/]+)\//i.exec(path)?.[1];
      const date = author && /^thread_id: [^\n]+\nupdated_at: (\d{4}-\d{2}-\d{2})/.exec(body)?.[1];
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
  return { snapshot, entries: searchKnowledge(entries, query) };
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
