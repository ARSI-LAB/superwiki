import { dirname, basename, join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import {
  atomicWrite,
  binding,
  boundRepositoryDirectories,
  CodeRepositories,
  experienceDigest,
  experienceRemotes,
  githubCodeName,
  local,
  locked,
  maybeRead,
  projectRemote,
  snapshotState,
  writeJson,
  writeNewFile,
  type Project,
} from '@superwiki/core';
import { active, catalog, ledgerPath, overlay, readLedger, stageFile } from './personal-catalog.js';
import { inspectSubmission, interruptedHead, recoverSubmission } from './personal-submission.js';
import { checkWithdrawn, integrateWorkspace, sourceMarkdown, type Material } from './personal-workspace.js';
import { checkoutRemotes } from './session-project.js';
import {
  sourceName,
  type Candidate,
  type Change,
  type Group,
  type Ledger,
  type Page,
} from './personal-types.js';

export const scopeOf = (c: Pick<Candidate, 'repo' | 'codeProject'>) =>
  c.codeProject
    ? 'github-' + c.codeProject.id
    : 'repo-' + experienceDigest(c.repo?.toLowerCase() ?? 'local').slice(0, 24);
type Source = Omit<Candidate, 'key'>;
const sourceKey = (c: Source) => experienceDigest([scopeOf(c), c.thread, c.slug]);
const fileKey = (name: string) => name.normalize('NFC').toLowerCase();
export async function withLedger<T>(p: Project, fn: (l: Ledger, path: string) => Promise<T>) {
  const path = await ledgerPath(p);
  return locked(path + '.lock', async () => fn(await readLedger(path), path));
}
function materials(l: Ledger, scope: string): Material[] {
  return Object.entries(l.sources)
    .filter(([key]) => scopeOf(l.runs[key].candidate) === scope)
    .map(([key, state]) => ({ candidate: l.runs[key].candidate, ...state }));
}
function needsIntegration(m: Material) {
  return (m.withdrawn ? null : m.candidate.markdown) !== (m.integrated ?? null);
}
export function pendingCandidates(l: Ledger, scope: string) {
  return materials(l, scope)
    .filter(needsIntegration)
    .map((m) => m.candidate);
}
export function threadWithdrawn(l: Ledger, scope: string, thread: string) {
  return Object.values(l.runs).some(
    ({ candidate: c }) => c.thread === thread && scopeOf(c) === scope && l.sources[c.key]?.withdrawn,
  );
}
export function sourceFile(path: string, c: Source) {
  if (!/^[a-z\d_-]{1,128}$/i.test(c.thread) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c.slug))
    throw Error('无效的会话标识或经验短名。');
  return join(dirname(path), scopeOf(c), 'raw-experiences', sourceName(c));
}
export async function saveMaterials(p: Project, sources: Source[]) {
  if (!sources.length) return [];
  return withLedger(p, async (l, path) => {
    // A withdrawal may have acquired the ledger lock while extraction was running.
    if (threadWithdrawn(l, scopeOf(sources[0]), sources[0].thread)) return null;
    const known = new Map(
      Object.values(l.runs).map(({ candidate }) => [sourceKey(candidate), candidate.key]),
    );
    const keys = [];
    for (const source of sources) {
      const identity = sourceKey(source);
      const key = known.get(identity) ?? identity;
      const c = { ...source, key };
      const previous = l.runs[key];
      l.runs[key] = { candidate: c, groups: previous?.groups ?? [], reason: previous?.reason ?? '' };
      const state = (l.sources[key] ??= {});
      if (state.integrated === c.markdown) state.integratedVersion = c.version;
      if (!state.withdrawn) await atomicWrite(sourceFile(path, c), sourceMarkdown(c));
      keys.push(key);
    }
    await writeJson(path, l);
    return keys;
  });
}
// Resolve an earlier offline extraction by its complete repository name. Keep
// the source keys and existing proposals so previews and receipts stay linked.
export async function confirmScope(p: Project, repo: string | null, codeProject: Candidate['codeProject']) {
  const ledger = await readLedger(await ledgerPath(p));
  if (!repo || !codeProject) return ledger;
  const old = scopeOf({ repo });
  const pending = (c: Candidate) => !c.codeProject && c.repo?.toLowerCase() === repo.toLowerCase();
  if (!Object.values(ledger.runs).some((r) => pending(r.candidate))) return ledger;
  return withLedger(p, async (ledger, path) => {
    const runs = Object.values(ledger.runs).map((r) => r.candidate);
    const verified = new Set(runs.filter((c) => c.codeProject).map(sourceKey));
    const scope = scopeOf({ repo, codeProject });
    const originals = new Map<string, string>();
    for (const candidate of runs.filter(pending)) {
      if (verified.has(sourceKey({ ...candidate, codeProject })))
        throw Error('同一会话存在两份待核对的仓库来源，请核对后再整理。');
      const original = sourceFile(path, candidate);
      candidate.codeProject = codeProject;
      if (!ledger.sources[candidate.key]?.withdrawn) {
        const body = sourceMarkdown(candidate),
          file = sourceFile(path, candidate);
        if (!(await writeNewFile(file, body)) && (await maybeRead(file))?.toString('utf8') !== body)
          throw Error('待确认的仓库来源与已保存的内容不一致，请核对后再整理。');
        originals.set(original, body);
      }
    }
    for (const group of Object.values(ledger.groups)) if (group.scope === old) group.scope = scope;
    await writeJson(path, ledger);
    for (const [file, body] of originals)
      if ((await maybeRead(file))?.toString('utf8') === body) await rm(file, { force: true });
    return ledger;
  });
}
async function repositoryScope(p: Project, remote: string | null, reconcile: boolean) {
  const repos = new CodeRepositories();
  const codeProject = await repos.project(await repos.lookup(remote), await boundRepositoryDirectories(p));
  const repo = githubCodeName(remote);
  if (reconcile) await confirmScope(p, repo, codeProject);
  return scopeOf({ repo, codeProject });
}
export async function checkoutScope(p: Project, reconcile = false) {
  return repositoryScope(p, await projectRemote(p.projectDir), reconcile);
}
async function sourceScopes(p: Project) {
  const remote = await projectRemote(p.projectDir);
  if (remote) return new Set([await repositoryScope(p, remote, true)]);
  // Session discovery also accepts an explicit repository among non-origin remotes.
  // An unqualified local thread keeps its separate scope.
  const scopes = new Set([scopeOf({ repo: null })]);
  for (const candidate of new Set(await checkoutRemotes(p.projectDir))) {
    if (!candidate) continue;
    // Match previously offline entries by their exact URL, without rewriting
    // any other project's ledger while the requested thread is still ambiguous.
    scopes.add(scopeOf({ repo: githubCodeName(candidate) }));
    scopes.add(await repositoryScope(p, candidate, false));
  }
  return scopes;
}
async function scoped(p: Project, l: Ledger, c: Candidate, omit?: string) {
  const source = await catalog(p, l),
    scope = scopeOf(c),
    repos = new CodeRepositories(),
    rules = await boundRepositoryDirectories(p);
  const groups = Object.values(l.groups).filter((g) => g.scope === scope);
  const known = new Map<string, string>();
  const occupied = new Set([...source.pages.keys()].map(fileKey));
  for (const g of Object.values(l.groups)) {
    if (g.obsolete) continue;
    for (const change of g.changes) {
      known.set(change.name, g.scope);
      if (!g.closed && g.id !== omit && change.after !== null) occupied.add(fileKey(change.name));
    }
  }
  const pages = new Map<string, Page>();
  const single = new Set(Object.values(l.runs).map((r) => scopeOf(r.candidate))).size <= 1;
  let localScope: string | undefined;
  for (const [name, page] of source.pages) {
    if (known.has(name)) {
      if (known.get(name) === scope) pages.set(name, page);
      continue;
    }
    const origins = experienceRemotes(page.body);
    // An unassigned draft lives in this checkout. Do not lend it to a
    // different code project merely because its thread was seen here first.
    if (!origins.length && page.localFile && page.remote === null) {
      localScope ??= await checkoutScope(p);
      if (localScope === scope) pages.set(name, page);
      continue;
    }
    const related = async (remote: string) =>
      remote === 'github.com/' + c.repo?.toLowerCase() ||
      (!!c.codeProject && (await repos.project(await repos.lookup(remote), rules))?.id === c.codeProject.id);
    if (
      origins.length
        ? (await Promise.all(origins.map(related))).every(Boolean)
        : single && (!c.repo || (rules.size === 1 && c.codeProject && rules.has(c.codeProject.id)))
    )
      pages.set(name, page);
  }
  const basis = experienceDigest(
    [...pages]
      .map(([n, v]) => [n, v.remote, v.localFile ? v.body : null])
      .sort(([a], [b]) => String(a).localeCompare(String(b))),
  );
  const base = { ...source, pages, fingerprint: basis };
  return {
    occupied,
    base,
    visible: overlay(
      base,
      groups
        .filter((g) => !g.closed)
        .flatMap((g) =>
          g.id !== omit
            ? [g]
            : g.remoteChanges
              ? [{ ...g, published: undefined, changes: g.remoteChanges }]
              : [],
        ),
    ),
  };
}
async function install(g: Group) {
  if (g.selected && active(g) && g.changes[0]?.after) await writeNewFile(g.selected.file, g.changes[0].after);
}
async function selectFile(p: Project, group: Group) {
  const [change] = group.changes;
  if (group.changes.length !== 1 || change.after === null) return;
  const file = await local(p, 'member-drafts', p.memberLogin!, change.name);
  const current = await maybeRead(file);
  group.selected = {
    file:
      (!current && !change.before) || current?.toString('utf8') === change.after
        ? file
        : await stageFile(p, group.id + '-' + experienceDigest(change.after).slice(0, 12), change.name),
  };
}

