import { projectIssue, workRoute, projectPull, reviewStatus, type PullReviews } from './work-items.js';
import { conflictIssues, readConflictBody } from './conflict-issues.js';
import { createHash, randomUUID } from 'node:crypto';
import { repositoryFileUrl } from './wiki-links.js';
import { hasLabel, openRepositoryIssues } from './github-items.js';
import { issueTimeline, assignmentReplies, humanStep } from './issue-replies.js';
import { checkMemberLogin, currentLogin, git, repoURL, github, repoSlug } from './adapters.js';
import { binding, local, locked, readJson, sameRepository, sameWikiProject, writeJson } from './local.js';
import { memberDirectory, validWikiSegment } from './wiki-format.js';
import { parseCuratorReceipt, type CuratorReceipt } from './curator-receipt.js';
import { readSubmissions, type Submission } from './submission-state.js';
import { SuperWikiError } from './errors.js';

export interface ActivityItem {
  kind: 'bounty' | 'submission' | 'conflict';
  number: number;
  url: string;
  title: string;
  state: string;
  next: string;
  updatedAt?: string;
  entryUrl?: string;
  head?: string;
  approved?: boolean;
  reviews?: { login: string; state: string; body: string; outdated: boolean }[];
  assignees?: string[];
  recentReply?: string;
  draftId?: string;
  author?: string;
  body?: string;
  curatorReply?: string;
  files?: string[];
  assignmentId?: number;
  transferable?: boolean;
  decisionScope?: 'personal' | 'team';
  authoredByMe?: boolean;
  assignedToMe?: boolean;
  myAction?: string;
}
export interface Activity {
  teamTasks?: ActivityItem[];
  limited?: boolean;
  login?: string;
  items: ActivityItem[];
  refreshedAt: string | null;
  stale: boolean;
  error?: string;
}
interface Comment {
  url?: string;
  body: string;
  authorAssociation?: string;
  author?: { login: string } | null;
}
interface Fields {
  number: number;
  url: string;
  title: string;
  state: string;
  updatedAt: string;
  labels: { name: string }[];
  comments: Comment[];
  author?: { login: string } | null;
}
interface PR extends Fields {
  isCrossRepository: boolean;
  mergeCommit: { oid: string } | null;
  files: { path: string; changeType?: string }[];
  assignees?: { login: string }[];
  isDraft?: boolean;
  headRefOid?: string;
  body?: string;
  reviews?: PullReviews['reviews'];
  reviewDecision?: string;
}
interface Issue extends Fields {
  assignees: { login: string }[];
  body?: string;
}

const prFields =
  'number,url,title,state,updatedAt,labels,comments,author,isCrossRepository,mergeCommit,files,reviewDecision,isDraft,assignees,headRefOid,reviews';
const issueFields = 'number,url,title,state,updatedAt,labels,comments,author,assignees,body';
const listLimit = 100;
// gh paginates filtered open queues to exhaustion. History views have a separate display limit.
const openQueueLimit = 2147483647;
const byUpdated = (a: ActivityItem, b: ActivityItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '');
function belongsToProject(pr: PR, project: string) {
  return projectPull(
    pr,
    project,
    pr.files.map((f) => f.path),
  );
}
function ownFiles(pr: PR, project: string) {
  const login = pr.author?.login;
  return (
    !!login &&
    /^[a-z\d][a-z\d-]*$/i.test(login) &&
    validWikiSegment(login) &&
    !pr.isCrossRepository &&
    pr.files.length > 0 &&
    pr.files.every((f) => f.path.startsWith(memberDirectory(project, login) + '/'))
  );
}
const isUser = (author: string | undefined, login?: string) =>
  !!login && author?.toLowerCase() === login.toLowerCase();

function commentReceipt(comment: Comment, kind?: CuratorReceipt['kind']) {
  if (!['OWNER', 'MEMBER', 'COLLABORATOR'].includes(comment.authorAssociation || '')) return;
  const parsed = parseCuratorReceipt(comment.body);
  if (!kind || parsed?.receipt.kind === kind) return parsed;
}

