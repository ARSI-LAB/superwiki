import { currentLogin, github } from './adapters.js';
import { readConflictBody } from './conflict-issues.js';
import { ensureHumanLabel, hasLabel } from './github-items.js';
import { humanStep, issueTimeline } from './issue-replies.js';
import { binding } from './local.js';

export interface WorkItem {
  number: number;
  state: string;
  labels: { name: string }[];
  assignees?: { login: string }[];
  draft?: boolean;
  isDraft?: boolean;
  merged?: boolean;
}

export function workRoute(item: WorkItem, login?: string) {
  const owners = [...new Set((item.assignees ?? []).map((a) => a.login.toLowerCase()))].sort();
  const assigned = !!login && owners.includes(login.toLowerCase());
  const human = hasLabel(item, 'needs-human');
  const queue =
    item.state.toLowerCase() !== 'open' || item.merged || item.draft || item.isDraft
      ? 'inactive'
      : human
        ? owners.length
          ? 'personal'
          : 'team'
        : owners.length
          ? 'assistant'
          : 'curator';
  return {
    owners,
    assigned,
    human,
    queue,
    mine: queue === 'personal' && assigned,
    automatic: queue === 'assistant' && assigned,
  };
}

export function projectIssue(item: Pick<WorkItem, 'labels'>, project: string) {
  return (
    hasLabel(item, 'project:' + project) &&
    item.labels.filter((l) => l.name.toLowerCase().startsWith('project:')).length === 1
  );
}
export function projectPull(item: Pick<WorkItem, 'labels'>, project: string, paths: string[]) {
  const tags = item.labels.some((l) => l.name.toLowerCase().startsWith('project:'));
  return tags ? projectIssue(item, project) : paths.some((p) => p.startsWith(project + '/'));
}

export interface PullReviews {
  reviewDecision?: string;
  reviews?: {
    state: string;
    submittedAt: string;
    author?: { login: string } | null;
    body?: string;
    commit?: { oid: string };
  }[];
}
export function reviewStatus(review: PullReviews, head: string) {
  const latest = new Map<string, NonNullable<PullReviews['reviews']>[number]>();
  for (const row of review.reviews ?? []) {
    if (['CHANGES_REQUESTED', 'APPROVED', 'DISMISSED'].includes(row.state))
      latest.set(row.author?.login?.toLowerCase() ?? '', row);
  }
  const changes = [...latest.values()].filter((r) => r.state === 'CHANGES_REQUESTED');
  const request = changes.findLast((r) => r.commit?.oid === head) ?? changes.at(-1);
  const required = review.reviewDecision === 'CHANGES_REQUESTED' || (!review.reviewDecision && !!request);
  const revised = !!(required && request?.commit?.oid && request.commit.oid !== head);
  return { request, needsChanges: required && !revised, revised };
}

export type WorkTarget = { human: boolean; owners: string[] };
export type TaskAction = 'claim' | 'release' | 'finish' | 'transfer';
export interface WorkSnapshot extends WorkItem {
  body?: string | null;
  updated_at?: string;
  pull_request?: unknown;
  user?: { login: string } | null;
}

function sameOwners(a: string[], b: string[]) {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}
export function workChanged(before: WorkSnapshot, after: WorkSnapshot) {
  const a = workRoute(before),
    b = workRoute(after);
  return (
    before.number !== after.number ||
    a.queue !== b.queue ||
    !sameOwners(a.owners, b.owners) ||
    (before.updated_at !== undefined && before.updated_at !== after.updated_at) ||
    before.labels
      .map((l) => l.name)
      .sort()
      .join('\n') !==
      after.labels
        .map((l) => l.name)
        .sort()
        .join('\n')
  );
}
export async function readWork(repo: string, number: number, signal?: AbortSignal): Promise<WorkSnapshot> {
  if (!Number.isSafeInteger(number) || number <= 0) throw Error('事项编号无效。');
  return JSON.parse(await github(repo, ['api', 'repos/' + repo + '/issues/' + number], { signal }));
}

export class WorkChangedError extends Error {
  constructor(readonly current: WorkSnapshot) {
    super('事项或分派已变化，请刷新后重试。');
  }
}

// Pull requests and issues share the Issues API for assignment and labels.
export async function handoffWork(
  repo: string,
  expected: WorkSnapshot,
  target: WorkTarget,
  signal?: AbortSignal,
) {
  const owners = [...new Set(target.owners.map((name) => name.toLowerCase()))].sort();
  if (owners.length > 10 || owners.some((name) => !/^[a-z\d][a-z\d-]*$/i.test(name)))
    throw Error('负责人账号无效。');
  if (target.human && !hasLabel(expected, 'needs-human')) await ensureHumanLabel(repo);
  const before = await readWork(repo, expected.number, signal);
  if (workChanged(expected, before) || workRoute(before).queue === 'inactive')
    throw new WorkChangedError(before);
  const route = workRoute(before);
  const patch: { assignees?: string[]; labels?: string[] } = {};
  if (!sameOwners(route.owners, owners)) patch.assignees = owners;
  if (route.human !== target.human) {
    patch.labels = before.labels.map((l) => l.name).filter((l) => l.toLowerCase() !== 'needs-human');
    if (target.human) patch.labels.push('needs-human');
  }
  if (!Object.keys(patch).length) return before;
  await github(
    repo,
    ['api', '--method', 'PATCH', 'repos/' + repo + '/issues/' + before.number, '--input', '-'],
    { input: JSON.stringify(patch), signal },
  );
  const after = await readWork(repo, before.number, signal);
  const actual = workRoute(after);
  if (
    actual.queue === 'inactive' ||
    actual.human !== target.human ||
    !sameOwners(actual.owners, owners) ||
    before.labels.some((l) => l.name.toLowerCase() !== 'needs-human' && !hasLabel(after, l.name))
  )
    throw Error('GitHub 未确认交接，请核对权限和最新分派。');
  return after;
}

