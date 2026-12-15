import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { recheckPull } from './pull-recheck.js';
import { runIssueAgent, withTeamCheckout } from './team-agent.js';
import {
  workRoute,
  reviewStatus,
  projectPull,
  workChanged,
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
  isProjectQuestion,
  memberPull,
  makeHost,
  type Host,
  type Comment,
  type Issue,
  type Pull,
  type Meta,
} from './github.js';
import { checkout, checkSha, fetchSubmission, memberChanges, submissionRefsMatch } from './repository.js';
import { ensureState, readJson, storeJson, digest, type Kind, type Options, type Result } from './state.js';

import { assertNoPendingDecisions, prepareWikiTree } from './dreaming.js';

export interface ProcessOptions extends Options {
  host?: Host;
  agent?: { bounty: typeof runIssueAgent; recheckPull?: typeof recheckPull };
}
const recheckMs = 24 * 60 * 60 * 1000;
interface Journal {
  revision?: { head: string; at: number; owners: string[]; amend: boolean; evidence: string };
  pendingNotice?: { reason: string; input: string; owners: string[]; head?: string };
  escalatedReview?: string;
  resolution?: { version: string; base: string; summary: string; owners: string[]; input: string };
  archive?: { head: string; path?: string; source: string };
  bounty?: { completedInput: string; summary: string; owners: string[] };
  result?: Result;
  receiptIds?: number[];
  round?: number;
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
  // A field update can succeed even when the subsequent explanation was not delivered.
  async function sendNotice(item: Issue, head?: string) {
    const pending = journal.pendingNotice;
    if (!pending) return;
    const route = workRoute(item);
    if (
      item.state === 'open' &&
      route.human &&
      pending.head === head &&
      isDeepStrictEqual(route.owners, pending.owners)
    )
      await report('review', pending.reason, item.html_url, pending.input);
    delete journal.pendingNotice;
    await save();
  }
  async function assignmentTime(owners: string[]) {
    const last = (await host.assignmentEvents(number)).find(
      (e) => e.action === 'assigned' && owners.includes(e.login.toLowerCase()),
    );
    const at = Date.parse(last?.at ?? '');
    return Number.isFinite(at) ? Math.min(Date.now(), at) : Date.now();
  }
  if (kind === 'bounty') {
    return bounty(await host.issue(number));
  }
  return submission(await host.pull(number));