function latestReceipt(comments: Comment[], kind: CuratorReceipt['kind']) {
  for (let index = comments.length - 1; index >= 0; index--) {
    const parsed = commentReceipt(comments[index]!, kind);
    if (parsed) return { value: parsed.receipt, index, body: parsed.summary.slice(0, 2000) };
  }
}

function cleanReply(comment?: Comment) {
  if (comment) return (commentReceipt(comment)?.summary ?? comment.body.trim()).slice(0, 2000);
}

export async function wikiRemoteCommit(projectDir: string) {
  const p = await binding(projectDir);
  const ref = await git(projectDir, ['ls-remote', repoURL(p.repo) + '.git', 'HEAD']);
  const commit = /^([a-f0-9]{40,64})\s+HEAD$/m.exec(ref)?.[1];
  if (!commit) throw Error('无法核对远端版本');
  return commit;
}

export async function submissionDiff(projectDir: string, number: number, head: string) {
  if (
    !Number.isSafeInteger(number) ||
    number < 1 ||
    typeof head !== 'string' ||
    !/^[a-f0-9]{40,64}$/.test(head)
  )
    throw Error('请刷新分享列表后重试。');
  const p = await binding(projectDir);
  checkMemberLogin(p.memberLogin, await currentLogin());
  const verify = async () => {
    const pr: PR = JSON.parse(
      await github(p.repo, ['pr', 'view', String(number), '--json', 'number,headRefOid,files,labels']),
    );
    if (
      pr.number !== number ||
      pr.headRefOid !== head ||
      !belongsToProject(pr, p.projectId) ||
      pr.files.some((f) => !f.path.startsWith(p.projectId + '/'))
    )
      throw Error('投稿版本或项目范围已变化，请刷新列表或在 GitHub 核对。');
  };
  await verify();
  const patch = await github(p.repo, ['pr', 'diff', String(number), '--color', 'never']);
  await verify();
  return { text: patch.slice(0, 80000), truncated: patch.length > 80000 };
}

function submission(
  repo: string,
  projectId: string,
  pr: PR,
  localRecord?: Submission,
  login?: string,
): ActivityItem {
  const receipt = latestReceipt(pr.comments, 'submission');
  const files = pr.files
    .filter((f) => f.changeType !== 'DELETED')
    .map((f) => f.path)
    .filter((p) => p.startsWith(projectId + '/') && p.endsWith('.md'));
  let state = 'submitted',
    next = '等待合入成员目录。';
  let entryUrl: string | undefined;
  if (pr.state === 'MERGED') {
    state = 'merged';
    next = '同步团队知识后可查阅已合并内容。';
    if (pr.mergeCommit && /^[a-f0-9]{40,64}$/.test(pr.mergeCommit.oid)) {
      const path = receipt?.value.entryPath ?? (files.length === 1 ? files[0] : undefined);
      entryUrl = path
        ? repositoryFileUrl(repoSlug(repo), pr.mergeCommit.oid, path)
        : 'https://github.com/' + repoSlug(repo) + '/commit/' + pr.mergeCommit.oid;
    }
  } else if (pr.state === 'CLOSED') {
    state = 'closed';
    next = '分享已关闭，可打开 PR 查看原因。';
  } else if (hasLabel(pr, 'needs-human')) {
    state = 'review';
    next = '请在 GitHub 完成人工处理并移除 needs-human。';
  } else {
    next = pr.assignees?.length
      ? '等待已分派的个人助手处理。'
      : ownFiles(pr, projectId)
        ? '等待合入成员目录。'
        : '等待仓库成员合入。';
  }
  const decisions = new Map<string, string>();
  const reviews = (pr.reviews ?? []).map((row) => {
    const login = row.author?.login ?? '已注销成员';
    const outdated = !!row.commit?.oid && row.commit.oid !== pr.headRefOid;
    if (['APPROVED', 'DISMISSED', 'CHANGES_REQUESTED'].includes(row.state))
      decisions.set(login.toLowerCase(), outdated ? 'OUTDATED' : row.state);
    return { login, state: row.state, body: row.body?.slice(0, 1500) ?? '', outdated };
  });
  const approved =
    pr.reviewDecision === 'APPROVED' ||
    (!pr.reviewDecision &&
      !!pr.headRefOid &&
      [...decisions.values()].includes('APPROVED') &&
      !reviewStatus(pr, pr.headRefOid).needsChanges);
  if (pr.state === 'OPEN' && approved && !pr.isDraft && state === 'submitted') {
    state = 'approved';
    next = '已通过审阅，等待合并。';
  }
  const route = workRoute(pr, login);
  let myAction: string | undefined;
  if (route.queue === 'team') {
    state = 'unclaimed';
    next = isUser(pr.author?.login, login) ? '等待其他成员认领审阅。' : '等待团队认领审阅。';
  } else if (route.queue === 'personal') {
    const changesRequested = pr.reviewDecision === 'CHANGES_REQUESTED' && isUser(pr.author?.login, login);
    if (route.mine) {
      if (changesRequested) state = 'changes-requested';
      myAction = changesRequested ? '查看审阅意见并修改稿件。' : '请在 GitHub 审阅或处理此 PR。';
    } else next = '等待指定成员处理。';
  } else if (pr.isDraft && pr.state === 'OPEN') {
    state = 'submitted';
    next = '等待草稿提交审阅。';
  }
  return {
    kind: 'submission',
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state,
    next: myAction ?? next,
    entryUrl,
    head: pr.headRefOid,
    approved,
    reviews: reviews.slice(-10),
    updatedAt: pr.updatedAt,
    recentReply: cleanReply(pr.comments.at(-1)),
    authoredByMe: isUser(pr.author?.login, login),
    assignees: route.owners,
    assignedToMe: route.assigned,
    draftId: localRecord?.id,
    author: pr.author?.login,
    curatorReply: receipt?.body,
    files,
    myAction,
  };
}

