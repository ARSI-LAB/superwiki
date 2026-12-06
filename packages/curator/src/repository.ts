import { mkdir, access } from 'node:fs/promises';
import { join } from 'node:path';
import {
  git,
  gitBytes,
  readWikiTree,
  submissionBranch,
  memberInbox,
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
/** Check the final PR diff against its common ancestor, including author amendments. */
export async function archivePath(dir: string, pr: Pull, base: string) {
  const head = checkSha(pr.head.sha);
  const parent = checkSha(await git(dir, ['merge-base', base, head]));
  const branch = submissionBranch(pr.head.ref);
  if (!branch) return;
  const root = memberInbox(branch.projectId, branch.login!) + '/' + branch.id;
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
