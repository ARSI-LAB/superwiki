import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { runTeamAgent, withTeamCheckout, type TeamAgent } from './team-agent.js';
import {
  git,
  repositoryFileUrl,
  hasLabel,
  submissionBranch,
  repoSlug,
  parseCuratorReceipt,
  withCuratorReceipt,
  type CuratorReceipt,
} from '@superwiki/core';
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
import { checkout, checkSha, fetchSubmission, archivePath } from './repository.js';
import { ensureState, readJson, storeJson, digest, type Kind, type Options, type Result } from './state.js';

export interface ProcessOptions extends Options {
  host?: Host;
  agent?: { bounty: TeamAgent };
}
interface Journal {
  autoReview?: boolean;
  archive?: { head: string; path: string; source: string; withdrawnAt?: string };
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
// Poll, Webhook and public programmatic calls share one serialized repository checkout.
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
      if (journal.result?.status === 'closed') return journal.result;
      const result = stamp(kind, number, 'closed', '团队问题已关闭。', issue.html_url);
      result.at = closedIssue.updated_at ?? result.at;
      result.assignments = await host.assignmentEvents(number);
      delete journal.bounty;
      journal.result = result;
      await save();
      return result;
    }
    if (issue.state === 'closed') return closed(issue);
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
    const input = digest([version, knowledge]);
    const ownersOf = (i: Issue) => i.assignees.map((a) => a.login.toLowerCase()).sort();
    const prior = journal.bounty;
    if (
      prior?.completedInput === input &&
      journal.result &&
      journal.result.status !== 'closed' &&
      isDeepStrictEqual(prior.owners, ownersOf(issue))
    )
      return journal.result;
    const act = options.agent?.bounty ?? ((dir, task) => runTeamAgent('superwiki-issue', dir, task));
    const summary = await withTeamCheckout(dirs.checkout, base, options.projectId, (dir) =>
      act(dir, {
        repo,
        projectId: options.projectId,
        base,
        number,
        receipt: withCuratorReceipt('', { v: 1, kind: 'bounty', input, status: 'reviewed' }).trim(),
      }),
    );
    const [current, rows] = await Promise.all([host.issue(number), host.comments(number)]);
    if (current.state === 'closed') return closed(current);
    if (!isBounty(current, options.projectId) || discussionVersion(current, rows) !== version)
      return stamp(kind, number, 'changed', '讨论已有新进展，将从新版本继续检查。', issue.html_url);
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
    if (!isSubmission(pr, repo, options.projectId) || pr.base.ref !== meta.default_branch)
      return stamp(kind, number, 'skipped', '此 PR 不属于当前默认分支的同仓分享', pr.html_url);
    const archive = journal.archive;
    async function recordTerminal(status: 'merged' | 'closed', summary: string) {
      if (journal.result?.status === status) return journal.result;
      journal.result = stamp(kind, number, status, summary, pr.html_url);
      await save();
      return journal.result;
    }
    if (pr.merged) {
      if (archive && archive.head === pr.head.sha && pr.merge_commit_sha) {
        const sha = checkSha(pr.merge_commit_sha);
        const url = entryLink(repo, archive.withdrawnAt ?? sha, archive.path);
        return report(
          'merged',
          (archive.withdrawnAt ? '撤回已归档，原文见 ' : '材料已归档。') + url,
          pr.html_url,
          archive.source,
          archive.path,
          url,
        );
      }
      return recordTerminal('merged', '分享已合并');
    }
    if (pr.state !== 'open') return recordTerminal('closed', '分享已关闭');
    const source = digest([repo.toLowerCase(), number, pr.head.sha]);
    const manual = async (reason: string) => {
      if (!hasLabel(pr, 'superwiki-review')) {
        await host.label(number, 'superwiki-review');
        journal.autoReview = true;
        await save();
      }
      return report('review', '等待审阅。' + reason, pr.html_url, digest([source, reason]));
    };
    if (
      pr.user?.login?.toLowerCase() !== submissionBranch(pr.head.ref)?.login.toLowerCase() ||
      !['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association)
    ) {
      return manual('分享分支与作者身份或仓库成员资格无法对应，请核对分享来源。');
    }
    if (pr.draft) return stamp(kind, number, 'draft', '等待作者完成草稿 PR', pr.html_url);
    const base = await checkout(dirs.checkout, meta, options.projectId);
    await fetchSubmission(dirs.checkout, meta, pr);
    const path = await archivePath(dirs.checkout, pr, base);
    if (!path) return manual('请核对本人 inbox 的分享路径、文件类型和变更范围。');
    const latest = await host.pull(number);
    if (
      latest.head.sha !== pr.head.sha ||
      latest.state !== 'open' ||
      latest.draft ||
      latest.base.ref !== meta.default_branch ||
      !isSubmission(latest, repo, options.projectId)
    )
      return stamp(kind, number, 'changed', '投稿已更新，等待重新检查。', pr.html_url);
    if (['dirty', 'blocked', 'unstable', 'behind'].includes(latest.mergeable_state ?? ''))
      return manual('GitHub 合并状态为 ' + latest.mergeable_state + '，请检查冲突、审批和分支保护。');
    if (hasLabel(latest, 'superwiki-review') && !journal.autoReview)
      return manual('此投稿已被标记为人工审阅，请维护者确认。');
    if (path.startsWith(options.projectId + '/curator/conflicts/'))
      await storeJson(join(dirs.root, 'experience-conflicts.json'), { repo, open: true });
    const withdrawnAt = (await git(dirs.checkout, ['ls-tree', pr.head.sha, '--', path])) ? undefined : base;
    journal.archive = { head: pr.head.sha, path, source, withdrawnAt };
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
    const url = entryLink(repo, withdrawnAt ?? merged.sha, path);
    return report(
      'merged',
      (withdrawnAt ? '撤回已归档，原文见 ' : '材料已归档。') + url,
      pr.html_url,
      source,
      path,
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