function bounty(issue: Issue, login?: string, replied = false): ActivityItem {
  const receipt = latestReceipt(issue.comments, 'bounty');
  const author = issue.author?.login;
  const route = workRoute(issue, login);
  const { owners: assignees, assigned: assignedToMe, human } = route;
  const authoredByMe = isUser(author, login);

  const state =
    issue.state.toLowerCase() === 'closed'
      ? 'closed'
      : assignees.length
        ? 'assigned'
        : human
          ? 'unclaimed'
          : 'unassigned';
  const myAction = route.mine ? '请在原帖补充结果，再交回自动处理。' : undefined;
  const next =
    state === 'closed'
      ? '已关闭，可查看原讨论。'
      : human
        ? assignees.length
          ? '等待负责人完成人工处理。'
          : '待认领，请在 GitHub 指定负责人。'
        : state === 'unassigned'
          ? '可在 GitHub 为问题指定负责人。'
          : replied
            ? '你已回复本次分派。'
            : '可在原帖补充验证结果；启用团队跟进时，Curator 会复核并关闭已解决的问题。';
  const latestComment = issue.comments.findLast((comment) => !commentReceipt(comment, 'bounty'));
  return {
    kind: 'bounty',
    number: issue.number,
    url: issue.url,
    title: issue.title,
    updatedAt: issue.updatedAt,
    state,
    next: myAction ?? next,
    author,
    body: issue.body?.replace(/^<!-- superwiki:question [\da-f-]+ -->\n\n/, ''),
    assignees,
    ...(login ? { authoredByMe, assignedToMe, myAction } : {}),
    recentReply: cleanReply(latestComment),
    curatorReply: receipt?.body,
  };
}

async function personalBounty(repo: string, issue: Issue, login: string, signal?: AbortSignal) {
  const mine = issue.state === 'OPEN' && issue.assignees.some((a) => isUser(a.login, login));
  const events = mine ? await issueTimeline(repo, issue.number, signal) : [];
  const assignment = assignmentReplies(events).get(login.toLowerCase());
  const item = bounty(issue, login, assignment?.replied);
  return {
    ...item,
    assignmentId: assignment?.id,
    transferable: item.myAction ? humanStep(events, login).transferable : undefined,
  };
}

