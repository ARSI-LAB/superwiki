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
  maybeRead,
  projectRoot,
  renameLocal,
  readJson,
  sha,
  writeJson,
  type Project,
} from './local.js';

import { isMemberInbox, markdownTitle, validWikiSegment } from './wiki-format.js';

type WikiLocation = Pick<Project, 'projectDir' | 'repo'>;

export interface Snapshot {
  repo: string;
  commit: string;
  root: string;
  syncedAt: string;
  stale: boolean;
}
async function cachedUnderLock(p: WikiLocation): Promise<Snapshot | null> {
  const state = await readJson<Snapshot>(await local(p, 'state/current.json'));
  if (!state || state.repo !== p.repo || !sha(state.commit)) return null;
  const cache = await local(p, 'cache');
  await mkdir(cache, { recursive: true });
  try {
    await materialize(await local(p, 'wiki-git'), state.commit, cache);
  } catch (error) {
    throw new Error(
      '无法校验或修复已缓存的 Wiki 提交 ' +
        state.commit +
        '：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  const root = join(cache, state.commit, 'wiki');
  return { repo: p.repo, commit: state.commit, syncedAt: state.syncedAt, root, stale: !!state.stale };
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
      if (await maybeRead(await local(p, 'config.json')))
        throw new Error('本地 Wiki 检出的远端与项目绑定不符。');
      // An interrupted first join can leave an origin before it creates a binding.
      await git(target, ['remote', 'set-url', 'origin', repoURL(p.repo) + '.git']);
    }
  } else await git(target, ['remote', 'add', 'origin', repoURL(p.repo) + '.git']);
  return target;
}

export async function checkFormat(checkout: string, ref: string) {
  let version;
  try {
    const item = await git(checkout, ['ls-tree', ref, '--', 'superwiki.json']);
    if (!/^100644 blob /.test(item)) throw new Error();
    version = JSON.parse(await git(checkout, ['show', ref + ':superwiki.json'])).formatVersion;
  } catch {
    throw new Error('Wiki 缺少可读的 superwiki.json，需要 formatVersion 1。');
  }
  if (version !== 1)
    throw new Error('此 Wiki 的 formatVersion 为 ' + String(version) + '，当前客户端仅支持版本 1。');
}

interface WikiBlob {
  oid: string;
  size: number;
  executable: boolean;
}

export class InvalidWikiTree extends Error {}

export async function readWikiTree(checkout: string, commit: string) {
  const files = new Map<string, WikiBlob>();
  const entries = (await gitBytes(checkout, ['ls-tree', '-rzl', commit, '--', 'wiki']))
    .toString()
    .split('\0')
    .filter(Boolean);
  const keys = new Map<string, string>();
  for (const entry of entries) {
    if (isMemberInbox(entry.slice(entry.indexOf('\t') + 1))) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40,64}) +(\d+)\t(wiki\/.+)$/s.exec(entry);
    if (!match) throw new InvalidWikiTree('正式知识只支持普通文件。');
    const name = match[3]!;
    const parts = name.split('/');
    for (let i = 0; i < parts.length; i++) {
      const segment = parts[i]!;
      if (!validWikiSegment(segment)) throw new InvalidWikiTree('知识库含无效路径：' + name);
      const prefix = parts.slice(0, i + 1).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      if (keys.has(key) && keys.get(key) !== prefix)
        throw new InvalidWikiTree(
          '知识库路径存在大小写或 Unicode 规范化冲突：' + keys.get(key) + ' / ' + prefix,
        );
      keys.set(key, prefix);
    }
    files.set(name, { oid: match[1]!, size: Number(match[2]), executable: entry.startsWith('100755 ') });
  }
  if (!files.has('wiki/index.md')) throw new InvalidWikiTree('知识库缺少 wiki/index.md。');
  return files;
}

async function matchesTree(destination: string, files: Map<string, WikiBlob>) {
  let found = 0;
  async function walk(dir: string, prefix: string): Promise<boolean> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const name = prefix + '/' + entry.name;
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
  const wiki = join(destination, 'wiki');
  try {
    return (
      (await lstat(destination)).isDirectory() &&
      (await lstat(wiki)).isDirectory() &&
      (await walk(wiki, 'wiki')) &&
      found === files.size
    );
  } catch (err) {
    if (['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code || '')) return false;
    throw err;
  }
}

async function materialize(checkout: string, commit: string, cache: string) {
  const files = await readWikiTree(checkout, commit);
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
      await writeJson(await local(p, 'state/current.json'), previous);
      return previous;
    }
    const ref = 'refs/remotes/origin/' + branch;
    await checkFormat(checkout, ref);
    const commit = await git(checkout, ['rev-parse', ref]);
    if (!sha(commit)) throw new Error('Git 返回了无效提交标识。');
    const cache = await local(p, 'cache');
    await mkdir(cache, { recursive: true });
    await materialize(checkout, commit, cache);
    const snapshot: Snapshot = {
      repo: p.repo,
      commit,
      root: join(cache, commit, 'wiki'),
      syncedAt: new Date().toISOString(),
      stale: false,
    };
    await writeJson(await local(p, 'state/current.json'), snapshot);
    return snapshot;
  });
}

export async function sync(projectDir: string) {
  return syncBound(await binding(projectDir));
}
export async function getProject(projectDir: string) {
  const p = await binding(projectDir);
  return {
    ...p,
    memberDir: p.memberLogin ? await local(p, 'members', p.memberLogin) : undefined,
    snapshot: await cached(p),
  };
}

export async function listKnowledge(projectDir: string, query = '') {
  const p = await binding(projectDir);
  return listTeamKnowledge(p, query);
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
      if (query && !(path + '\n' + body).toLowerCase().includes(query.toLowerCase())) continue;
      entries.push({ path, body, title: markdownTitle(body, child.name) });
    }
  }
  await walk(snapshot.root);
  entries.sort((a, b) =>
    a.path === 'index.md' ? -1 : b.path === 'index.md' ? 1 : a.path.localeCompare(b.path),
  );
  return { snapshot, entries };
}
