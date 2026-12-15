import { mkdir, access } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git, readGitBlobs, readWikiTree, memberDirectory, InvalidWikiTree } from '@superwiki/core';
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
// GitHub can keep returning the PR's old base.sha after another contribution lands.
// Check both branches and the default branch name together against the trees we verified.
export async function submissionRefsMatch(dir: string, meta: Meta, pr: Pull, base: string) {
  const target = 'refs/heads/' + meta.default_branch;
  const source = 'refs/heads/' + pr.head.ref;
  const refs = (
    await git(dir, ['ls-remote', '--symref', '--', meta.clone_url, 'HEAD', target, source])
  ).split(/\r?\n/);
  return (
    refs.includes('ref: ' + target + '\tHEAD') &&
    refs.includes(base + '\t' + target) &&
    refs.includes(pr.head.sha + '\t' + source)
  );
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
export async function memberChanges(dir: string, pr: Pull, base: string, projectId: string) {
  const prefix = memberDirectory(projectId, pr.user!.login) + '/';
  const parent = await git(dir, ['merge-base', base, pr.head.sha]);
  const paths = (await git(dir, ['diff', '--no-renames', '--name-only', '-z', parent, pr.head.sha, '--']))
    .split('\0')
    .filter(Boolean);
  if (!paths.length || !paths.every((path) => path.startsWith(prefix))) return;
  try {
    let tree = pr.head.sha;
    if (parent !== base) {
      try {
        tree = (await git(dir, ['merge-tree', '--write-tree', base, pr.head.sha])).split('\n')[0]!;
      } catch (error) {
        if ((error as Error & { cause?: { code?: number } }).cause?.code === 1) return;
        throw error;
      }
      const mergedPaths = (await git(dir, ['diff', '--no-renames', '--name-only', '-z', base, tree]))
        .split('\0')
        .filter(Boolean);
      if (!mergedPaths.every((p) => p.startsWith(prefix))) return;
    }
    const files = await readWikiTree(dir, tree, projectId);
    return {
      entry:
        paths.find((path) => files.has(path) && path.endsWith('/SKILL.md')) ??
        paths.find((path) => files.has(path)),
    };
  } catch (error) {
    if (!(error instanceof InvalidWikiTree)) throw error;
  }
}