async function bountyIssues(repo: string, projectId: string, filters: string[] = [], openHuman = false) {
  const limit = openHuman ? openQueueLimit : listLimit;
  const issues: Issue[] = JSON.parse(
    await github(repo, [
      'issue',
      'list',
      '--state',
      openHuman ? 'open' : 'all',
      '--label',
      'project:' + projectId,
      '--label',
      'bounty',
      ...filters,
      ...(openHuman ? ['--label', 'needs-human'] : []),
      '--limit',
      String(limit),
      '--json',
      issueFields,
    ]),
  );
  return {
    items: issues.filter((issue) => projectIssue(issue, projectId) && hasLabel(issue, 'bounty')),
    limited: issues.length >= limit,
  };
}

export interface TeamQuestion {
  title: string;
  body: string;
}

export async function createBounty(
  projectDir: string,
  draft: TeamQuestion,
  turn?: { repo: string; projectId: string; turnId: string },
) {
  const started = Date.now();
  const project = await binding(projectDir);
  if (turn && !sameWikiProject(project, turn)) throw Error('项目绑定已变更，请重新打开。');
  const { repo, projectId } = project;
  if (typeof draft?.title !== 'string' || !draft.title.trim()) throw Error('请填写问题标题。');
  if (typeof draft.body !== 'string' || !draft.body.trim()) throw Error('请填写问题正文。');
  const turnId = turn?.turnId;
  const title = draft.title.trim();
  const body = turnId ? draft.body.trimEnd() : draft.body;
  const actor = await currentLogin().catch((error) => {
    throw new Error('GitHub 暂时无法连接或登录已失效，请核对 gh auth status 后重试。', { cause: error });
  });
  checkMemberLogin(project.memberLogin, actor);
  const key = createHash('sha256')
    .update(JSON.stringify([actor.toLowerCase(), turnId, title, body]))
    .digest('hex');
  const file = await local(project, 'state', 'question-' + key + '.json');
  const lock = await local(project, 'state', 'question-' + key + '.lock');
  return locked(lock, async () => {
    const last = await readJson<{ id: string; url?: string; completedAt?: number }>(file);
    if (last?.url && (turnId || (last.completedAt ?? 0) >= started)) return last.url;
    const pending = last?.url ? null : last;
    const id = pending?.id ?? randomUUID();
    const marker = turnId
      ? '<!-- superwiki:chat ' +
        createHash('sha256')
          .update(JSON.stringify([projectId, turnId, 'issue', title, body]))
          .digest('hex') +
        ' -->'
      : '<!-- superwiki:question ' + id + ' -->';
    async function findPostedQuestion() {
      const pages: { body?: string; html_url: string; user?: { login: string }; pull_request?: unknown }[][] =
        JSON.parse(
          await github(repo, [
            'api',
            '--paginate',
            '--slurp',
            'repos/' + repo + '/issues?state=all&labels=bounty,project:' + projectId + '&per_page=100',
          ]),
        );
      const found = pages
        .flat()
        .find(
          (row) =>
            !row.pull_request &&
            row.user?.login.toLowerCase() === actor.toLowerCase() &&
            (turnId ? row.body?.trimEnd().endsWith(marker) : row.body?.startsWith(marker)),
        );
      return found?.html_url;
    }
    if (pending) {
      const url = await findPostedQuestion();
      if (url) {
        await writeJson(file, { id, url, completedAt: Date.now() });
        return url;
      }
    } else await writeJson(file, { id });
    const url = await github(
      repo,
      [
        'issue',
        'create',
        '--label',
        'bounty',
        '--label',
        'project:' + projectId,
        '--title',
        '[团队提问] ' + title,
        '--body-file',
        '-',
      ],
      { input: turnId ? body + '\n\n' + marker : marker + '\n\n' + body },
    ).catch(async (error) => {
      if (turnId) {
        const existing = await findPostedQuestion().catch(() => undefined);
        if (existing) return existing;
      }
      throw error;
    });
    await writeJson(file, { id, url, completedAt: Date.now() });
    return url;
  });
}

