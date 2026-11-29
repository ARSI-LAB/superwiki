import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkBountyDecision, discussion } from './bounty.js';
import { appendNotes, submissionFeedback, memoryPath, readMemory } from './memory.js';
import {
  assignmentReplies,
  git,
  InvalidWikiTree,
  readWikiTree,
  repoSlug,
  parseCuratorReceipt,
  withCuratorReceipt,
  type CuratorReceipt,
} from '@superwiki/core';
import {
  codexAgent,
  InvalidDecision,
  validateBounty,
  validateProposal,
  type Agent,
  type BountyDecision,
} from './agent.js';
import {
  isBounty,
  isSubmission,
  makeHost,
  type Host,
  type Comment,
  type Issue,
  type Pull,
  type Meta,
} from './github.js';
import {
  checkout,
  checkSha,
  fetchSubmission,
  prepareCommit,
  rawDraft,
  reviewReason,
  wikiAt,
  wikiTree,
} from './repository.js';
import { ensureState, readJson, storeJson, digest, type Kind, type Options, type Result } from './state.js';

export interface ProcessOptions extends Options {
  host?: Host;
  agent?: Agent;
}
interface Prepared {
  source: string;
  head: string;
  curated: string;
  baseWiki: string;
  baseMemory: string;
  originalHead: string;
  feedback: string;
  path: string;
  review: boolean;
  reason: string;
}
interface Journal {
  prepared?: Prepared;
  bounty?: { input: string; decision: BountyDecision };
  result?: Result;
  receiptIds?: number[];
}
function stamp(
  kind: Kind,
  number: number,
  status: string,
  summary: string,
  url: string,
  entryUrl?: string,
): Result {
  return {
    kind,
    number,
    status,
    summary,
    url,
    ...(entryUrl ? { entryUrl } : {}),
    at: new Date().toISOString(),
  };
}
function entryLink(repo: string, sha: string, path: string) {
  return (
    'https://github.com/' +
    repo +
    '/blob/' +
    checkSha(sha) +
    '/' +
    path.split('/').map(encodeURIComponent).join('/')
  );
}
const queues = new Map<string, Promise<unknown>>();
// Poll, Webhook and public programmatic calls share one serialized repository checkout.
export function processItem(
  repoInput: string,
  kind: Kind,
  number: number,
  options: ProcessOptions = {},
): Promise<Result> {
  const repo = repoSlug(repoInput);
  if (!Number.isSafeInteger(number) || number < 1 || !['submission', 'bounty'].includes(kind))
    throw new Error('Curator 对象类型或编号无效');
  const key = (options.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME ?? '') + '/' + repo.toLowerCase();
  const task = (queues.get(key) ?? Promise.resolve())
    .catch(() => {})
    .then(() => perform(repo, kind, number, options));
  queues.set(key, task);
  void task
    .finally(() => {
      if (queues.get(key) === task) queues.delete(key);
    })
    .catch(() => {});
  return task;
}
async function perform(repo: string, kind: Kind, number: number, options: ProcessOptions) {
  const host = options.host ?? makeHost(repo),
    agent = options.agent ?? codexAgent;
  const dirs = await ensureState(repo, options);
  const file = join(dirs.items, kind + '-' + number + '.json');
  const journal = (await readJson<Journal>(file)) ?? {};
  const save = () => storeJson(file, journal);
  const [actor, meta, comments] = await Promise.all([host.login(), host.meta(), host.comments(number)]);
  const receipt = (c: Comment) =>
    c.user.login.toLowerCase() === actor.toLowerCase() ? parseCuratorReceipt(c.body)?.receipt : undefined;
  async function report(
    status: string,
    summary: string,
    url: string,
    input: string,
    entryPath?: string,
    entryUrl?: string,
  ) {
    const existing = comments.find((c) => {
      const r = receipt(c);
      return r?.kind === kind && (kind === 'bounty' || r.status === status) && r.input === input;
    });
    const marker: CuratorReceipt = {
      v: 1,
      kind,
      status,
      input,
      ...(entryPath ? { entryPath } : {}),
      ...(entryUrl ? { entryUrl } : {}),
    };
    const item = existing ?? (await host.comment(number, withCuratorReceipt(summary, marker)));
    // Manual assignments can change even when the same Curator reply is still current.
    const assignments = kind === 'bounty' ? await host.assignmentEvents(number) : undefined;
    if (
      existing &&
      journal.receiptIds?.includes(item.id) &&
      journal.result?.status === status &&
      journal.result.at === item.updated_at &&
      isDeepStrictEqual(journal.result.assignments, assignments)
    )
      return journal.result;
    journal.receiptIds = [...new Set([...(journal.receiptIds ?? []), item.id])];
    const actualSummary = parseCuratorReceipt(item.body)?.summary ?? item.body.trim();
    journal.result = {
      ...stamp(kind, number, status, actualSummary, url, entryUrl),
      at: item.updated_at,
      assignments,
    };
    await save();
    return journal.result;
  }
  if (kind === 'bounty') {
    return bounty(await host.issue(number));
  }
  return submission(await host.pull(number));

  async function bounty(issue: Issue) {
    if (!isBounty(issue)) return stamp(kind, number, 'skipped', '当前 Issue 不是团队提问', issue.html_url);
    async function closed(closedIssue: Issue) {
      if (journal.result?.status === 'closed') return journal.result;
      const result = stamp(kind, number, 'closed', '团队问题已关闭。', issue.html_url);
      result.at = closedIssue.updated_at ?? result.at;
      result.assignments = await host.assignmentEvents(number);
      journal.result = result;
      await save();
      return result;
    }
    if (issue.state === 'closed') return closed(issue);
    if (issue.assignees.length) {
      const replied = assignmentReplies(await host.timeline(number));
      if (issue.assignees.every((a) => replied.get(a.login.toLowerCase())?.replied)) {
        // Read owners after the final timeline fetch so an intervening assignment
        // cannot be overlooked merely because the earlier owner list was complete.
        const confirmed = assignmentReplies(await host.timeline(number));
        const latest = await host.issue(number);
        if (!isBounty(latest))
          return stamp(kind, number, 'skipped', '当前 Issue 不是团队提问', issue.html_url);
        if (latest.state === 'closed') return closed(latest);
        if (
          !latest.assignees.length ||
          !latest.assignees.every((a) => confirmed.get(a.login.toLowerCase())?.replied)
        )
          return stamp(kind, number, 'changed', '分派或讨论已变化，等待重新检查。', issue.html_url);
        return closed(await host.closeIssue(number));
      }
    }
    const members = comments.filter(
      (c) => !journal.receiptIds?.includes(c.id) && receipt(c)?.kind !== 'bounty',
    );
    const input = digest([
      issue.title,
      issue.body,
      members.map((c) => [c.id, c.body, c.user.login, c.updated_at]),
    ]);
    const existing = comments.find((c) => {
      const r = receipt(c);
      return r?.kind === 'bounty' && r.input === input;
    });
    if (existing)
      return report(issue.assignees.length ? 'assigned' : 'unassigned', existing.body, issue.html_url, input);
    let decision = journal.bounty?.input === input ? journal.bounty.decision : undefined;
    const allowed = await host.assignable();
    if (!decision) {
      const base = await checkout(dirs.checkout, meta),
        wiki = await wikiAt(dirs.checkout, base, issue.title + ' ' + issue.body);
      const related = (await host.otherBounties(issue.title))
        .filter((i) => i.number !== number)
        .map((i) => ({ number: i.number, title: i.title, url: i.html_url, state: i.state }));
      decision = validateBounty(
        await agent.bounty({
          repo,
          issue: { title: issue.title, body: issue.body, url: issue.html_url, assignees: issue.assignees },
          ...discussion(comments, (c) => receipt(c)?.kind === 'bounty'),
          related,
          wikiCommit: base,
          wikiURL: 'https://github.com/' + repo + '/blob/' + base + '/',
          wiki: wiki.pages,
          curatorMemory: (await readMemory(dirs.checkout, base)).body,
          omittedWikiPages: wiki.omitted,
          assignable: allowed,
        }),
      );
      decision = checkBountyDecision(
        decision,
        allowed,
        wiki.pages,
        'https://github.com/' + repo + '/blob/' + base + '/',
        related,
      );
      journal.bounty = { input, decision };
      await save();
    }
    const [latest, newComments] = await Promise.all([host.issue(number), host.comments(number)]);
    const version = digest([
      latest.title,
      latest.body,
      newComments
        .filter((c) => !journal.receiptIds?.includes(c.id) && receipt(c)?.kind !== 'bounty')
        .map((c) => [c.id, c.body, c.user.login, c.updated_at]),
    ]);
    if (!isBounty(latest) || latest.state !== 'open' || input !== version)
      return stamp(kind, number, 'changed', '团队提问已更新，等待下一轮', issue.html_url);
    const owners = latest.assignees.map((person) => person.login);
    if (!owners.length && decision.action === 'assigned') {
      const match = allowed.find((login) => login.toLowerCase() === decision.assignee.toLowerCase());
      if (match) {
        await host.assign(number, match);
        owners.push(match);
      }
    }
    const summary = owners.length ? '负责人：' + owners.map((login) => '@' + login).join('、') : '未分派。';
    return report(
      owners.length ? 'assigned' : 'unassigned',
      decision.reply + '\n\n' + summary,
      issue.html_url,
      input,
    );
  }
  async function submission(pr: Pull) {
    if (!isSubmission(pr, repo) || pr.base.ref !== meta.default_branch)
      return stamp(kind, number, 'skipped', '此 PR 不属于当前默认分支的同仓分享', pr.html_url);
    const existing = journal.prepared;
    async function recordTerminal(status: 'merged' | 'closed', summary: string) {
      if (journal.result?.status === status) return journal.result;
      journal.result = stamp(kind, number, status, summary, pr.html_url);
      await save();
      return journal.result;
    }
    if (pr.merged) {
      if (!existing || !pr.merge_commit_sha) return recordTerminal('merged', '分享已合并');
      const base = await checkout(dirs.checkout, meta);
      const sha = checkSha(pr.merge_commit_sha);
      let url: string | undefined;
      try {
        await git(dirs.checkout, ['merge-base', '--is-ancestor', sha, base]);
        await git(dirs.checkout, ['merge-base', '--is-ancestor', existing.curated, checkSha(pr.head.sha)]);
        await git(dirs.checkout, ['cat-file', '-e', sha + ':' + existing.path]);
        url = entryLink(repo, sha, existing.path);
      } catch {
        /* A maintainer can change the reviewed entry path before merging. */
      }
      return report(
        'merged',
        url ? '已合并。正式条目：' + url : '分享已合并，请从该提交核对最终收录的条目。',
        pr.html_url,
        existing.source,
        url ? existing.path : undefined,
        url,
      );
    }
    if (pr.state !== 'open') return recordTerminal('closed', '分享已关闭');
    let source = digest([repo.toLowerCase(), number, pr.head.sha]);
    const manual = async (reason: string, input = source, path?: string) => {
      if (!pr.labels.some((x) => x.name === 'superwiki-review')) await host.label(number, 'superwiki-review');
      return report('review', '等待审阅。' + reason, pr.html_url, input, path);
    };
    if (
      pr.user?.login?.toLowerCase() !== pr.head.ref.split('/')[1].toLowerCase() ||
      !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association)
    ) {
      return manual('分享分支与作者身份或仓库成员资格无法对应，请核对分享来源。');
    }
    if (pr.draft) return stamp(kind, number, 'draft', '等待作者完成草稿 PR', pr.html_url);
    const feedbackFor = (items: Comment[]) =>
      submissionFeedback(
        host,
        pr,
        meta.owner.login,
        items.filter((c) => !receipt(c) && !journal.receiptIds?.includes(c.id)),
      );
    let feedback;
    try {
      feedback = await feedbackFor(comments);
    } catch (error) {
      if (error instanceof InvalidDecision) return manual(error.message);
      throw error;
    }
    const feedbackId = feedback.length ? digest(feedback) : '';
    if (feedbackId) source = digest([source, feedbackId]);
    const tracked =
      existing && [existing.head, existing.curated].includes(pr.head.sha) ? existing : undefined;
    const reconsider = tracked && tracked.feedback !== feedbackId;
    const reviewInput = !reconsider && tracked?.curated === pr.head.sha ? tracked.source : source;
    const earlier = comments.find((c) => {
      const r = receipt(c);
      return r?.kind === 'submission' && r.status === 'review' && r.input === reviewInput;
    });
    if (earlier && pr.labels.some((x) => x.name === 'superwiki-review'))
      return report('review', earlier.body, pr.html_url, reviewInput, receipt(earlier)?.entryPath);
    const base = await checkout(dirs.checkout, meta);
    await fetchSubmission(dirs.checkout, meta, pr);
    let prepared = tracked;
    if (!prepared || reconsider) {
      const originalHead = tracked?.originalHead ?? pr.head.sha;
      const original = await rawDraft(
        dirs.checkout,
        { ...pr, head: { ...pr.head, sha: originalHead } },
        base,
      );
      if (!original) return manual('当前分享包含额外提交、路径或文件类型，请检查完整差异。');
      const wiki = await wikiAt(dirs.checkout, base, original.body);
      let memory;
      try {
        memory = await readMemory(dirs.checkout, base);
      } catch (error) {
        if (error instanceof InvalidDecision) return manual(error.message);
        throw error;
      }
      const context = {
        repo,
        sourcePR: pr.html_url,
        original: original.body,
        submittedPath: original.path,
        skillFiles: original.skill ? original.files.map((f) => f.path) : undefined,
        skillReferences: original.skill ? original.references : undefined,
        wiki: wiki.pages,
        omittedWikiPages: wiki.omitted,
        defaultCommit: base,
        curatorMemory: memory.body,
        submissionFeedback: feedback,
        previousClassification: tracked && { path: tracked.path, reason: tracked.reason },
      };
      let proposal;
      try {
        proposal = validateProposal(await agent.submission(context));
      } catch (error) {
        if (error instanceof InvalidDecision) return manual(error.message + '，请检查原稿和建议位置。');
        throw error;
      }
      const parts = proposal.path.split('/');
      const isSkill = parts.at(-1) === 'SKILL.md';
      if (!wiki.paths.has(proposal.path)) {
        const enoughLevels = parts[1] === 'project' ? 3 : 4;
        if (
          parts.length < enoughLevels + Number(isSkill) ||
          !parts.slice(1, -1).every((part) => /^[a-zA-Z0-9_-]+$/.test(part))
        )
          return manual('请按英文项目、领域或成员目录归类，Skill 需要独立子目录。');
      }
      if (original.skill && !proposal.path.endsWith('/SKILL.md'))
        return manual('请为完整 Skill 选择正式目录并保留 SKILL.md 入口。');
      if (
        original.skill &&
        [...wiki.paths].some((path) => path.startsWith(proposal.path.slice(0, -'SKILL.md'.length)))
      )
        return manual('目标 Skill 目录已有内容，请核对整个目录后整理。');
      const reason =
        reviewReason(proposal, original.body, wiki.pages) ||
        (original.unreadAttachments ? '请核对未完整纳入审阅的 Skill 配套文件。' : '');
      const changedBase =
        (await wikiTree(dirs.checkout, original.parent)) !== (await wikiTree(dirs.checkout, base));
      // Preserve the original PR branch's unrelated Markdown when its base is older.
      const draftWiki = changedBase ? await wikiAt(dirs.checkout, original.parent, original.body) : wiki;
      if (
        !Object.hasOwn(draftWiki.pages, 'wiki/index.md') ||
        [wiki, draftWiki].some(
          (context) => context.paths.has(proposal.path) && !Object.hasOwn(context.pages, proposal.path),
        )
      ) {
        return manual('所需的正文或索引无法完整读取，请在原稿上人工整理。');
      }
      if (
        [...draftWiki.paths].some(
          (path) => path.startsWith(proposal.path + '/') || proposal.path.startsWith(path + '/'),
        )
      )
        return manual('建议条目与已有目录或文件路径冲突，请核对相关路径。');
      let curated: string;
      let proposedMemory: string | undefined;
      try {
        if (proposal.memoryNotes?.length) {
          const next = appendNotes(memory.body, proposal.memoryNotes, feedback);
          if (next !== memory.body) {
            // Append on the PR's own base. Git can then preserve or flag concurrent handbook edits at merge.
            const draftMemory = await readMemory(dirs.checkout, originalHead);
            const amended =
              draftMemory.oid === memory.oid
                ? next
                : appendNotes(draftMemory.body, proposal.memoryNotes, feedback);
            if (amended !== draftMemory.body) proposedMemory = amended;
          }
        }
        curated = await prepareCommit(
          dirs.checkout,
          actor,
          pr,
          original,
          proposal,
          draftWiki,
          source,
          proposedMemory,
        );
      } catch (error) {
        if (error instanceof InvalidDecision) return manual(error.message);
        throw error;
      }
      prepared = {
        source,
        head: pr.head.sha,
        originalHead,
        feedback: feedbackId,
        curated,
        path: proposal.path,
        baseWiki: await wikiTree(dirs.checkout, base),
        baseMemory: memory.oid,
        reason:
          [proposal.reason, reason && reason !== proposal.reason ? reason : ''].filter(Boolean).join(' ') +
          (proposedMemory !== undefined ? ' 请一并审阅 ' + memoryPath + ' 中的约定，合并后生效。' : '') +
          (changedBase ? ' 原始分享之后默认分支 Wiki 已更新。' : '') +
          (wiki.omitted
            ? ' 知识库有 ' + wiki.omitted + ' 个 Markdown 页面未纳入本次审阅，请核对是否存在冲突。'
            : ''),
        review:
          proposedMemory !== undefined ||
          changedBase ||
          wiki.omitted > 0 ||
          Boolean(reason) ||
          pr.labels.some((x) => x.name === 'superwiki-review'),
      };
      await git(dirs.checkout, ['update-ref', 'refs/superwiki/prepared/' + number, curated]);
      journal.prepared = prepared;
      await save();
    }
    try {
      await readWikiTree(dirs.checkout, prepared.curated);
    } catch (error) {
      if (error instanceof InvalidWikiTree) return manual('成员无法同步整理后的快照。' + error.message);
      throw error;
    }
    if (pr.head.sha === prepared.head) {
      if (feedback.length && !isDeepStrictEqual(await feedbackFor(await host.comments(number)), feedback))
        return stamp(kind, number, 'changed', 'PR 反馈已更新，等待重新整理。', pr.html_url);
      const current = await host.pull(number);
      if (
        !isSubmission(current, repo) ||
        current.base.ref !== meta.default_branch ||
        current.state !== 'open' ||
        current.head.sha !== prepared.head
      )
        return stamp(kind, number, 'changed', '分享标记或提交已变化，待重新核对', pr.html_url);
      // The commit has the exact reviewed input as parent. Non-fast-forward pushes fail.
      await git(dirs.checkout, [
        'push',
        '--quiet',
        '--',
        meta.clone_url,
        prepared.curated + ':refs/heads/' + pr.head.ref,
      ]);
    }
    const latest = await host.pull(number);
    if (latest.merged) return submission(latest);
    if (
      latest.state !== 'open' ||
      !isSubmission(latest, repo) ||
      latest.head.sha !== prepared.curated ||
      latest.base.ref !== meta.default_branch
    )
      return stamp(kind, number, 'changed', '提交已变化，待重新核对', pr.html_url);
    const verifiedBase = await checkout(dirs.checkout, meta);
    if (latest.draft || latest.labels.some((x) => x.name === 'superwiki-review'))
      return manual(prepared.reason + ' 此分享已标记为待审。', prepared.source, prepared.path);
    if ((await wikiTree(dirs.checkout, verifiedBase)) !== prepared.baseWiki)
      return manual(
        '审阅期间默认分支的 Wiki 已变化，请核对最新规则、索引及正文。',
        prepared.source,
        prepared.path,
      );
    if (['blocked', 'dirty', 'unstable', 'behind'].includes(latest.mergeable_state ?? ''))
      return manual(
        'GitHub 当前合并状态为 ' + latest.mergeable_state + '，请确认分支保护、冲突和检查结果。',
        prepared.source,
        prepared.path,
      );
    if (prepared.review) return manual(prepared.reason, prepared.source, prepared.path);
    try {
      if ((await readMemory(dirs.checkout, verifiedBase)).oid !== prepared.baseMemory)
        return manual('审阅期间整理记忆已变化，请按最新约定核对分类。', prepared.source, prepared.path);
      if (!isDeepStrictEqual(await feedbackFor(await host.comments(number)), feedback))
        return stamp(kind, number, 'changed', 'PR 反馈已更新，等待重新整理。', pr.html_url);
    } catch (error) {
      if (error instanceof InvalidDecision) return manual(error.message, prepared.source, prepared.path);
      throw error;
    }
    let merged;
    try {
      merged = await host.merge(number, prepared.curated, mergeMethod(meta));
    } catch (error) {
      if (
        /rate limit|abuse detection/i.test(String(error)) ||
        !/(?:HTTP (?:405|409|422)|branch protect|required review|required status|not mergeable)/i.test(
          String(error),
        )
      )
        throw error;
      return manual('GitHub 要求人工处理：' + (error as Error).message, prepared.source, prepared.path);
    }
    if (!merged.merged) return manual(merged.message, prepared.source, prepared.path);
    const url = entryLink(repo, merged.sha, prepared.path);
    return report(
      'merged',
      prepared.reason + '\n\n已合并。正式条目：' + url,
      pr.html_url,
      prepared.source,
      prepared.path,
      url,
    );
  }
}
function mergeMethod(meta: Meta) {
  if (meta.allow_merge_commit) return 'merge';
  if (meta.allow_squash_merge) return 'squash';
  if (meta.allow_rebase_merge) return 'rebase';
  throw new Error('该仓库没有已启用的合并方式');
}