// A single manager run can change several independent PRs. Preserve each
// branch's own file set, including unchanged files in its original diff.
function partitions(related: Set<Group>, edits: Change[]) {
  const groups = [...related];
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
export async function consolidate(
  p: Project,
  l: Ledger,
  path: string,
  scope: string,
  force = false,
  signal?: AbortSignal,
  refresh?: Group,
  onlyKeys?: Set<string>,
) {
  const all = materials(l, scope).flatMap((m) => {
    if (!onlyKeys || m.withdrawn || onlyKeys.has(m.candidate.key)) return [m];
    return m.integrated
      ? [
          {
            ...m,
            withdrawn: false,
            candidate: {
              ...m.candidate,
              markdown: m.integrated,
              version: m.integratedVersion ?? m.candidate.version,
            },
          },
        ]
      : [];
  });
  const changed = all.filter(needsIntegration);
  if (!all.length || (!force && !changed.length)) {
    for (const group of Object.values(l.groups).filter(active)) await install(group);
    return [];
  }
  for (const group of Object.values(l.groups)) {
    if (!group.published || group.closed || group.scope !== scope || group.conflict) continue;
    await inspectSubmission(p, group);
  }
  const { base, visible } = await scoped(p, l, all[0].candidate, refresh?.id);
  const keys = changed.length
    ? changed.map((m) => m.candidate.key)
    : (refresh?.keys ?? all.map((m) => m.candidate.key));
  const context = [
    '# 本次个人经验整合',
    '项目 ' +
      (all[0].candidate.codeProject?.name ?? all[0].candidate.repo ?? '本地项目') +
      '，成员 ' +
      p.memberLogin,
    ...changed.map(
      (m) => (m.withdrawn ? '撤回' : m.integrated ? '修订' : '新增') + ' ' + sourceName(m.candidate),
    ),
    '若有待分享的成员改动，请保留独立于本次来源的正文和证据。',
  ];
  if (refresh)
    context.push(
      '已有待分享提议需要按当前 Inbox 重新判断。此前预览如下。',
      ...refresh.changes.map((c) => c.name + '\n' + (c.after ?? '撤回')),
    );
  const result = await integrateWorkspace(
    join(dirname(path), scope),
    p.projectId,
    p.memberLogin!,
    scope,
    all,
    visible,
    context.join('\n\n'),
    signal,
  );
  const latest = await binding(p.projectDir);
  const current = await scoped(p, l, all[0].candidate, refresh?.id);
  if (
    latest.repo !== p.repo ||
    latest.projectId !== p.projectId ||
    latest.memberLogin !== p.memberLogin ||
    current.base.fingerprint !== base.fingerprint
  )
    throw Error('整理期间个人经验或项目绑定已改变，材料已保存，请重试。');
  const related = new Set<Group>();
  if (refresh && !refresh.conflict) related.add(refresh);
  const occupied = new Set([...current.occupied, ...result.edits.map((e) => fileKey(e.name))]);
  const renamed = new Map<string, string>();
  for (const edit of result.edits) {
    if (!visible.has(edit.name) && !base.pages.has(edit.name) && current.occupied.has(fileKey(edit.name))) {
      // Only rename a new page. The other project's text never enters this workspace.
      const stem =
        Buffer.byteLength(edit.name) <= 230
          ? edit.name.slice(0, -3) + '-' + experienceDigest(scope).slice(0, 8)
          : 'experience-' + experienceDigest([scope, edit.name]).slice(0, 24);
      let name = stem + '.md';
      for (let i = 2; occupied.has(fileKey(name)); i++) name = stem + '-' + i + '.md';
      renamed.set(edit.name, name);
      occupied.add(fileKey(name));
      edit.name = name;
    }
    for (const g of Object.values(l.groups))
      if (
        !g.obsolete &&
        !g.closed &&
        (!g.scope || g.scope === scope) &&
        g.changes.some((c) => c.name === edit.name) &&
        (!g.published || visible.get(edit.name)?.group === g.id)
      )
        related.add(g);
  }
  if (renamed.size) {
    for (const edit of result.edits) {
      if (!edit.after) continue;
      edit.after = renameLinks(edit.after, renamed);
    }
    for (const conflict of result.conflicts)
      conflict.targets = conflict.targets.map((path) =>
        join(dirname(path), renamed.get(basename(path)) ?? basename(path)).replaceAll('\\', '/'),
      );
  }
  const edits = new Map<string, Change>(result.edits.map((c) => [c.name, c]));
  // Preserve changes in linked batches. During a refresh only re-proposed or manually edited text survives.
  for (const g of related)
    for (const c of g.changes) {
      if (edits.has(c.name)) continue;
      const page = base.pages.get(c.name);
      if (page?.localFile && page.body !== (page.remote ?? null))
        edits.set(c.name, { ...c, before: page.remote, after: page.body });
      else if (g !== refresh) edits.set(c.name, { ...c });
    }
  const groupKeys = [...new Set([...keys, ...[...related].flatMap((g) => g.keys)])];
  const withdrawnIds = new Set(
    all.filter((m) => m.withdrawn).flatMap(({ candidate: c }) => [c.thread, c.session]),
  );
  for (const change of edits.values()) if (change.after) checkWithdrawn(change.after, withdrawnIds);
  const groups: Group[] = [];
  for (const { prior, changes, owners } of partitions(related, [...edits.values()])) {
    const ordinary = changes.filter((c) => c.after !== c.before);
    const rejected = Object.values(l.groups).some(
      (g) =>
        g.closed &&
        g.rejected &&
        g.scope === scope &&
        g.changes.length === ordinary.length &&
        g.changes.every((c) =>
          ordinary.some((e) => e.name === c.name && e.before === c.before && e.after === c.after),
        ),
    );
    if (rejected || !ordinary.length) continue;
    if (prior) await recoverSubmission(p, prior);
    const sourceKeys = [...new Set([...keys, ...owners.flatMap((g) => g.keys)])];
    const id =
      prior?.id ??
      'pe-' +
        experienceDigest([
          p.projectId,
          scope,
          base.base,
          sourceKeys,
          ordinary.map((c) => [c.name, c.after]),
        ]).slice(0, 24);
    const g: Group = {
      id,
      scope,
      keys: sourceKeys,
      reason: result.summary,
      title: ordinary[0].after?.match(/^#\s+(.+)$/m)?.[1] ?? '修订个人经验',
      changes: ordinary,
      base: base.base,
      basis: base.fingerprint,
      memberEdit:
        owners.some((g) => g.withdrawalPending || g.memberEdit) ||
        (!result.edits.length && ordinary.some((c) => base.pages.get(c.name)?.localFile)) ||
        undefined,
      previousSubmission: prior?.published ?? prior?.previousSubmission,
      previousHead: prior ? await interruptedHead(p, prior) : undefined,
      remoteChanges: prior?.published ? prior.changes : prior?.remoteChanges,
    };
    await selectFile(p, g);
    groups.push(g);
  }
  for (const conflict of result.conflicts)
    if (!l.groups[conflict.id]?.published)
      groups.push({
        id: conflict.id,
        scope,
        keys,
        conflict,
        changes: [],
        base: base.base,
        basis: base.fingerprint,
        reason: result.summary,
        title: conflict.question,
      });
  if (refresh?.conflict) related.add(refresh);
  for (const g of related) g.obsolete = true;
  for (const g of groups) {
    g.modifiedAt = new Date().toISOString();
    l.groups[g.id] = g;
    for (const c of g.changes) {
      const original = visible.get(c.name);
      if (original?.localFile)
        (l.projections ??= {})[original.localFile] = {
          name: c.name,
          hash: experienceDigest(original.body),
          source: true,
          group: g.id,
        };
    }
    if (g.selected)
      (l.projections ??= {})[g.selected.file] = {
        name: g.changes[0].name,
        hash: experienceDigest(g.changes[0].after),
        group: g.id,
      };
  }
  for (const key of groupKeys) {
    const r = l.runs[key];
    if (!r) continue;
    r.groups = [
      ...new Set([
        ...(keys.includes(key) ? [] : r.groups.filter((id) => !l.groups[id]?.obsolete)),
        ...groups.filter((g) => g.keys.includes(key)).map((g) => g.id),
      ]),
    ];
    r.reason = result.summary;
  }
  for (const m of changed) {
    const state = l.sources[m.candidate.key];
    state.integrated = m.withdrawn ? null : m.candidate.markdown;
    state.integratedVersion = m.candidate.version;
  }
  await writeJson(path, l);
  for (const g of groups) await install(g);
  return groups;
}
export async function consolidateScope(p: Project, scope: string, keys: Set<string>, signal?: AbortSignal) {
  return withLedger(p, async (l, path) => {
    const pending = materials(l, scope).filter((m) => keys.has(m.candidate.key) && needsIntegration(m));
    await consolidate(p, l, path, scope, false, signal, undefined, keys);
    return new Set(pending.map((m) => m.candidate.key));
  });
}
export async function consolidateProject(dir: string, thread?: string, withdrawn?: boolean) {
  const p = await binding(dir);
  if (!p.memberLogin) throw Error('请以成员身份接入项目。');
  const scopes = thread ? await sourceScopes(p) : new Set([await checkoutScope(p, true)]);
  return withLedger(p, async (l, path) => {
    let [scope] = scopes;
    if (thread) {
      const topics = [...scopes].flatMap((s) => materials(l, s)).filter((m) => m.candidate.thread === thread);
      if (!topics.length) throw Error('本项目没有该会话来源。');
      scope = scopeOf(topics[0].candidate);
      if (topics.some((m) => scopeOf(m.candidate) !== scope))
        throw Error('此会话在多个代码项目中都有来源，请在对应仓库的检出中操作。');
      const affected = new Set(topics.map(({ candidate }) => candidate.key));
      for (const { candidate } of topics) {
        l.sources[candidate.key].withdrawn = withdrawn;
      }
      // Invalidate the old proposal before invoking the manager. A failed
      // review or a no-op must never restore the old approval.
      for (const group of Object.values(l.groups)) {
        if (group.closed || group.obsolete || !group.keys.some((key) => affected.has(key))) continue;
        if (withdrawn) group.withdrawalPending = true;
        else if (group.keys.every((key) => !l.sources[key]?.withdrawn)) delete group.withdrawalPending;
        delete group.previewHash;
      }
      await writeJson(path, l);
      for (const { candidate } of topics) {
        if (withdrawn) await rm(sourceFile(path, candidate), { force: true });
        else await atomicWrite(sourceFile(path, candidate), sourceMarkdown(candidate));
      }
    }
    const groups = await consolidate(p, l, path, scope, !thread);
    return {
      changeSets: groups.filter((g) => !g.conflict).map((g) => g.id),
      conflicts: groups.filter((g) => g.conflict).map((g) => g.id),
    };
  });
}
// A terminal receipt belongs to the previous submission, never to unpublished
// edits. Keep that receipt with its actual text and start a separate proposal.
async function continueAfterClose(p: Project, l: Ledger, path: string, g: Group, candidate: Candidate) {
  const snapshot = await snapshotState(p);
  if (!snapshot || snapshot.stale) throw Error('需要同步最新的团队快照，才能续改已结束的投稿。');
  const previous = g.previousSubmission!;
  const submitted = g.remoteChanges ?? [];
  const archive = await catalog(p, l);
  const changes: Change[] = [];
  let memberEdit = g.memberEdit || g.rejected;
  for (const change of g.changes) {
    const before = archive.pages.get(change.name)?.remote ?? null;
    const prior = submitted.find((item) => item.name === change.name);
    const edited = g.selected && (await maybeRead(g.selected.file))?.toString('utf8');
    const after = edited ?? change.after;
    if (after === before) continue;
    const expected = prior && !g.rejected ? prior.after : change.before;
    if (before !== expected) throw Error('此前投稿已结束，成员原文也已变化，请重新整理并核对差异。');
    if (change.after !== after) memberEdit = true;
    changes.push({ ...change, before, after });
  }
  const id = 'pe-' + experienceDigest([g.id, previous.number, snapshot.commit, changes]).slice(0, 24);
  l.groups[g.id] = {
    id: g.id,
    scope: g.scope,
    keys: g.keys,
    reason: g.reason,
    title: previous.title,
    changes: submitted,
    published: previous,
    closed: true,
    rejected: g.rejected,
    base: g.base,
    basis: g.basis,
  };
  if (!changes.length) {
    await writeJson(path, l);
    throw Error('当前改动已全部归档，请刷新待分享列表。');
  }
  const next: Group = {
    id,
    scope: g.scope,
    keys: g.keys,
    reason: g.reason,
    title: g.title,
    changes,
    memberEdit,
    modifiedAt: new Date().toISOString(),
    base: snapshot.commit,
    basis: '',
  };
  await selectFile(p, next);
  l.groups[id] = next;
  // A CLI user may reuse the exact path supplied to "draft preview". Keep
  // only the unpublished file pointing at this successor, not the PR's v1 file.
  const alias = g.selected && l.projections?.[g.selected.file];
  if (alias?.group === g.id) alias.group = next.id;
  if (next.selected)
    (l.projections ??= {})[next.selected.file] = {
      name: changes[0].name,
      hash: experienceDigest(changes[0].after),
      group: id,
    };
  for (const key of next.keys) {
    const run = l.runs[key];
    if (run) run.groups = run.groups.map((old) => (old === g.id ? id : old));
  }
  next.basis = (await scoped(p, l, candidate)).base.fingerprint;
  await writeJson(path, l);
  await install(next);
  return next;
}

export async function refreshGroup(p: Project, l: Ledger, path: string, g: Group) {
  if (g.obsolete || g.closed || g.published?.kind === 'issue') return g;
  const candidate = l.runs[g.keys[0]]?.candidate;
  if (!candidate) return g;
  if (await recoverSubmission(p, g)) {
    await writeJson(path, l);
    return g;
  }
  const remoteChanged = await inspectSubmission(p, g);
  if (g.closed) {
    if (!g.published && g.previousSubmission) return continueAfterClose(p, l, path, g, candidate);
    await writeJson(path, l);
    return g;
  }
  if (!remoteChanged && (await scoped(p, l, candidate)).base.fingerprint === g.basis) return g;
  if (g.published) {
    g.previousSubmission = g.published;
    delete g.published;
    delete g.intent;
  }
  const rebuilt = await consolidate(p, l, path, scopeOf(candidate), true, undefined, g);
  const next = rebuilt.find((item) => !!item.conflict === !!g.conflict);
  if (!next) throw Error('复核最新个人经验后，此项已跳过或重新分组。请查看待分享列表。');
  return next;
}
export function outcome(l: Ledger, runs: Ledger['runs'][string][]) {
  const groups = [...new Set(runs.flatMap((r) => r.groups))]
    .map((id) => l.groups[id])
    .filter((g) => g && active(g));
  const normal = groups.filter((g) => !g.conflict),
    draftPath = normal.length === 1 ? (normal[0].selected?.file ?? null) : null;
  return {
    status: (!groups.length
      ? 'skipped'
      : normal.some((g) => g.changes.some((change) => change.before !== null))
        ? 'updated'
        : 'created') as 'skipped' | 'updated' | 'created',
    draftPath,
    changeSets: normal.map((g) => ({ id: g.id, files: g.changes.map((c) => c.name), reason: g.reason })),
    conflicts: groups.flatMap((g) => (g.conflict ? [{ id: g.id, question: g.conflict.question }] : [])),
    reason: [...new Set(runs.map((r) => r.reason).filter(Boolean))].join('\n\n'),
  };
}
export function selectGroup(l: Ledger, input: string, projectDir: string) {
  const checked = (group: Group | undefined) => {
    if (group?.withdrawalPending) throw Error('此稿使用的会话已撤回，请重新整理或恢复来源。');
    if (group && !group.published) {
      const withdrawn = new Set(
        materials(l, group.scope)
          .filter((m) => m.withdrawn)
          .flatMap(({ candidate: c }) => [c.thread, c.session]),
      );
      for (const change of group.changes) if (change.after) checkWithdrawn(change.after, withdrawn);
      if (group.conflict) checkWithdrawn(JSON.stringify(group.conflict), withdrawn);
    }
    return group;
  };
  const live = Object.values(l.groups).filter((g) => !g.obsolete);
  if (Object.hasOwn(l.groups, input)) {
    const group = l.groups[l.groups[input].previewTarget ?? input];
    if (!group || group.obsolete) throw Error('此项已被后续改稿取代，请刷新待分享列表。');
    return checked(group);
  }
  const canonical = (s: string) => {
    const path = resolve(projectDir, s);
    return process.platform === 'win32' ? path.toLowerCase() : path;
  };
  const qualified = /[\\\\/]/.test(input);
  const projection = qualified
    ? Object.entries(l.projections ?? {}).find(([file]) => canonical(file) === canonical(input))?.[1]
    : undefined;
  const match =
    live.find((g) => g.id === projection?.group) ||
    live.findLast(
      (g) =>
        g.selected &&
        (qualified
          ? canonical(g.selected.file) === canonical(input)
          : [input, input + '.md'].includes(basename(g.selected.file))),
    );
  if (!match && projection) throw Error('此项已经跳过或被后续改稿取代，请刷新待分享列表。');
  return checked(match);
}