export async function getBounty(projectDir: string, number: number) {
  return (await readBounty(projectDir, number)).item;
}

export async function readBounty(projectDir: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1)
    throw new SuperWikiError('INVALID_ARGUMENT', '团队问题编号无效。');
  const project = await binding(projectDir);
  const { repo, projectId } = project;
  const raw = await github(repo, ['issue', 'view', String(number), '--json', issueFields]);
  const issue = JSON.parse(raw) as Issue;
  if (!hasLabel(issue, 'bounty')) throw Error('该 Issue 没有团队问题标签。');
  if (!projectIssue(issue, projectId)) throw Error('该 Issue 的项目标签不唯一或不属于当前项目。');
  return { item: bounty(issue), project };
}

export type WorkKind = 'Issue' | 'PR';
export async function assistantWork(
  repo: string,
  projectId: string,
  number: number,
  login: string,
  kind: WorkKind,
  signal?: AbortSignal,
) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('无效的分派编号。');
  if (kind === 'PR') {
    const pr: PR & {
      headRefName: string;
      headRefOid: string;
      baseRefName: string;
    } = JSON.parse(
      await github(
        repo,
        ['pr', 'view', String(number), '--json', prFields + ',headRefName,baseRefName,body'],
        { signal },
      ),
    );
    const eligible =
      pr.number === number && belongsToProject(pr, projectId) && workRoute(pr, login).automatic;
    const thread = { ...submission(repo, projectId, pr, undefined, login), body: pr.body };
    const revision = {
      head: pr.headRefOid,
      branch: pr.headRefName,
      base: pr.baseRefName,
      author: pr.author?.login,
      own: ownFiles(pr, projectId) && thread.authoredByMe === true,
      needsChanges: reviewStatus(pr, pr.headRefOid).needsChanges,
      reviews: pr.reviews,
    };
    const diff = eligible
      ? (await github(repo, ['pr', 'diff', String(number), '--patch'], { signal })).slice(0, 100000)
      : '';
    const inline = eligible
      ? JSON.parse(
          await github(
            repo,
            ['api', '--paginate', '--slurp', 'repos/' + repo + '/pulls/' + number + '/comments?per_page=100'],
            { signal },
          ),
        )
          .flat()
          .map((c: { path: string; body: string; commit_id: string; user: { login: string } }) => ({
            path: c.path,
            body: c.body,
            commit: c.commit_id,
            author: c.user.login,
          }))
      : [];
    return { thread, eligible, comments: pr.comments, revision, diff, inline };
  }
  const issue: Issue = JSON.parse(
    await github(repo, ['issue', 'view', String(number), '--json', issueFields], { signal }),
  );
  const thread = await personalBounty(repo, issue, login, signal);
  const eligible =
    issue.number === number &&
    workRoute(issue, login).automatic &&
    projectIssue(issue, projectId) &&
    !readConflictBody(projectId, issue.body ?? '');
  return {
    thread,
    eligible,
    comments: issue.comments,
    revision: undefined,
    diff: undefined,
    inline: undefined,
  };
}

export async function assignedWork(repo: string, projectId: string, login: string, signal?: AbortSignal) {
  const args = ['list', '--state', 'open', '--assignee', login, '--limit', String(openQueueLimit), '--json'];
  const [issues, prs] = await Promise.all([
    openRepositoryIssues<Issue>(repo, signal),
    github(repo, ['pr', ...args, 'number,labels,state,assignees,files,isDraft'], { signal }),
  ]);
  return [
    ...issues
      .filter((i) => projectIssue(i, projectId) && workRoute(i, login).automatic)
      .map((i) => ({ number: i.number, kind: 'Issue' as const })),
    ...(JSON.parse(prs) as PR[])
      .filter((pr) => belongsToProject(pr, projectId) && workRoute(pr, login).automatic)
      .map((pr) => ({ number: pr.number, kind: 'PR' as const })),
  ];
}

