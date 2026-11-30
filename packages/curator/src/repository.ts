import { mkdir, access } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { git, gitBytes, readGitBlobs, isMemberInbox, memberInbox, validWikiSegment } from '@superwiki/core';
import type { Meta, Pull } from './github.js';

const shaPattern = /^[a-f0-9]{40,64}$/;
export function checkSha(s: string) {
  if (!shaPattern.test(s)) throw new Error('GitHub 返回无效的提交版本');
  return s;
}
export async function checkout(dir: string, meta: Meta) {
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
  const config = JSON.parse(await git(dir, ['show', base + ':superwiki.json']));
  if (config.formatVersion !== 1) throw new Error('Curator 需要 formatVersion 1 的团队知识库');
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
interface BlobEntry {
  path: string;
  oid: string;
  size: number;
  regular: boolean;
}
interface WikiContext {
  pages: Record<string, string>;
  paths: Set<string>;
  omitted: number;
}
export async function wikiAt(dir: string, commit: string, query = ''): Promise<WikiContext> {
  const raw = await git(dir, ['ls-tree', '-rzl', commit, '--', 'wiki']);
  const entries: BlobEntry[] = [];
  const paths = new Set<string>();
  for (const line of raw.split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const path = line.slice(tab + 1);
    if (isMemberInbox(path)) continue;
    paths.add(path);
    if (!path.toLowerCase().endsWith('.md')) continue;
    const [mode, type, sha, length] = line.slice(0, tab).split(/\s+/);
    entries.push({
      path,
      oid: sha,
      size: Number(length),
      regular: type === 'blob' && ['100644', '100755'].includes(mode) && !/[\r\n]/.test(path),
    });
  }
  if (!paths.has('wiki/index.md')) throw new Error('Wiki 缺少总索引');
  const requested = query.toLowerCase();
  function priority(path: string) {
    if (path === 'wiki/project/index.md' || path === 'wiki/index.md') return 0;
    if (requested.includes(path.toLowerCase())) return 1;
    if (path.endsWith('/index.md')) return 2;
    if (path.startsWith('wiki/members/')) return 3;
    const name = posix.basename(path, '.md').toLowerCase();
    return name.length > 2 && requested.includes(name) ? 4 : 5;
  }
  const ordered = entries
    .map((entry) => ({ entry, rank: priority(entry.path) }))
    .sort((a, b) => a.rank - b.rank);
  const selected: BlobEntry[] = [];
  let total = 0;
  for (const { entry } of ordered) {
    if (!entry.regular || entry.size > 150000 || total + entry.size > 420000 || selected.length >= 200)
      continue;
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
  return { pages, paths, omitted: entries.length - Object.keys(pages).length };
}
/** Check the final PR diff against its common ancestor, including author amendments. */
export async function archivePath(dir: string, pr: Pull, base: string) {
  const head = checkSha(pr.head.sha);
  const parent = checkSha(await git(dir, ['merge-base', base, head]));
  const [, login, id] = pr.head.ref.split('/');
  const root = memberInbox(login) + '/' + id;
  const changes = (await git(dir, ['diff', '--no-renames', '--name-status', '-z', parent, head])).split('\0');
  changes.pop();
  const paths = changes.filter((_, i) => i % 2 === 1);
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
    let prefix = '';
    for (const segment of match[3].split('/')) {
      if (!validWikiSegment(segment)) return;
      prefix += '/' + segment;
      const key = prefix.normalize('NFC').toLowerCase();
      if (seen.has(key) && seen.get(key) !== prefix) return;
      seen.set(key, prefix);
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
