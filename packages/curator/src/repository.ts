import { mkdir, access } from 'node:fs/promises';
import { join, posix } from 'node:path';
import {
  git,
  gitBytes,
  readGitBlobs,
  conflictPath,
  checkConflict,
  personalPage,
  experienceBranch,
  readWikiTree,
  submissionBranch,
  memberInbox,
  legacyMemberInbox,
  checkWikiPath,
  InvalidWikiTree,
} from '@superwiki/core';
import type { Meta, Pull } from './github.js';

const shaPattern = /^[a-f0-9]{40,64}$/;
export function checkSha(s: string) {
  if (!shaPattern.test(s)) throw new Error('GitHub 返回无效的提交版本');
  return s;
}
export async function checkout(dir: string, meta: Meta, projectId: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await access(join(dir, '.git', 'HEAD'));
  } catch {
    await git(dir, ['init', '--quiet']);
  }
  await git(dir, ['check-ref-format', 'refs/heads/' + meta.default_branch]);
  const ref = 'refs/heads/' + meta.default_branch;
  await git(dir, ['fetch', '--quiet', '--no-tags', '--', meta.clone_url, ref]);
  const base = checkSha(await git(dir, ['rev-parse', 'FETCH_HEAD']));
  await readWikiTree(dir, base, projectId);
  return base;
}
export async function fetchSubmission(dir: string, meta: Meta, pr: Pull) {
  checkSha(pr.head.sha);
  const ref = 'refs/heads/' + pr.head.ref;
  await git(dir, ['check-ref-format', ref]);
  await git(dir, ['fetch', '--quiet', '--no-tags', '--', meta.clone_url, ref]);
  if ((await git(dir, ['rev-parse', 'FETCH_HEAD'])) !== pr.head.sha)
    throw new Error('分享正在变化，下轮重新读取');
}
export async function wikiAt(dir: string, commit: string, projectId: string, query = '') {
  const tree = await readWikiTree(dir, commit, projectId);
  const entries = Array.from(tree, ([path, blob]) => ({ path, ...blob })).filter((entry) =>
    entry.path.toLowerCase().endsWith('.md'),
  );
  const requested = query.toLowerCase();
  function priority(path: string) {
    if (path === projectId + '/PROJECT.md' || path === 'format.md') return 0;
    if (requested.includes(path.toLowerCase())) return 1;
    if (path.endsWith('/index.md')) return 2;
    if (path.startsWith(projectId + '/members/')) return 3;
    const name = posix.basename(path, '.md').toLowerCase();
    return name.length > 2 && requested.includes(name) ? 4 : 5;
  }
  const ordered = entries
    .map((entry) => ({ entry, rank: priority(entry.path) }))
    .sort((a, b) => a.rank - b.rank);
  const selected: typeof entries = [];
  let total = 0;
  for (const { entry } of ordered) {
    if (entry.size > 150000 || total + entry.size > 420000 || selected.length >= 200) continue;
    selected.push(entry);
    total += entry.size;
  }
  // Read all selected blobs in one plumbing call. File lengths are bytes; UTF-8 Markdown
  // can include Git-looking line prefixes and multi-byte characters.
  const pages: Record<string, string> = Object.create(null);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for await (const [entry, bytes] of readGitBlobs(dir, selected)) {
    try {
      pages[entry.path] = decoder.decode(bytes);
    } catch {
      /* Non-UTF-8 Markdown counts as omitted and requires review. */
    }
  }
  return { pages, omitted: entries.length - Object.keys(pages).length };
}
/** Check the final PR diff against its common ancestor, including author amendments. */
export async function archivePath(dir: string, pr: Pull, base: string) {
  const head = checkSha(pr.head.sha);
  const parent = checkSha(await git(dir, ['merge-base', base, head]));
  const branch = submissionBranch(pr.head.ref);
  if (!branch || branch.id.toLowerCase() === 'index') return;
  const root = memberInbox(branch.projectId, branch.login!) + '/' + branch.id;
  const changes = (await git(dir, ['diff', '--no-renames', '--name-status', '-z', parent, head])).split('\0');
  changes.pop();
  const paths = changes.filter((_, i) => i % 2 === 1);
  const managed = experienceBranch.exec(branch.id);
  if (managed) {
    const id = managed[1],
      login = branch.login!.toLowerCase();
    if (!paths.length) return;
    if (managed[2]) {
      // Pre-consolidation branches carry the first submitted tree's prefix. Keep the original
      // commit reachable when the member amends the same PR, and validate the whole current diff below.
      const trees = await git(dir, ['log', '--format=%T', parent + '..' + head]);
      if (!trees.split('\n').some((tree) => tree.startsWith(managed[2]))) return;
    }
    const dispute = id.startsWith('pc-');
    try {
      if (dispute) {
        const path = conflictPath(branch.projectId, login, id);
        if (
          paths.length !== 1 ||
          paths[0] !== path ||
          changes[0] !== 'A' ||
          (await git(dir, ['ls-tree', base, '--', path]))
        )
          return;
        if (!/^100644 blob /.test(await git(dir, ['ls-tree', head, '--', path]))) return;
        const bytes = await gitBytes(dir, ['show', head + ':' + path]);
        if (bytes.length > 240000) return;
        checkConflict(
          branch.projectId,
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
          login,
          id,
        );
        return path;
      }
      const legacy = legacyMemberInbox(branch.projectId, login);
      if (
        await git(dir, [
          'diff',
          '--name-only',
          parent,
          base,
          '--',
          memberInbox(branch.projectId, login),
          legacy,
        ])
      )
        return;
      for (let i = 0; i < paths.length; i++) {
        const path = paths[i];
        if (
          (personalPage(branch.projectId, login, posix.basename(path)) !== path &&
            !(changes[i * 2] === 'D' && path === legacy + '/' + posix.basename(path))) ||
          !['A', 'M', 'D'].includes(changes[i * 2])
        )
          return;
        if (changes[i * 2] === 'D') {
          if (
            path.startsWith(legacy + '/') &&
            (await git(dir, ['ls-tree', parent, '--', legacy + '/SKILL.md']))
          )
            return;
          if (!/^100644 blob /.test(await git(dir, ['ls-tree', parent, '--', path]))) return;
          continue;
        }
        if (!/^100644 blob /.test(await git(dir, ['ls-tree', head, '--', path]))) return;
        const bytes = await gitBytes(dir, ['show', head + ':' + path]);
        if (
          !bytes.length ||
          bytes.length > 240000 ||
          bytes.includes(0) ||
          !new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
        )
          return;
      }
      await readWikiTree(dir, head, branch.projectId);
      return paths.find((_, i) => changes[i * 2] !== 'D') ?? paths[0];
    } catch {
      return;
    }
  }
  if (!paths.length || changes.some((v, i) => i % 2 === 0 && v !== 'A')) return;
  const bundle = paths.every((path) => path.startsWith(root + '/'));
  const entry = bundle ? root + '/SKILL.md' : root + '.md';
  if (!paths.includes(entry) || (!bundle && paths.length !== 1)) return;
  if (await git(dir, ['ls-tree', base, '--', root, root + '.md'])) return;
  const files = (await git(dir, ['ls-tree', '-rzl', head, '--', bundle ? root : entry]))
    .split('\0')
    .filter(Boolean);
  const seen = new Map<string, string>();
  for (const file of files) {
    const match = /^(100644|100755) blob [a-f0-9]+ +(\d+)\t(.+)$/s.exec(file);
    if (!match || (match[3] === entry && Number(match[2]) > 120000)) return;
    try {
      checkWikiPath(match[3], seen);
    } catch (error) {
      if (error instanceof InvalidWikiTree) return;
      throw error;
    }
  }
  try {
    const body = new TextDecoder('utf-8', { fatal: true }).decode(
      await gitBytes(dir, ['show', head + ':' + entry]),
    );
    if (!body.trim() || body.includes('\0')) return;
  } catch {
    return;
  }
  return entry;
}