export async function listBounties(projectDir: string) {
  const p = await binding(projectDir);
  const [history, human] = await Promise.all([
    bountyIssues(p.repo, p.projectId),
    bountyIssues(p.repo, p.projectId, [], true),
  ]);
  const issues = [...new Map([...history.items, ...human.items].map((i) => [i.number, i])).values()];
  return {
    items: issues.map((issue) => bounty(issue)).sort(byUpdated),
    limited: history.limited || human.limited,
  };
}

function issueTask(issue: Issue, projectId: string, login: string): ActivityItem {
  const item = bounty(issue, login);
  const dispute = readConflictBody(projectId, issue.body ?? '');
  if (!dispute) return item;
  const myAction = item.myAction ? '请在原 Issue 明确回复裁决意见。' : undefined;
  return {
    ...item,
    kind: 'conflict',
    decisionScope: dispute.scope,
    files: dispute.targets,
    draftId: dispute.id,
    body: issue.body?.split('\n\n<!-- superwiki:decision ')[0],
    myAction,
    next: myAction ?? (dispute.scope === 'team' ? '等待维护者认领裁决。' : '等待成员本人裁决。'),
  };
}

type StoredActivity = Activity & { repo: string; login: string };

async function readActivityFile(file: string) {
  const data = await readJson<StoredActivity>(file).catch((error) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  return data && typeof data.login === 'string' && Array.isArray(data.items) ? data : null;
}

export async function readCachedActivity(projectDir: string): Promise<Activity | null> {
  const p = await binding(projectDir);
  const saved = await readActivityFile(await local(p, 'state/activity-v4.json'));
  if (!saved || !sameRepository(saved.repo, p.repo) || !isUser(saved.login, p.memberLogin)) return null;
  return {
    login: saved.login,
    limited: saved.limited,
    items: saved.items,
    teamTasks: saved.teamTasks,
    refreshedAt: saved.refreshedAt,
    stale: false,
  };
}

export async function listActivity(projectDir: string): Promise<Activity> {
  const p = await binding(projectDir);
  const cache = await local(p, 'state/activity-v4.json');
  const records = await readSubmissions(p);
  const memberRecords = (login: string | undefined) => records.filter((r) => isUser(r.login, login ?? ''));
  let login: string | undefined;
  try {
    const account = await currentLogin();
    // On mismatch the offline fallback must still use the bound member's cache.
    checkMemberLogin(p.memberLogin, account);
    login = account;
    const [prs, humanPrs, assigned, authored, humanIssues, disputes] = await Promise.all([
      github(p.repo, [
        'pr',
        'list',
        '--state',
        'all',
        '--author',
        login,
        '--limit',
        '100',
        '--json',
        prFields,
      ]),
      github(p.repo, [
        'pr',
        'list',
        '--state',
        'open',
        '--label',
        'needs-human',
        '--limit',
        String(openQueueLimit),
        '--json',
        prFields,
      ]),
      bountyIssues(p.repo, p.projectId, ['--assignee', login]),
      bountyIssues(p.repo, p.projectId, ['--author', login]),
      github(p.repo, [
        'issue',
        'list',
        '--state',
        'open',
        '--label',
        'project:' + p.projectId,
        '--label',
        'needs-human',
        '--limit',
        String(openQueueLimit),
        '--json',
        issueFields,
      ]),
      conflictIssues(p.repo, p.projectId, 'all', login),
    ]);
    const pulls = [
      ...new Map<number, PR>(
        ([...JSON.parse(prs), ...JSON.parse(humanPrs)] as PR[]).map((pr) => [pr.number, pr]),
      ).values(),
    ];
    const mine = memberRecords(account);
    for (const r of mine.filter((r) => r.kind !== 'issue' && !pulls.some((pr) => pr.number === r.number))) {
      pulls.push(JSON.parse(await github(p.repo, ['pr', 'view', String(r.number), '--json', prFields])));
    }
    const humanRows = (JSON.parse(humanIssues) as Issue[]).filter(
      (i) => projectIssue(i, p.projectId) && hasLabel(i, 'needs-human') && i.state.toLowerCase() === 'open',
    );
    const issues = new Map(
      [
        ...assigned.items,
        ...authored.items,
        ...humanRows.filter((i) => hasLabel(i, 'bounty') && workRoute(i, account).mine),
      ].map((issue) => [issue.number, issue]),
    );
    const taskIssues = humanRows.map((i) => issueTask(i, p.projectId, account));
    const taskPulls = pulls
      .filter((pr) => belongsToProject(pr, p.projectId) && workRoute(pr).queue === 'team')
      .map((pr) => submission(p.repo, p.projectId, pr, undefined, account));
    const teamTasks = [...taskIssues.filter((i) => i.state === 'unclaimed'), ...taskPulls].sort(byUpdated);
    const items: ActivityItem[] = [
      ...disputes
        .filter(
          ({ issue, dispute }) =>
            !taskIssues.some((i) => i.number === issue.number && i.myAction) &&
            isUser(issue.user.login, account) &&
            isUser(dispute.login, account) &&
            dispute.id.startsWith('pc-'),
        )
        .map(({ issue, dispute }): ActivityItem => ({
          kind: 'conflict',
          number: issue.number,
          url: issue.html_url,
          title: issue.title,
          author: issue.user.login,
          authoredByMe: true,
          state: issue.state.toLowerCase(),
          next:
            issue.state.toLowerCase() === 'closed'
              ? '查看已关闭的裁决讨论。'
              : '在 Issue 中查看双方依据及授权回复。',
          updatedAt: issue.updated_at,
          body: issue.body.split('\n\n<!-- superwiki:decision ')[0],
          files: dispute.targets,
          draftId: dispute.id,
        })),
      ...taskIssues.filter((i) => i.myAction && !issues.has(i.number)),
      ...pulls
        .filter((pr) => belongsToProject(pr, p.projectId) || mine.some((r) => r.number === pr.number))
        .map((pr) =>
          submission(
            p.repo,
            p.projectId,
            pr,
            mine.find((r) => r.number === pr.number),
            account,
          ),
        )
        .filter((item) => item.authoredByMe || item.myAction || item.draftId),
      ...(await Promise.all(Array.from(issues.values(), (issue) => personalBounty(p.repo, issue, account)))),
    ].sort(byUpdated);
    await Promise.all(
      items.map(async (item) => {
        if (
          !item.myAction ||
          item.transferable !== undefined ||
          item.decisionScope === 'personal' ||
          item.state === 'changes-requested'
        )
          return;
        item.transferable = humanStep(await issueTimeline(p.repo, item.number), account).transferable;
      }),
    );
    const result: Activity = {
      login: account,
      teamTasks,
      items,
      limited: assigned.limited || authored.limited || JSON.parse(prs).length >= listLimit,
      stale: false,
      refreshedAt: new Date().toISOString(),
    };
    await writeJson(cache, { ...result, repo: p.repo, login }).catch(() => {
      // A failed cache write must not replace fresh GitHub results with older tasks.
    });
    return result;
  } catch (e) {
    const prev = await readActivityFile(cache);
    const account = login ?? p.memberLogin;
    const valid =
      prev && sameRepository(prev.repo, p.repo) && account && isUser(prev.login, account) ? prev : null;
    const items: ActivityItem[] = [...(valid?.items || [])];
    for (const r of memberRecords(account)) {
      const kind = r.kind === 'issue' ? 'conflict' : 'submission';
      if (!items.some((i) => i.kind === kind && i.number === r.number))
        items.push({
          kind,
          number: r.number,
          title: r.title,
          url: r.url,
          state: 'unknown',
          next: kind === 'conflict' ? '打开争议 Issue 核实当前状态。' : '打开分享 PR 核实当前状态。',
          draftId: r.id,
        });
    }
    return {
      login: account,
      items,
      limited: valid?.limited,
      teamTasks: valid?.teamTasks,
      refreshedAt: valid?.refreshedAt ?? null,
      stale: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
