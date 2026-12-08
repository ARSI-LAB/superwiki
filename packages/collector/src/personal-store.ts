import { dirname, basename, join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import {
  atomicWrite,
  binding,
  boundRepositoryDirectories,
  CodeRepositories,
  experienceDigest,
  experienceRemotes,
  local,
  locked,
  maybeRead,
  projectRemote,
  writeJson,
  writeNewFile,
  type Project,
} from '@superwiki/core';
import { active, catalog, ledgerPath, overlay, readLedger, stageFile } from './personal-catalog.js';
import { inspectSubmission } from './personal-submission.js';
import { integrateWorkspace, sourceMarkdown, type Material } from './personal-workspace.js';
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
export async function withLedger<T>(p: Project, fn: (l: Ledger, path: string) => Promise<T>) {
  const path = await ledgerPath(p);
  return locked(path + '.lock', async () => {
    const ledger = await readLedger(path);
    if (!ledger.sources && Object.keys(ledger.runs).length) {
      migrate(ledger);
      for (const key of Object.keys(ledger.sources!)) {
        const c = ledger.runs[key].candidate;
        await atomicWrite(sourceFile(path, c), sourceMarkdown(c));
      }
      await writeJson(path, ledger);
    }
    return fn(ledger, path);
  });
}
function migrate(l: Ledger) {
  if (l.sources) return;
  l.sources = {};
  for (const run of Object.values(l.runs)) {
    const c = run.candidate,
      key = experienceDigest([scopeOf(c), c.thread]);
    l.sources[key] = { integrated: c.markdown, integratedVersion: c.version };
    l.runs[key] = { ...run, candidate: { ...c, key } };
  }
}
function materials(l: Ledger, scope: string): Material[] {
  return Object.entries(l.sources ?? {})
    .filter(([key]) => scopeOf(l.runs[key].candidate) === scope)
    .map(([key, state]) => ({ candidate: l.runs[key].candidate, ...state }));
}
function needsIntegration(m: Material) {
  return (m.withdrawn ? null : m.candidate.markdown) !== (m.integrated ?? null);
}
export function sourceFile(path: string, c: Source) {
  if (!/^[a-z\d_-]{1,128}$/i.test(c.thread) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(c.slug))
    throw Error('无效的会话标识或经验短名。');
  return join(dirname(path), scopeOf(c), 'raw-experiences', sourceName(c));
}
export async function saveMaterials(p: Project, sources: Source[]) {
  if (!sources.length) return [];
  return withLedger(p, async (l, path) => {
    migrate(l);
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
      const state = (l.sources![key] ??= {});
      if (state.integrated === c.markdown) state.integratedVersion = c.version;
      if (!state.withdrawn) await atomicWrite(sourceFile(path, c), sourceMarkdown(c));
      keys.push(key);
    }
    await writeJson(path, l);
    return keys;
  });
}
async function scoped(p: Project, l: Ledger, c: Candidate, omit?: string) {
  const source = await catalog(p, l),
    scope = scopeOf(c),
    repos = new CodeRepositories(),
    rules = await boundRepositoryDirectories(p);
  const groups = Object.values(l.groups).filter(
    (g) => (g.scope ?? (l.runs[g.keys[0]] && scopeOf(l.runs[g.keys[0]].candidate))) === scope,
  );
  const known = new Map<string, string>();
  for (const g of Object.values(l.groups))
    for (const change of g.changes) {
      const owner = g.scope ?? (l.runs[g.keys[0]] && scopeOf(l.runs[g.keys[0]].candidate));
      if (owner) known.set(change.name, owner);
    }
  const pages = new Map<string, Page>();
  for (const [name, page] of source.pages) {
    if (known.has(name)) {
      if (known.get(name) === scope) pages.set(name, page);
      continue;
    }
    const origins = experienceRemotes(page.body);
    const related = async (remote: string) =>
      remote === 'github.com/' + c.repo?.toLowerCase() ||
      (!!c.codeProject && (await repos.project(await repos.lookup(remote), rules))?.id === c.codeProject.id);
    if (
      origins.length
        ? (await Promise.all(origins.map(related))).every(Boolean)
        : (!!page.localFile ||
            !c.repo ||
            (rules.size === 1 && c.codeProject && rules.has(c.codeProject.id))) &&
          new Set(Object.values(l.runs).map((r) => scopeOf(r.candidate))).size <= 1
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
    all: source.pages,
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
  migrate(l);
  const all = materials(l, scope).flatMap((m) => {
    if (!onlyKeys || onlyKeys.has(m.candidate.key)) return [m];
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
    if (
      !group.published ||
      group.closed ||
      (group.scope ?? (l.runs[group.keys[0]] && scopeOf(l.runs[group.keys[0]].candidate))) !== scope ||
      group.conflict
    )
      continue;
    await inspectSubmission(p, group);
  }
  const { base, visible, all: allPages } = await scoped(p, l, all[0].candidate, refresh?.id);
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
  if (
    latest.repo !== p.repo ||
    latest.projectId !== p.projectId ||
    latest.memberLogin !== p.memberLogin ||
    (await scoped(p, l, all[0].candidate, refresh?.id)).base.fingerprint !== base.fingerprint
  )
    throw Error('整理期间个人经验或项目绑定已改变，材料已保存，请重试。');
  const related = new Set<Group>();
  if (refresh && !refresh.conflict) related.add(refresh);
  for (const edit of result.edits) {
    if (
      !visible.has(edit.name) &&
      [...allPages.keys()].some((name) => name.toLowerCase() === edit.name.toLowerCase()) &&
      !base.pages.has(edit.name)
    )
      throw Error('文件名与另一项目经验冲突：' + edit.name);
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
  const ordinary = [...edits.values()].filter((c) => c.after !== c.before);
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
  if (rejected) ordinary.length = 0;
  const groups: Group[] = [];
  if (ordinary.length) {
    const prior = [...related].find((g) => g.previousSubmission || g.published) ?? [...related][0];
    const id =
      prior?.id ??
      'pe-' +
        experienceDigest([
          p.projectId,
          scope,
          base.base,
          groupKeys,
          ordinary.map((c) => [c.name, c.after]),
        ]).slice(0, 24);
    const g: Group = {
      id,
      scope,
      keys: groupKeys,
      reason: result.summary,
      title: ordinary[0].after?.match(/^#\s+(.+)$/m)?.[1] ?? '修订个人经验',
      changes: ordinary,
      base: base.base,
      basis: base.fingerprint,
      memberEdit:
        !result.edits.length && ordinary.some((c) => base.pages.get(c.name)?.localFile) ? true : undefined,
      previousSubmission: prior?.published ?? prior?.previousSubmission,
      previousHead: prior?.previousHead,
    };
    if (ordinary.length === 1 && ordinary[0].after !== null) {
      const c = ordinary[0],
        file = await local(p, 'member-drafts', p.memberLogin!, c.name);
      const current = await maybeRead(file);
      g.selected = {
        file:
          (!current && !c.before) || current?.toString('utf8') === c.after
            ? file
            : await stageFile(p, id + '-' + experienceDigest(c.after).slice(0, 12), c.name),
      };
    }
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
        ...groups.map((g) => g.id),
      ]),
    ];
    r.reason = result.summary;
  }
  for (const m of changed) {
    const state = l.sources![m.candidate.key];
    state.integrated = m.withdrawn ? null : m.candidate.markdown;
    state.integratedVersion = m.candidate.version;
  }
  await writeJson(path, l);
  for (const g of groups) await install(g);
  return groups;
}
export async function consolidateScope(p: Project, scope: string, keys: Set<string>, signal?: AbortSignal) {
  return withLedger(p, async (l, path) => {
    migrate(l);
    const pending = materials(l, scope).filter((m) => keys.has(m.candidate.key) && needsIntegration(m));
    await consolidate(p, l, path, scope, false, signal, undefined, keys);
    return new Set(pending.map((m) => m.candidate.key));
  });
}
export async function consolidateProject(dir: string, thread?: string, withdrawn?: boolean) {
  const p = await binding(dir);
  if (!p.memberLogin) throw Error('请以成员身份接入项目。');
  const remote = await projectRemote(p.projectDir),
    repos = new CodeRepositories(),
    codeProject = await repos.project(await repos.lookup(remote), await boundRepositoryDirectories(p));
  const scope = scopeOf({ repo: remote?.replace(/^github\.com\//, '') ?? null, codeProject });
  return withLedger(p, async (l, path) => {
    migrate(l);
    if (thread) {
      const topics = materials(l, scope).filter((m) => m.candidate.thread === thread);
      if (!topics.length) throw Error('本项目没有该会话来源。');
      for (const { candidate } of topics) {
        l.sources![candidate.key].withdrawn = withdrawn;
        if (withdrawn) await rm(sourceFile(path, candidate), { force: true });
        else await atomicWrite(sourceFile(path, candidate), sourceMarkdown(candidate));
      }
      await writeJson(path, l);
    }
    const groups = await consolidate(p, l, path, scope, !thread);
    return {
      changeSets: groups.filter((g) => !g.conflict).map((g) => g.id),
      conflicts: groups.filter((g) => g.conflict).map((g) => g.id),
    };
  });
}
export async function refreshGroup(p: Project, l: Ledger, path: string, g: Group) {
  if (g.obsolete || g.closed || g.published?.kind === 'issue') return g;
  migrate(l);
  const candidate = l.runs[g.keys[0]]?.candidate;
  if (!candidate) return g;
  const remoteChanged = await inspectSubmission(p, g);
  if (g.closed) {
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
    .filter((g) => g && !g.obsolete);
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
  const live = Object.values(l.groups).filter((g) => !g.obsolete);
  if (l.groups[input]) {
    if (l.groups[input].obsolete) throw Error('此项已被后续改稿取代，请刷新待分享列表。');
    return l.groups[input];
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
  return match;
}
