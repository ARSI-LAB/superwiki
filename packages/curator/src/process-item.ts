import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runIssueAgent, withTeamCheckout } from './team-agent.js';
import {
  commitGitTree,
  git,
  repositoryFileUrl,
  hasLabel,
  repoSlug,
  parseCuratorReceipt,
  withCuratorReceipt,
  type CuratorReceipt,
} from '@superwiki/core';
import {
  isBounty,
  memberPull,
  makeHost,
  type Host,
  type Comment,
  type Issue,
  type Pull,
  type Meta,
} from './github.js';
import { checkout, checkSha, fetchSubmission, memberChanges } from './repository.js';
import { ensureState, readJson, storeJson, digest, type Kind, type Options, type Result } from './state.js';

import { prepareWikiTree } from './dreaming.js';

export interface ProcessOptions extends Options {
  host?: Host;
  agent?: { bounty: typeof runIssueAgent };
}
interface Journal {
  resolution?: { version: string; base: string; summary: string; owners: string[]; input: string };
  archive?: { head: string; path?: string; source: string };
  bounty?: { completedInput: string; summary: string; owners: string[] };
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
  return repositoryFileUrl(repo, checkSha(sha), path);
}
const queues = new Map<string, Promise<unknown>>();
// Polling and public programmatic calls share one serialized repository checkout.
export function processItem(
  repoInput: string,
  kind: Kind,
  number: number,
  options: ProcessOptions,
): Promise<Result> {
  const repo = repoSlug(repoInput);
  if (!Number.isSafeInteger(number) || number < 1 || !['submission', 'bounty'].includes(kind))
    throw new Error('Curator 对象类型或编号无效');
  const key =
    (options.stateDir ?? process.env.SUPERWIKI_CURATOR_HOME ?? '') +
    '/' +
    repo.toLowerCase() +
    '/' +
    options.projectId;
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
  const host = options.host ?? makeHost(repo, options.projectId);
  const dirs = await ensureState(repo, options);
  const file = join(dirs.items, kind + '-' + number + '.json');
  const journal = (await readJson<Journal>(file)) ?? {};
  const save = () => storeJson(file, journal);
  const meta = await host.meta();
  async function report(
    status: string,
    summary: string,
    url: string,
    input: string,
    entryPath?: string,
    entryUrl?: string,
  ) {
    const [actor, comments] = await Promise.all([host.login(), host.comments(number)]);
    const existing = comments.find((c) => {
      const r =
        c.user.login.toLowerCase() === actor.toLowerCase() ? parseCuratorReceipt(c.body)?.receipt : undefined;
      return r?.kind === kind && r.status === status && r.input === input;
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
    if (
      existing &&
      journal.receiptIds?.includes(item.id) &&
      journal.result?.status === status &&
      journal.result.at === item.updated_at
    )
      return journal.result;
    journal.receiptIds = [...new Set([...(journal.receiptIds ?? []), item.id])];
    const actualSummary = parseCuratorReceipt(item.body)?.summary ?? item.body.trim();
    journal.result = {
      ...stamp(kind, number, status, actualSummary, url, entryUrl),
      at: item.updated_at,
    };
    await save();
    return journal.result;
  }
  if (kind === 'bounty') {
    return bounty(await host.issue(number));
  }
  return submission(await host.pull(number));

  async function bounty(issue: Issue) {
    if (!isBounty(issue, options.projectId))
      return stamp(kind, number, 'skipped', '当前 Issue 不是团队提问', issue.html_url);
    async function closed(closedIssue: Issue) {
      if (journal.result?.status === 'closed' && !journal.resolution) return journal.result;
      const result = stamp(
        kind,
        number,
        'closed',
        journal.resolution?.summary ?? '团队问题已关闭。',
        issue.html_url,
      );
      result.at = closedIssue.updated_at ?? result.at;
      result.assignments = await host.assignmentEvents(number);
      delete journal.bounty;
      delete journal.resolution;
      journal.result = result;
      await save();
      return result;
    }
    if (issue.state === 'closed') return closed(issue);
    async function waitForHuman(current: Issue) {
      delete journal.resolution;
      delete journal.bounty;
      journal.result = stamp(
        kind,
        number,
        'review',
        current.assignees.length ? '等待负责人完成人工处理。' : '等待成员认领。',
        current.html_url,
      );
      await save();
      return journal.result;
    }
    if (hasLabel(issue, 'needs-human')) return waitForHuman(issue);
    const [actor, comments] = await Promise.all([host.login(), host.comments(number)]);
    const receipt = (c: Comment) =>
      c.user.login.toLowerCase() === actor.toLowerCase() ? parseCuratorReceipt(c.body)?.receipt : undefined;
    function discussionVersion(current: Issue, rows: Comment[]) {
      return digest([
        current.title,
        current.body,
        rows
          .filter((c) => !journal.receiptIds?.includes(c.id) && receipt(c)?.kind !== 'bounty')
          .map((c) => [c.id, c.body, c.user.login, c.updated_at]),
      ]);
    }
    const base = await checkout(dirs.checkout, meta, options.projectId);
    const version = discussionVersion(issue, comments);
    const knowledge = await git(dirs.checkout, [
      'rev-parse',
      base + ':' + options.projectId,
      base + ':format.md',
    ]);
    // Revisit open issues last checked under the former manual-close workflow.
    const input = digest(['issue-resolution-v1', version, knowledge]);
    const ownersOf = (i: Issue) => i.assignees.map((a) => a.login.toLowerCase()).sort();
    const prior = journal.bounty;
    if (
      prior?.completedInput === input &&
      journal.result &&
      journal.result.status !== 'closed' &&
      isDeepStrictEqual(prior.owners, ownersOf(issue))
    )
      return journal.result;
    const changed = () => stamp(kind, number, 'changed', '讨论或 Wiki 已变化，将重新检查。', issue.html_url);
    async function finishResolution(plan: NonNullable<Journal['resolution']>) {
      const checkIssue = async () => {
        const [latest, rows] = await Promise.all([host.issue(number), host.comments(number)]);
        if (latest.state === 'closed') return closed(latest);
        if (hasLabel(latest, 'needs-human')) return waitForHuman(latest);
        if (
          !isBounty(latest, options.projectId) ||
          discussionVersion(latest, rows) !== plan.version ||
          !isDeepStrictEqual(ownersOf(latest), plan.owners)
        )
          return changed();
      };
      const stale = await checkIssue();
      if (stale) return stale;
      if ((await checkout(dirs.checkout, meta, options.projectId)) !== plan.base) return changed();
      const marker = { v: 1, kind: 'bounty', status: 'answered', input: plan.input } as const;
      const delivered = (await host.comments(number)).some((c) => {
        const r = receipt(c);
        return r?.kind === 'bounty' && r.status === marker.status && r.input === marker.input;
      });
      if (!delivered) await host.comment(number, withCuratorReceipt(plan.summary, marker));
      const latest = await checkIssue();
      if (latest) return latest;
      return closed(await host.closeIssue(number));
    }
    const pending = journal.resolution;
    if (
      pending &&
      pending.version === version &&
      pending.base === base &&
      isDeepStrictEqual(pending.owners, ownersOf(issue))
    )
      return finishResolution(pending);
    const act = options.agent?.bounty ?? runIssueAgent;
    const outcome = await withTeamCheckout(dirs.checkout, base, options.projectId, async (dir) => {
      const decision = await act(dir, {
        repo,
        projectId: options.projectId,
        base,
        number,
        receipt: withCuratorReceipt('', { v: 1, kind: 'bounty', input, status: 'reviewed' }).trim(),
      });
      if (!decision.resolved) return { ...decision, commit: base };
      const sources = new Set([
        issue.html_url,
        ...comments.map((c) => issue.html_url + '#issuecomment-' + c.id),
      ]);
      const tree = await prepareWikiTree(
        dirs.checkout,
        dir,
        base,
        repo,
        options.projectId,
        undefined,
        sources,
      );
      const commit =
        tree === (await git(dirs.checkout, ['rev-parse', base + '^{tree}']))
          ? base
          : await commitGitTree(dirs.checkout, {
              tree,
              parent: base,
              title: '整理团队提问 #' + number,
              login: actor,
            });
      return { ...decision, commit };
    });
    const { summary, resolved, commit } = outcome;
    const [current, rows] = await Promise.all([host.issue(number), host.comments(number)]);
    if (current.state === 'closed') return closed(current);
    if (hasLabel(current, 'needs-human')) return waitForHuman(current);
    if (!isBounty(current, options.projectId) || discussionVersion(current, rows) !== version)
      return changed();
    if (resolved) {
      if (!isDeepStrictEqual(ownersOf(issue), ownersOf(current))) return changed();
      journal.resolution = {
        version,
        base: commit,
        owners: ownersOf(current),
        input,
        summary:
          summary +
          (commit === base ? '' : '\n\nWiki 更新：https://github.com/' + repo + '/commit/' + commit),
      };
      await save();
      if (commit !== base) {
        const ref = 'refs/heads/' + meta.default_branch;
        await git(dirs.checkout, [
          'push',
          '--force-with-lease=' + ref + ':' + base,
          '--',
          meta.clone_url,
          commit + ':' + ref,
        ]);
      }
      return finishResolution(journal.resolution);
    }
    delete journal.resolution;
    const owners = ownersOf(current);
    journal.bounty = { completedInput: input, summary, owners };
    journal.result = {
      ...stamp(
        kind,
        number,
        owners.length ? 'assigned' : 'unassigned',
        summary + '\n\n' + (owners.length ? '负责人：' + owners.map((o) => '@' + o).join('、') : '未分派。'),
        issue.html_url,
      ),
      assignments: await host.assignmentEvents(number),
    };
    await save();
    return journal.result;
  }
  async function submission(pr: Pull) {
    if (pr.base.ref !== meta.default_branch)
      return stamp(kind, number, 'skipped', '此 PR 不属于当前默认分支的同仓分享', pr.html_url);
    const archive = journal.archive;
    async function recordTerminal(status: 'merged' | 'closed' | 'review', summary: string) {
      if (journal.result?.status === status && journal.result.summary === summary) return journal.result;
      journal.result = stamp(kind, number, status, summary, pr.html_url);
      await save();
      return journal.result;
    }
    if ((pr.merged || pr.state !== 'open') && !journal.archive && !journal.result)
      return stamp(kind, number, 'skipped', '其他 PR 由仓库成员处理。', pr.html_url);
    if (pr.merged) {
      if (archive && archive.head === pr.head.sha && pr.merge_commit_sha) {
        const sha = checkSha(pr.merge_commit_sha);
        const url = archive.path
          ? entryLink(repo, sha, archive.path)
          : 'https://github.com/' + repo + '/commit/' + sha;
        return report('merged', '成员目录已合入。' + url, pr.html_url, archive.source, archive.path, url);
      }
      return recordTerminal('merged', '分享已合并');
    }
    if (pr.state !== 'open') return recordTerminal('closed', '分享已关闭');
    const source = digest([repo.toLowerCase(), number, pr.head.sha]);
    const manual = async (reason: string) => {
      const result = await report(
        'review',
        reason + ' 请负责人处理后移除 needs-human。',
        pr.html_url,
        digest([source, reason]),
      );
      await host.label(number, 'needs-human');
      return result;
    };
    if (pr.draft) return stamp(kind, number, 'draft', '等待作者完成草稿 PR', pr.html_url);
    const reviewOutsideMemberDirectory = async () => {
      const paths = await host.pullPaths(number);
      if (
        !hasLabel(pr, 'project:' + options.projectId) &&
        !paths.some((path) => path.startsWith(options.projectId + '/'))
      )
        return stamp(kind, number, 'skipped', '此 PR 不属于当前项目。', pr.html_url);
      if (hasLabel(pr, 'needs-human')) return recordTerminal('review', '等待人工处理。');
      return manual('请维护者认领、审阅并手动合并此知识变更，或关闭 PR。');
    };
    if (!memberPull(pr, repo)) return reviewOutsideMemberDirectory();
    const base = await checkout(dirs.checkout, meta, options.projectId);
    await fetchSubmission(dirs.checkout, meta, pr);
    const changes = await memberChanges(dirs.checkout, pr, base, options.projectId);
    if (!changes) return reviewOutsideMemberDirectory();
    const path = changes.entry;
    const latest = await host.pull(number);
    if (
      latest.head.sha !== pr.head.sha ||
      latest.base.sha !== pr.base.sha ||
      (latest.base.sha && latest.base.sha !== base) ||
      latest.state !== 'open' ||
      latest.draft ||
      latest.base.ref !== meta.default_branch ||
      !memberPull(latest, repo) ||
      latest.user?.login !== pr.user?.login
    )
      return stamp(kind, number, 'changed', '投稿已更新，等待重新检查。', pr.html_url);
    if (hasLabel(latest, 'needs-human')) return recordTerminal('review', '等待人工处理。');
    if (latest.requested_reviewers?.length || latest.requested_teams?.length)
      return manual('请指定的审阅人检查此投稿。');
    const review = await host.pullReview(number);
    if (review.reviewDecision === 'CHANGES_REQUESTED') return manual('请作者按审阅意见修改此投稿。');
    if (review.reviewDecision === 'REVIEW_REQUIRED') return manual('请维护者认领并完成 GitHub 要求的审阅。');
    const waiting = review.statusCheckRollup?.some((check) =>
      check.status ? check.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(check.state ?? ''),
    );
    if (waiting && ['blocked', 'unstable'].includes(latest.mergeable_state ?? ''))
      return stamp(kind, number, 'changed', '等待 GitHub 自动检查完成。', pr.html_url);

    if (['dirty', 'blocked', 'unstable', 'behind'].includes(latest.mergeable_state ?? ''))
      return manual('GitHub 合并状态为 ' + latest.mergeable_state + '，请检查冲突、审批和分支保护。');

    journal.archive = { head: pr.head.sha, path, source };
    await save();
    let merged;
    try {
      merged = await host.merge(number, pr.head.sha, mergeMethod(meta));
    } catch (error) {
      if (
        /rate limit|abuse detection/i.test(String(error)) ||
        !/(?:HTTP (?:405|409|422)|branch protect|required review|required status|not mergeable)/i.test(
          String(error),
        )
      )
        throw error;
      return manual('GitHub 要求人工处理：' + (error as Error).message);
    }
    if (!merged.merged) return manual(merged.message);
    const url = path
      ? entryLink(repo, merged.sha, path)
      : 'https://github.com/' + repo + '/commit/' + merged.sha;
    return report('merged', '成员目录已合入。' + url, pr.html_url, source, path, url);
  }
}
function mergeMethod(meta: Meta) {
  if (meta.allow_merge_commit) return 'merge';
  if (meta.allow_squash_merge) return 'squash';
  if (meta.allow_rebase_merge) return 'rebase';
  throw new Error('该仓库没有已启用的合并方式');
}