export async function maintainsWiki(repo: string, login: string) {
  const permission = JSON.parse(
    await github(repo, [
      'api',
      'repos/' + repo + '/collaborators/' + encodeURIComponent(login) + '/permission',
    ]),
  );
  return ['maintain', 'admin'].includes(permission.role_name) || permission.permission === 'admin';
}

export async function changeTask(
  dir: string,
  number: number,
  action: TaskAction,
  recipient?: string,
  expectedUpdate?: string,
) {
  const { repo, projectId, memberLogin } = await binding(dir);
  const login = (await currentLogin()).toLowerCase();
  if (login !== memberLogin?.toLowerCase()) throw Error('当前 gh 账号与项目成员不一致。');
  const item = await readWork(repo, number);
  if (expectedUpdate && item.updated_at !== expectedUpdate) throw Error('事项已更新，请刷新后重新核对。');
  const route = workRoute(item, login);
  if (!route.human || route.queue === 'inactive') throw Error('该事项已不需要人工处理。');
  const isPr = !!item.pull_request;
  let personalRevision = false;
  if (isPr) {
    const pr = JSON.parse(
      await github(repo, ['pr', 'view', String(number), '--json', 'isDraft,files,author,reviewDecision']),
    );
    if (
      pr.isDraft ||
      !projectPull(
        item,
        projectId,
        pr.files.map((f: { path: string }) => f.path),
      )
    )
      throw Error('该 PR 不属于当前项目的待办。');
    personalRevision =
      pr.reviewDecision === 'CHANGES_REQUESTED' && route.owners.includes(pr.author?.login?.toLowerCase());
    if (action === 'claim' && pr.author?.login.toLowerCase() === login)
      throw Error('作者不能认领自己 PR 的审阅。');
  } else if (!projectIssue(item, projectId)) throw Error('该 Issue 不属于当前项目。');
  const dispute = !isPr && item.body ? readConflictBody(projectId, item.body) : undefined;
  const permission = JSON.parse(
    await github(repo, ['repo', 'view', repo, '--json', 'viewerPermission']),
  ).viewerPermission;
  const maintainer = ['ADMIN', 'MAINTAIN'].includes(permission);
  if (!maintainer && permission !== 'WRITE') throw Error('处理待办需要 Wiki 仓库的 Write 权限。');
  if (dispute?.scope === 'team' && !maintainer) throw Error('团队裁决需要维护者或管理员认领。');
  if (dispute?.scope === 'personal' && dispute.login.toLowerCase() !== login)
    throw Error('个人裁决只能由本人处理。');
  const others = route.mine ? route.owners.filter((n) => n !== login) : [];
  let target: WorkTarget;
  if (action === 'claim') {
    if (route.queue !== 'team') throw Error('该事项已被认领，请刷新列表。');
    target = { human: true, owners: [login] };
  } else {
    if (!route.mine && !(maintainer && (action === 'transfer' || action === 'release')))
      throw Error('该事项未分派给你。');
    if (!route.mine && route.owners.length > 1) throw Error('请在 GitHub 指定要替换的负责人，保留其他成员。');
    if (action === 'finish') {
      if (dispute || isPr) throw Error('请先在 GitHub 完成裁决或审阅，由 Curator 核对结果。');
      if (!humanStep(await issueTimeline(repo, number), login).replied)
        throw Error('请先在本次人工分派后用本人账号在原帖回复结果，再交回自动处理。');
      target = { human: others.length > 0, owners: others };
    } else if (action === 'release' || action === 'transfer') {
      if (dispute?.scope === 'personal' || personalRevision) throw Error('本人裁决或改稿不能转交。');
      const owner = route.mine ? login : route.owners[0];
      if (!owner || !humanStep(await issueTimeline(repo, number), owner).transferable)
        throw Error('仅可退出或转交从团队待办认领的事项。本人专属操作请由本人完成。');
      if (action === 'transfer') {
        if (!recipient || !/^[a-z\d][a-z\d-]*$/i.test(recipient)) throw Error('请填写有效的接收人账号。');
        if (recipient.toLowerCase() === login) throw Error('请选择其他成员。');
        const access = JSON.parse(
          await github(repo, ['api', 'repos/' + repo + '/collaborators/' + recipient + '/permission']),
        );
        const qualified = ['maintain', 'admin'].includes(access.role_name) || access.permission === 'admin';
        if (!qualified && (dispute || access.permission !== 'write')) throw Error('接收人没有处理权限。');
        if (isPr && recipient.toLowerCase() === item.user?.login.toLowerCase())
          throw Error('不能将审阅转交 PR 作者。');
        others.push(recipient);
      }
      target = { human: true, owners: others };
    } else throw Error('未知的待办操作。');
  }
  const saved = await handoffWork(repo, item, target);
  return { number, ...workRoute(saved, login) };
}
