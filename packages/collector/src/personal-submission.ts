import { posix } from 'node:path';
import {
  git,
  gitBytes,
  github,
  legacyMemberInbox,
  mirror,
  personalPage,
  sha,
  type Project,
} from '@superwiki/core';
import type { Group, Change } from './personal-types.js';
import { redact } from './privacy.js';

/** Refresh a receipt against its exact remote head. Import edits made by the member on another device. */
export async function inspectSubmission(p: Project, g: Group) {
  const receipt = g.published ?? g.previousSubmission;
  if (!receipt || g.closed) return false;
  const row = JSON.parse(
    await github(p.repo, ['pr', 'view', String(receipt.number), '--json', 'state,headRefOid,headRefName']),
  );
  if (row.headRefName !== receipt.branch || !sha(row.headRefOid)) throw Error('个人投稿的分支与回执不一致。');
  if (row.state === 'MERGED' || row.state === 'CLOSED') {
    g.closed = true;
    g.rejected = row.state === 'CLOSED';
    return true;
  }
  if (row.state !== 'OPEN') throw Error('无法确认个人投稿状态。');
  if (!g.previousHead || g.previousHead === row.headRefOid) {
    g.previousHead = row.headRefOid;
    return false;
  }
  if (g.conflict) throw Error('待决问题的投稿已被修改，需要核对双方依据。');
  const dir = await mirror(p);
  await git(dir, ['fetch', '--no-tags', 'origin', 'refs/heads/' + receipt.branch]);
  if (!g.base || !sha(g.base)) throw Error('投稿缺少可核对的基线。');
  const parent = await git(dir, ['merge-base', g.base, row.headRefOid]);
  const entries = (await git(dir, ['diff', '--name-only', '--no-renames', '-z', parent, row.headRefOid]))
    .split('\0')
    .filter(Boolean);
  const changes: Change[] = [];
  for (const file of entries) {
    const name = posix.basename(file);
    const legacy = file === legacyMemberInbox(p.projectId, p.memberLogin!) + '/' + name;
    if (personalPage(p.projectId, p.memberLogin!, name) !== file && !legacy)
      throw Error('投稿新增了本人成员经验以外的改动。');
    async function body(at: string) {
      const stat = await git(dir, ['ls-tree', at, '--', file]);
      if (!stat) return null;
      if (!/^100644 blob /.test(stat)) throw Error('投稿包含非常规 Markdown 文件。');
      const bytes = await gitBytes(dir, ['show', at + ':' + file]);
      if (bytes.length > 240000) throw Error('投稿文件过大。');
      const text = new TextDecoder('utf8', { fatal: true }).decode(bytes);
      if (redact(text) !== text) throw Error('远端投稿含敏感内容。');
      return text;
    }
    const before = await body(parent),
      after = await body(row.headRefOid);
    if (
      legacy &&
      (after !== null ||
        before === null ||
        (await git(dir, ['ls-tree', parent, '--', posix.dirname(file) + '/SKILL.md'])))
    )
      throw Error('只可迁出本人的旧归档经验。');
    const paired = changes.find((change) => change.name === name);
    if (paired) {
      if ((legacy ? paired.before : before) !== null) throw Error('新旧目录有同名经验，请先核对。');
      if (legacy) paired.before = before;
      else paired.after = after;
      paired.legacy = true;
    } else changes.push({ name, before, after, legacy, reason: '成员在开放投稿中编辑' });
  }
  g.remoteChanges = changes;
  if (g.published) g.changes = changes;
  g.previousHead = row.headRefOid;
  delete g.previewHash;
  delete g.intent;
  return true;
}