  async function bounty(issue: Issue) {
    if (!isProjectQuestion(issue, options.projectId))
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
    await sendNotice(issue);
    if (issue.state === 'closed') return closed(issue);
    // A locally observed close also distinguishes rounds if the events feed is lagging.
    if (journal.result?.status === 'closed') {
      journal.round = (journal.round ?? 0) + 1;
      delete journal.result;
      await save();
    }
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
        ...(current.reopened || journal.round ? [[current.reopened, journal.round]] : []),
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
    const sameOwners = prior && isDeepStrictEqual(prior.owners, ownersOf(issue));
    const lastCheck =
      sameOwners && journal.result
        ? Date.parse(journal.result.at)
        : issue.assignees.length
          ? await assignmentTime(ownersOf(issue))
          : Date.now();
    const reassess = Date.now() - lastCheck >= recheckMs;
    if (
      !reassess &&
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
          !isProjectQuestion(latest, options.projectId) ||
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
        reassess,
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
    const { summary, resolved, commit, answer } = outcome;
    const [current, rows] = await Promise.all([host.issue(number), host.comments(number)]);
    if (current.state === 'closed') return closed(current);
    if (hasLabel(current, 'needs-human')) return waitForHuman(current);
    if (!isProjectQuestion(current, options.projectId) || discussionVersion(current, rows) !== version)
      return changed();
    if (resolved) {
      if (!isDeepStrictEqual(ownersOf(issue), ownersOf(current))) return changed();
      if (commit !== base)
        await assertNoPendingDecisions(dirs.checkout, base, commit, repo, options.projectId, host);
      journal.resolution = {
        version,
        base: commit,
        owners: ownersOf(current),
        // Wiki changes can warrant a fresh investigation without changing the public answer.
        // A lost comment response or close request must not publish that same answer twice.
        input: digest(['issue-answer', version, answer.trim()]),
        summary:
          answer + (commit === base ? '' : '\n\nWiki 更新：https://github.com/' + repo + '/commit/' + commit),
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
    if (outcome.next && outcome.next !== 'none') {
      if (!isDeepStrictEqual(ownersOf(issue), ownersOf(current))) return changed();
      const human = outcome.next !== 'assign';
      const target = { human, owners: outcome.next === 'team' ? [] : outcome.owners };
      if (human) {
        journal.pendingNotice = {
          reason: summary,
          input: digest([input, target]),
          owners: [...new Set(target.owners.map((o) => o.toLowerCase()))].sort(),
        };
        await save();
      }
      const saved = await host.handoff(current, target);
      if (human) {
        const latest = await host.issue(number);
        await sendNotice(latest);
        return hasLabel(latest, 'needs-human') ? waitForHuman(latest) : changed();
      }
      current.assignees = saved.assignees ?? [];
    }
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
    await sendNotice(pr, pr.head.sha);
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
    if (pr.draft) return stamp(kind, number, 'draft', '等待作者完成草稿 PR', pr.html_url);
    const paths = hasLabel(pr, 'project:' + options.projectId) ? [] : await host.pullPaths(number);
    if (!projectPull(pr, options.projectId, paths))
      return stamp(kind, number, 'skipped', '此 PR 不属于当前项目。', pr.html_url);
    const changed = () => stamp(kind, number, 'changed', '投稿或分派已变化，等待重新检查。', pr.html_url);
    async function transition(human: boolean, owners: string[]) {
      const current = await host.pull(number);
      if (
        current.head.sha !== pr.head.sha ||
        current.base.sha !== pr.base.sha ||
        current.state !== 'open' ||
        current.draft ||
        workChanged(pr, current)
      )
        return false;
      await host.handoff(current, { human, owners });
      return true;
    }
    const route = workRoute(pr);
    const review = await host.pullReview(number);
    if (
      (review.headRefOid !== undefined && review.headRefOid !== pr.head.sha) ||
      (review.baseRefName !== undefined && review.baseRefName !== pr.base.ref)
    )
      return changed();
    const { request, needsChanges, revised } = reviewStatus(review, pr.head.sha);
    const reviewId = digest([pr.head.sha, request?.submittedAt, request?.author?.login]);
    const manual = async (reason: string, owners: string[] = []) => {
      journal.pendingNotice = {
        reason: reason + (owners.length ? '' : ' 请在团队待办认领。'),
        input: digest([source, reason, owners]),
        owners: [...new Set(owners.map((o) => o.toLowerCase()))].sort(),
        head: pr.head.sha,
      };
      await save();
      if (!(await transition(true, owners))) {
        delete journal.pendingNotice;
        await save();
        return changed();
      }
      delete journal.revision;
      journal.escalatedReview = needsChanges ? reviewId : undefined;
      await save();
      const current = await host.pull(number);
      await sendNotice(current, current.head.sha);
      return journal.result?.status === 'review' ? journal.result : changed();
    };
    const author = pr.user?.login?.toLowerCase();
    const decision = pr.head.ref.startsWith('decisions/' + options.projectId + '/');
    const newVersion = revised || (journal.revision?.amend && journal.revision.head !== pr.head.sha);
    if (newVersion && (!route.human || (route.owners.length === 1 && route.owners[0] === author)))
      return manual('改稿已提交，请重新审阅当前版本。');
    const amend = !!(
      needsChanges &&
      author &&
      !decision &&
      ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association)
    );
    const evidence = digest([pr.comments, pr.body, review.reviews, review.reviewDecision]);
    if (amend && author) {
      if (route.human && (route.owners.includes(author) || journal.escalatedReview === reviewId))
        return recordTerminal('review', '等待人工处理。');
      const alreadyInvestigating =
        journal.revision?.amend &&
        journal.revision.head === pr.head.sha &&
        isDeepStrictEqual(journal.revision.owners, route.owners);
      if (route.human || !route.owners.length || (!route.owners.includes(author) && !alreadyInvestigating)) {
        if (!(await transition(false, [author]))) return changed();
        journal.revision = { head: pr.head.sha, at: Date.now(), owners: [author], amend: true, evidence };
        delete journal.escalatedReview;
        await save();
        return recordTerminal('review', '已交作者的个人助手核对审阅意见。');
      }
    }
    if (route.human) return recordTerminal('review', '等待人工处理。');
    const waiting = review.statusCheckRollup?.some((check) =>
      check.status ? check.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(check.state ?? ''),
    );
    if (route.queue === 'assistant') {
      if (
        !journal.revision ||
        journal.revision.head !== pr.head.sha ||
        journal.revision.amend !== amend ||
        !isDeepStrictEqual(journal.revision.owners, route.owners)
      ) {
        journal.revision = {
          head: pr.head.sha,
          at: await assignmentTime(route.owners),
          owners: route.owners,
          amend,
          evidence,
        };
        await save();
      }
      if ((Date.now() - journal.revision.at < recheckMs && journal.revision.evidence === evidence) || waiting)
        return recordTerminal('review', '等待已分派的个人助手或自动检查。');
      const comments = await host.comments(number);
      const result = await (options.agent?.recheckPull ?? recheckPull)(pr, review, comments);
      if (
        !isDeepStrictEqual(comments, await host.comments(number)) ||
        !isDeepStrictEqual(review, await host.pullReview(number))
      )
        return changed();
      if (result.next === 'team' || result.next === 'personal') return manual(result.reason, result.owners);
      if (result.next === 'resume' && needsChanges) throw Error('未解决修改请求，不能恢复合入。');
      if (result.next !== 'wait') {
        if (!(await transition(false, result.owners))) return changed();
        if (result.next === 'resume') {
          delete journal.revision;
          await save();
          return changed();
        }
        journal.revision.owners = result.owners.map((x) => x.toLowerCase()).sort();
      }
      journal.revision.at = Date.now();
      journal.revision.evidence = evidence;
      await save();
      return recordTerminal('review', result.reason);
    }
    if (decision || !memberPull(pr, repo)) return manual('请审阅并手动合并此知识变更，或关闭 PR。');
    const base = await checkout(dirs.checkout, meta, options.projectId);
    await fetchSubmission(dirs.checkout, meta, pr);
    const changes = await memberChanges(dirs.checkout, pr, base, options.projectId);
    if (!changes) return manual('请审阅跨目录或共享知识变更。');
    const path = changes.entry;
    const latest = await host.pull(number);
    if (
      latest.head.sha !== pr.head.sha ||
      latest.head.ref !== pr.head.ref ||
      latest.state !== 'open' ||
      latest.draft ||
      latest.base.ref !== meta.default_branch ||
      !memberPull(latest, repo) ||
      latest.user?.login !== pr.user?.login
    )
      return stamp(kind, number, 'changed', '投稿已更新，等待重新检查。', pr.html_url);
    if (workChanged(pr, latest)) return changed();
    if (review.reviewDecision === 'REVIEW_REQUIRED' || needsChanges)
      return manual('请完成 GitHub 要求的审阅。');
    if (waiting) return stamp(kind, number, 'changed', '等待 GitHub 自动检查完成。', pr.html_url);

    if (
      review.statusCheckRollup?.some((c) =>
        ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(
          c.conclusion ?? c.state ?? '',
        ),
      )
    )
      return manual('自动检查未通过，请核对失败项。');
    if (['dirty', 'blocked', 'unstable', 'behind'].includes(latest.mergeable_state ?? ''))
      return manual('GitHub 合并状态为 ' + latest.mergeable_state + '，请检查冲突、审批和分支保护。');

    // Checks and reviews can change without advancing the PR's updated_at.
    if (!isDeepStrictEqual(review, await host.pullReview(number)))
      return stamp(kind, number, 'changed', '审阅或自动检查已变化，等待重新检查。', pr.html_url);
    if (!(await submissionRefsMatch(dirs.checkout, meta, pr, base)))
      return stamp(kind, number, 'changed', '主干或投稿分支已变化，等待重新检查合并结果。', pr.html_url);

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
