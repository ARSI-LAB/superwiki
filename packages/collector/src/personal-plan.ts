import { posix } from 'node:path';
import { experienceDigest, type ExperienceConflict } from '@superwiki/core';
import type { Change, Group, Page } from './personal-types.js';

interface Inbox {
  scope: string;
  pages: ReadonlyMap<string, Page>;
  visible: ReadonlyMap<string, Page>;
  occupied: ReadonlySet<string>;
  groups: readonly Group[];
  refresh?: Group;
  edits: readonly Change[];
  conflicts: readonly ExperienceConflict[];
}

const fileKey = (name: string) => name.normalize('NFC').toLowerCase();

// Only rename new files. Other projects reserve names without exposing their text.
function resolveNames({ scope, pages, visible, occupied, edits }: Inbox) {
  const existing = new Set(Array.from(occupied, fileKey));
  const reserved = new Set([...existing, ...edits.map((e) => fileKey(e.name))]);
  const renamed = new Map<string, string>();
  for (const { name } of edits) {
    if (visible.has(name) || pages.has(name) || !existing.has(fileKey(name))) continue;
    const stem =
      Buffer.byteLength(name) <= 230
        ? name.slice(0, -3) + '-' + experienceDigest(scope).slice(0, 8)
        : 'experience-' + experienceDigest([scope, name]).slice(0, 24);
    let next = stem + '.md';
    for (let i = 2; reserved.has(fileKey(next)); i++) next = stem + '-' + i + '.md';
    renamed.set(name, next);
    reserved.add(fileKey(next));
  }
  return renamed;
}

// Preserve Markdown examples, prose and titles. Only replace a link's local
// destination or a reference definition, retaining its prefix and fragment.
function renameLinks(text: string, renamed: ReadonlyMap<string, string>) {
  let fence = '';
  return text
    .split('\n')
    .map((line) => {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
        return line;
      }
      if (marker) fence = marker[1];
      if (marker || /^(?: {4}|\t)/.test(line)) return line;
      let inline = '';
      return line.replace(
        /(`+)|((?:\]\(\s*|^ {0,3}\[[^\]]+\]:\s*)<?(?:\.\/)?)([^/#?<>`\n)]+?\.md)(?=[#?>)\s]|$)/gi,
        (match, code: string, prefix: string, file: string) => {
          if (code) inline = code === inline ? '' : inline || code;
          return code || inline ? match : prefix + (renamed.get(file) ?? file);
        },
      );
    })
    .join('\n');
}

export function planChanges(inbox: Inbox) {
  const { scope, pages, visible, refresh, edits, conflicts } = inbox;
  const renamed = resolveNames(inbox);
  const groups = inbox.groups.filter((g) => g.scope === scope);
  const open = groups.filter((g) => !g.obsolete && !g.closed);
  const related = new Set<Group>();
  if (refresh && !refresh.conflict) related.add(refresh);
  const changes = new Map<string, Change>();
  for (const edit of edits) {
    const name = renamed.get(edit.name) ?? edit.name;
    const after = renamed.size && edit.after ? renameLinks(edit.after, renamed) : edit.after;
    changes.set(name, { ...edit, name, after });
    for (const group of open)
      if (
        group.changes.some((c) => c.name === name) &&
        (!group.published || visible.get(name)?.group === group.id)
      )
        related.add(group);
  }

  // Preserve linked batches. A refresh keeps only re-proposed or manually edited text.
  for (const group of related)
    for (const change of group.changes) {
      if (changes.has(change.name)) continue;
      const page = pages.get(change.name);
      if (page?.localFile && page.body !== page.remote)
        changes.set(change.name, { ...change, before: page.remote, after: page.body });
      else if (group !== refresh) changes.set(change.name, { ...change });
    }

  return {
    changes: [...changes.values()],
    related: [...related],
    rejected: groups.filter((g) => g.closed && g.rejected).map((g) => g.changes),
    conflicts: renamed.size
      ? conflicts.map((conflict) => ({
          ...conflict,
          targets: conflict.targets.map((path) => {
            const name = renamed.get(posix.basename(path));
            return name ? posix.join(posix.dirname(path), name) : path;
          }),
        }))
      : conflicts,
  };
}

// A single manager run can change several independent PRs. Preserve each
// branch's own file set, including unchanged files in its original diff.
function partitions(groups: Group[], edits: Change[]) {
  const submissions = groups.filter((g) => g.published || g.previousSubmission || g.intent || g.previousHead);
  if (submissions.length < 2) return [{ prior: submissions[0] ?? groups[0], changes: edits, owners: groups }];
  const buckets = new Map<Group | undefined, Change[]>();
  for (const edit of edits) {
    const matches = submissions.filter((g) => g.changes.some((c) => c.name === edit.name));
    if (matches.length > 1) throw Error('同一文件关联多条投稿，请先核对各条投稿的改动。');
    const owner = matches[0];
    const bucket = buckets.get(owner) ?? [];
    bucket.push(edit);
    buckets.set(owner, bucket);
  }
  return Array.from(buckets, ([prior, changes]) => ({
    prior,
    changes,
    owners: groups.filter((g) => g === prior || !submissions.includes(g)),
  }));
}

export function submissionBatches({ related, changes, rejected }: ReturnType<typeof planChanges>) {
  return partitions(related, changes).flatMap(({ prior, changes, owners }) => {
    const ordinary = changes.filter((c) => c.after !== c.before);
    if (!ordinary.length) return [];
    const declined = rejected.some(
      (previous) =>
        previous.length === ordinary.length &&
        previous.every((c) =>
          ordinary.some((e) => e.name === c.name && e.before === c.before && e.after === c.after),
        ),
    );
    return declined ? [] : [{ prior, changes: ordinary, owners }];
  });
}
