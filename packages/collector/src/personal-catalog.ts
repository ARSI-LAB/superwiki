import { readdir, readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import {
  experienceDigest,
  local,
  maybeRead,
  memberDirectory,
  personalPage,
  readJson,
  snapshotState,
  submissionStateFile,
  type Project,
} from '@superwiki/core';
import type { Group, Ledger, Page, View } from './personal-types.js';

export function ledgerPath(p: Project) {
  return local(
    p,
    'state',
    'personal-experience',
    experienceDigest([p.repo.toLowerCase(), p.projectId, p.memberLogin]).slice(0, 24),
    'ledger.json',
  );
}
export const active = (g: Group) => !g.obsolete && !g.closed && !g.published;
export async function readLedger(path: string): Promise<Ledger> {
  const ledger = await readJson<Ledger>(path);
  if (!ledger) return { runs: {}, groups: {}, sources: {} };
  if (!ledger.sources || Object.values(ledger.groups).some((group) => !group.scope))
    throw Error('个人经验账本格式已停用。请备份账本后移出该文件，再从原会话重新整理：' + path);
  return ledger;
}
async function files(dir: string) {
  const items = await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  return items
    .filter(
      (f) =>
        f.isFile() &&
        !f.name.startsWith('.') &&
        f.name.toLowerCase() !== 'skill.md' &&
        f.name.toLowerCase() !== 'index.md' &&
        f.name.toLowerCase().endsWith('.md'),
    )
    .map((f) => f.name)
    .sort();
}
export async function catalog(p: Project, ledger: Ledger): Promise<View> {
  const login = p.memberLogin!,
    snap = await snapshotState(p);
  const pages = new Map<string, Page>(),
    baseline = new Map<string, string>();
  if (snap) {
    const archive = await local(p, 'cache', snap.commit, memberDirectory(p.projectId, login));
    for (const name of await files(archive)) {
      const body = await readFile(
        await local(p, 'cache', snap.commit, personalPage(p.projectId, login, name)),
        'utf8',
      );
      pages.set(name, { name, body, remote: body });
      baseline.set('archive/' + name, experienceDigest(body));
    }
  }
  const groups = Object.values(ledger.groups);
  const projections = new Map<string, Group>();
  for (const group of groups) if (group.selected) projections.set(group.selected.file, group);
  const others = await readdir(await local(p, 'member-drafts'), { withFileTypes: true }).catch(
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return [];
      throw e;
    },
  );
  const dirs = [['member-drafts', login]];
  if (!others.some((entry) => entry.isDirectory() && entry.name.toLowerCase() !== login.toLowerCase()))
    dirs.unshift(['drafts']);
  for (const dir of dirs) {
    for (const name of await files(await local(p, ...dir))) {
      const file = await local(p, ...dir, name);
      const body = (await maybeRead(file))?.toString('utf8');
      if (body === undefined) continue;
      const projection = ledger.projections?.[file];
      if (projection && !projection.source && projection.hash === experienceDigest(body)) continue;
      const managed = projections.get(file);
      if (managed?.changes.some((c) => c.name === name && c.after === body)) continue;
      const receipt = await readJson<{ repo: string }>(
        await submissionStateFile(
          p,
          { id: basename(name, '.md'), draftLogin: dir[0] === 'drafts' ? undefined : login },
          'receipt',
        ),
      );
      const remote = pages.get(name)?.remote ?? null;
      if (receipt?.repo === p.repo && remote !== null && !managed) continue;
      if (remote === body) continue;
      pages.set(name, { name, body, remote, localFile: file });
      baseline.set('local/' + file, experienceDigest(body));
    }
  }
  // Include edits made in the single-file staging area as material for a new decision.
  for (const group of groups.filter((g) => !g.obsolete && !g.closed && !g.published && g.selected)) {
    const c = group.changes[0],
      file = group.selected!.file;
    const body = (await maybeRead(file))?.toString('utf8');
    if (body !== undefined && body !== c.after) {
      baseline.set('edited/' + file, experienceDigest(body));
      pages.set(c.name, {
        name: c.name,
        body,
        remote: pages.get(c.name)?.remote ?? null,
        localFile: file,
      });
    }
  }
  return {
    pages,
    base: snap?.commit ?? null,
    fingerprint: experienceDigest([...baseline].sort(([a], [b]) => a.localeCompare(b))),
  };
}
export function overlay(base: View, groups: Group[]): Map<string, Page> {
  const pages = new Map(base.pages);
  for (const group of groups.filter((g) => !g.obsolete)) {
    for (const c of group.changes) {
      const old = pages.get(c.name);
      if (group.published && (old?.remote ?? null) !== c.before) continue;
      // A later manual edit has priority over the stored proposal.
      if (old?.localFile && group.selected?.file === old.localFile && old.body !== c.after) {
        pages.set(c.name, { ...old, group: group.id });
        continue;
      }
      if (c.after === null) pages.delete(c.name);
      else
        pages.set(c.name, {
          name: c.name,
          body: c.after,
          remote: old?.remote ?? null,
          group: group.id,
        });
    }
  }
  return pages;
}
export function stageFile(p: Project, groupId: string, name: string) {
  return local(
    p,
    'state',
    'personal-experience',
    experienceDigest([p.repo.toLowerCase(), p.projectId, p.memberLogin]).slice(0, 24),
    'staged',
    groupId,
    name,
  );
}
