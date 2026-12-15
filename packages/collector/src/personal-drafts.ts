import { stat } from 'node:fs/promises';
import * as core from '@superwiki/core';
import type { Draft, Preview, Project, Submission, TreeEdit } from '@superwiki/core';
import { active, ledgerPath, readLedger, stageFile } from './personal-catalog.js';
import { refreshGroup, selectGroup, withLedger } from './personal-store.js';
import { recordSubmission, submissionBranch } from './personal-submission.js';
import type { Group } from './personal-types.js';
import { redactExperienceText } from './privacy.js';

function paths(p: Project, g: Group) {
  return g.conflict
    ? ['GitHub Issue · ' + p.repo + ' · ' + p.projectId]
    : g.changes.map((c) => core.personalPage(p.projectId, p.memberLogin!, c.name));
}
function archiveSummary(p: Project, summary: string) {
  // Manager edits inbox/ in its workspace. Keep existing Wiki paths and fixed links intact.
  return summary.replace(
    /(?<![\w./\\:-])(?:\.[/\\])?inbox[/\\]/g,
    () => core.memberDirectory(p.projectId, p.memberLogin!) + '/',
  );
}
function describe(p: Project, g: Group): Draft {
  const dispute = g.conflict;
  const body = dispute
    ? [
        '# ' + dispute.question,
        ...dispute.observations,
        '## 待决定的方案',
        ...dispute.options,
        '## 双方依据',
        ...dispute.sources,
      ].join('\n\n')
    : g.selected
      ? (g.changes[0].after ?? '')
      : g.changes
          .map(
            (c, i) =>
              '## ' + paths(p, g)[i] + '\n\n' + archiveSummary(p, c.reason) + '\n\n' + (c.after ?? '已撤回'),
          )
          .join('\n\n');
  return {
    id: g.id,
    file: g.selected?.file ?? g.id,
    body,
    title: g.title,
    modifiedAt: g.modifiedAt,
    memberEdit: g.memberEdit,
    ...(dispute ? { kind: 'issue' as const } : {}),
    readOnly: !g.selected,
  };
}
async function view(p: Project, g: Group): Promise<Preview> {
  const d = describe(p, g),
    changed = paths(p, g);
  const changes = g.changes.map((change, i) => ({
    path: changed[i],
    before: change.before,
    after: change.after,
    localBefore: change.localBefore,
    reason: archiveSummary(p, change.reason),
  }));
  const targets = g.conflict ? changed : changes.map((change) => change.path);
  return {
    ...d,
    projectDir: p.projectDir,
    projectId: p.projectId,
    repo: p.repo,
    changes,
    base: g.base,
    hash: core.experienceDigest([
      p.repo.toLowerCase(),
      p.projectId,
      p.memberLogin,
      g.id,
      changes,
      g.conflict,
    ]),
    pr: {
      ...(g.conflict ? { kind: 'issue' as const } : {}),
      title: g.conflict ? core.conflictIssueTitle(g.conflict.question) : g.title.slice(0, 230),
      path: targets.join('\n'),
      login: p.memberLogin!,
      body: g.conflict
        ? core.conflictIssueBody(p.projectId, g.conflict).split('\n\n<!-- superwiki:decision ')[0]!
        : archiveSummary(p, g.reason) + '\n\n' + targets.map((f) => '• ' + f).join('\n'),
    },
  };
}
export async function listDrafts(dir: string, warnings?: string[]): Promise<Draft[]> {
  const p = await core.binding(dir);
  if (!p.memberLogin) return core.listDrafts(dir, warnings);
  const l = await readLedger(await ledgerPath(p)),
    groups = Object.values(l.groups);
  const owned = new Set([
    ...Object.keys(l.projections ?? {}),
    ...groups.flatMap((g) => (g.selected ? [g.selected.file] : [])),
  ]);
  const list = await core.listDrafts(dir, warnings, owned);
  for (const g of groups.filter(active)) {
    const item = describe(p, g);
    if (g.selected)
      item.modifiedAt = (await stat(g.selected.file).catch(() => null))?.mtime.toISOString() ?? g.modifiedAt;
    list.push(item);
  }
  return list.sort((a, b) => a.title.localeCompare(b.title));
}
export async function draftListing(dir: string) {
  const warnings: string[] = [];
  const drafts = await listDrafts(dir, warnings);
  return {
    drafts: drafts.sort(
      (a, b) => (b.modifiedAt ?? '').localeCompare(a.modifiedAt ?? '') || a.title.localeCompare(b.title),
    ),
    warnings,
  };
}
export async function readDraft(dir: string, file: string) {
  const p = await core.binding(dir),
    g = selectGroup(await readLedger(await ledgerPath(p)), file, p.projectDir);
  if (!g) return core.readDraft(dir, file);
  const draft = describe(p, g);
  if (g.selected) {
    const body = await core.maybeRead(g.selected.file);
    if (body) draft.body = body.toString('utf8');
  }
  return draft;
}
export async function localDraftPreview(dir: string, file: string) {
  const p = await core.binding(dir);
  const group = selectGroup(await readLedger(await ledgerPath(p)), file, p.projectDir);
  if (!group) return core.localDraftPreview(p, file);
  if (group.selected) {
    const body = await core.maybeRead(group.selected.file);
    if (body) group.changes[0].after = body.toString('utf8');
  }
  return view(p, group);
}
export async function trashDraft(
  dir: string,
  file: string,
  previous: string,
  trash: (path: string) => Promise<void>,
  previousAttachments?: string,
) {
  const p = await core.binding(dir);
  if (!selectGroup(await readLedger(await ledgerPath(p)), file, p.projectDir))
    return core.trashDraft(dir, file, previous, trash, previousAttachments);
  return withLedger(p, async (ledger, path) => {
    const group = selectGroup(ledger, file, p.projectDir);
    if (!group || !active(group) || group.intent) throw Error('这份草稿已变化或正在分享，请刷新待分享列表。');
    if (group.selected) {
      const change = group.changes[0];
      core.personalPage(p.projectId, p.memberLogin!, change.name);
      const memberDraft = await core.local(p, 'member-drafts', p.memberLogin!, change.name);
      const staged = await stageFile(
        p,
        group.id + '-' + core.experienceDigest(change.after).slice(0, 12),
        change.name,
      );
      if (file !== group.selected.file || (file !== memberDraft && file !== staged))
        throw Error('草稿路径已变化，请刷新待分享列表。');
      if (file === memberDraft && core.isDraftId(change.name.slice(0, -3)))
        await core.trashDraft(dir, file, previous, trash);
      else {
        if ((await core.maybeRead(file))?.toString('utf8') !== previous)
          throw Error('草稿内容已变化，请刷新后再删除。');
        await trash(file);
      }
      delete group.selected;
    } else if (describe(p, group).body !== previous) throw Error('改稿已变化，请刷新后再放弃。');
    group.obsolete = true;
    for (const [projected, entry] of Object.entries(ledger.projections ?? {})) {
      // Keep superseded generated versions out of the ordinary drafts list.
      if (entry.group === group.id && (entry.source || projected === file))
        delete ledger.projections![projected];
    }
    await core.writeJson(path, ledger);
  });
}
export async function saveDraft(dir: string, file: string, body: string, previous?: string) {
  const p = await core.binding(dir),
    g = selectGroup(await readLedger(await ledgerPath(p)), file, p.projectDir);
  if (!g) return core.saveDraft(dir, file, body, previous);
  return withLedger(p, async (l) => {
    const item = selectGroup(l, file, p.projectDir);
    if (!item?.selected || !active(item) || item.intent) throw Error('此变更组当前只支持差异预览。');
    const current = (await core.maybeRead(item.selected.file))?.toString('utf8');
    if (current !== body && current !== previous) throw Error('草稿已被修改，请重新载入并保留你的编辑。');
    await core.atomicWrite(item.selected.file, body);
    return { ...describe(p, item), body };
  });
}
async function selection(dir: string, file: string, remember: boolean) {
  const p = await core.binding(dir);
  if (!selectGroup(await readLedger(await ledgerPath(p)), file, p.projectDir))
    return remember ? core.previewForPublish(dir, file) : core.preview(dir, file);
  await core.sync(dir);
  return withLedger(p, async (l, path) => {
    const g = selectGroup(l, file, p.projectDir);
    if (!g) throw Error('变更已重新分组，请刷新待分享列表。');
    const next = await refreshGroup(p, l, path, g);
    const result = await view(p, next);
    if (remember) {
      next.previewHash = result.hash;
      if (file === g.id && g.id !== next.id && l.groups[g.id]?.closed) l.groups[g.id].previewTarget = next.id;
      await core.writeJson(path, l);
    }
    return result;
  });
}
export const preview = (dir: string, file: string) => selection(dir, file, false);
export const previewForPublish = (dir: string, file: string) => selection(dir, file, true);
export async function publish(
  input: Preview | string,
  file?: string,
  progress?: (message: string) => void,
): Promise<Submission> {
  const expected = typeof input === 'string' ? undefined : input,
    dir = typeof input === 'string' ? input : input.projectDir,
    selected = expected?.file ?? file;
  if (!selected) return core.publish(input, file, progress);
  const p = await core.binding(dir);
  if (!selectGroup(await readLedger(await ledgerPath(p)), selected, p.projectDir))
    return core.publish(input, file, progress);
  const synced = await core.sync(dir);
  if (synced.stale) throw Error('分享需要读取 Wiki 最新版本，请恢复连接并重试。');
  return withLedger(p, async (l, path) => {
    const selectedGroup = selectGroup(l, selected, p.projectDir);
    if (!selectedGroup) throw Error('变更已重新分组，请重新预览。');
    const found = selectedGroup.published ? await refreshGroup(p, l, path, selectedGroup) : selectedGroup;
    if (found.closed && !found.published) throw Error('此前投稿已结束，请重新整合并预览当前差异。');
    function confirmed(receipt: Submission) {
      if (expected && expected.hash !== receipt.hash)
        throw Error('已投稿的内容与本次预览不一致，请重新预览。');
      return recordSubmission(p, receipt);
    }
    if (found.published) return confirmed(found.published);
    const snapshot = await core.snapshotState(p);
    if (!snapshot || snapshot.stale) throw Error('需要最新的团队快照。');
    const mirror = await core.mirror(p);
    if (found.intent && found.intent.base !== snapshot.commit) {
      const branch = submissionBranch(p, found);
      const remote = await core.git(mirror, ['ls-remote', '--refs', 'origin', 'refs/heads/' + branch]);
      const previous = JSON.parse(
        await core.github(p.repo, [
          'pr',
          'list',
          '--head',
          branch,
          '--state',
          'all',
          '--json',
          'headRefName,isCrossRepository',
        ]),
      );
      if (
        !remote &&
        !previous.some(
          (pr: { headRefName: string; isCrossRepository: boolean }) =>
            pr.headRefName === branch && !pr.isCrossRepository,
        )
      ) {
        delete found.intent;
        await core.writeJson(path, l);
      }
    }
    const g = await refreshGroup(p, l, path, found);
    if (g.published) return confirmed(g.published);
    const v = await view(p, g);
    if ((expected?.hash ?? g.previewHash) !== v.hash || (expected && !core.sameWikiProject(expected, p)))
      throw Error('经验或变更组已变化，请重新预览并确认。');
    const login = (await core.currentLogin()).toLowerCase();
    if (login !== p.memberLogin || v.pr?.login !== login) throw Error('当前 GitHub 账号与成员经验不匹配。');
    if (redactExperienceText(v.body) !== v.body) throw Error('待分享经验包含敏感内容。');
    if (g.conflict) {
      const dispute = core.checkConflict(p.projectId, g.conflict, login, g.id);
      if (
        Object.values(dispute)
          .flat()
          .some((s) => typeof s === 'string' && redactExperienceText(s) !== s)
      )
        throw Error('争议材料包含敏感内容。');
      const issue = await core.shareConflictIssue(
        p.repo,
        p.projectId,
        dispute,
        login,
        await core.local(p, 'state'),
      );
      const receipt = {
        repo: p.repo,
        id: g.id,
        number: issue.number,
        url: issue.html_url,
        title: v.title,
        branch: '',
        login,
        hash: v.hash,
        kind: 'issue' as const,
      };
      g.published = receipt;
      await core.writeJson(path, l);
      return recordSubmission(p, receipt);
    }
    if (!g.intent) {
      for (const change of v.changes ?? []) {
        const archive = await core.local(p, 'cache', snapshot.cacheCommit ?? snapshot.commit, change.path);
        if (((await core.maybeRead(archive))?.toString('utf8') ?? null) !== change.before)
          throw Error('成员原文在复核时已变化，请重新预览。');
      }
      const edits: TreeEdit[] = (v.changes ?? []).map((c) =>
        c.after === null ? { path: c.path, remove: true } : { path: c.path, mode: '100644', body: c.after },
      );
      const tree = await core.writeGitTree(mirror, snapshot.commit, edits);
      g.intent = { base: snapshot.commit, tree, hash: v.hash };
      await core.writeJson(path, l);
    }
    progress?.('正在提交经确认的变更组');
    const intent = g.intent;
    if (intent.hash !== v.hash) throw Error('中断投稿与当前差异不一致。');
    const pr = await core.publishWikiRevision(
      mirror,
      { repo: p.repo, projectId: p.projectId, id: g.id, base: intent.base, tree: intent.tree },
      {
        title: v.pr.title,
        target: p.repo,
        description: v.pr.body,
        login,
        submission: true,
        inbox: {
          previousHead: g.previousHead,
          branch: g.previousSubmission?.branch,
          url: g.previousSubmission?.url,
        },
      },
    );
    const result = {
      login,
      repo: p.repo,
      id: g.id,
      number: Number(pr.url.split('/').at(-1)),
      url: pr.url,
      branch: pr.branch,
      hash: v.hash,
      title: v.title,
    };
    g.published = result;
    g.previousHead = pr.headOid;
    await core.writeJson(path, l);
    return recordSubmission(p, result);
  });
}
