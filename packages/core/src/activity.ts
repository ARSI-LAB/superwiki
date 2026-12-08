import { conflictIssues } from './conflict-issues.js';
import { repositoryFileUrl } from './wiki-links.js';
import { hasLabel, isSubmissionPull, submissionBranch } from './github-items.js';
import { issueTimeline, assignmentReplies } from './issue-replies.js';
import { command, currentLogin, github, repoSlug } from './adapters.js';
import { binding, local, readJson, writeJson } from './local.js';
import { isMemberInbox, legacyMemberInbox, memberInbox } from './wiki-format.js';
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
  assignees?: string[];
  recentReply?: string;
  draftId?: string;
  author?: string;
  body?: string;
  curatorReply?: string;
  files?: string[];
  assignmentId?: number;
  authoredByMe?: boolean;
  assignedToMe?: boolean;
  myAction?: string;
}
export interface Activity {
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
  headRefName: string;
  isCrossRepository: boolean;
  mergeCommit: { oid: string } | null;
  files: { path: string }[];
  reviewDecision?: string;
}
interface Issue extends Fields {
  assignees: { login: string }[];
  body?: string;
}

const prFields =
  'number,url,title,state,updatedAt,labels,comments,author,headRefName,isCrossRepository,mergeCommit,files,reviewDecision';
const issueFields = 'number,url,title,state,updatedAt,labels,comments,author,assignees,body';
const listLimit = 100;
const byUpdated = (a: ActivityItem, b: ActivityItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '');
const isSubmission = (pr: PR) => isSubmissionPull(pr, pr.headRefName, !pr.isCrossRepository);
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

function submission(
  repo: string,
  projectId: string,
  pr: PR,
  localRecord?: Submission,
  personal = false,
): ActivityItem {
  const receipt = latestReceipt(pr.comments, 'submission');
  const files = pr.files
    .map((f) => f.path)
    .filter((p) => p.startsWith(projectId + '/') && !isMemberInbox(p) && p.endsWith('.md'));
  let state = 'submitted',
    next = '等待将原始材料归档到成员目录。';
  let entryUrl: string | undefined;
  if (pr.state === 'MERGED') {
    state = 'merged';
    next = '同步团队知识后可查阅已合并内容。';
    const entries = files.filter((p) => !p.endsWith('/index.md'));
    const entryPath = receipt?.value.entryPath;
    const branch = submissionBranch(pr.headRefName);
    const root =
      branch &&
      [memberInbox, legacyMemberInbox]
        .map((folder) => folder(projectId, branch.login!) + '/' + branch.id)
        .find((candidate) =>
          pr.files.every((f) => f.path === candidate + '.md' || f.path.startsWith(candidate + '/')),
        );
    const raw = root && pr.files.find((f) => f.path === root + '.md' || f.path === root + '/SKILL.md');
    if (raw) {
      state = 'archived';
      next = '原始材料已归档，Dreaming 会结合当前 Wiki 整理。';
    }
    const path = raw
      ? raw.path
      : entryPath && files.includes(entryPath)
        ? entryPath
        : entries.length === 1
          ? entries[0]
          : undefined;
    if (path && pr.mergeCommit && /^[a-f0-9]{40,64}$/.test(pr.mergeCommit.oid)) {
      entryUrl = repositoryFileUrl(repoSlug(repo), pr.mergeCommit.oid, path);
    }
  } else if (pr.state === 'CLOSED') {
    state = 'closed';
    next = '分享已关闭，可打开 PR 查看原因。';
  } else if (hasLabel(pr, 'superwiki-review') || receipt?.value.status === 'review') {
    state = 'review';
    next = '可在原 PR 中讨论和审阅。';
  } else if (files.length) {
    state = 'processing';
    next = '分享的内容已整理，请查看原 PR。';
  }
  const myAction =
    personal && pr.state === 'OPEN' && pr.reviewDecision === 'CHANGES_REQUESTED'
      ? '查看审阅意见并补充证据或修改稿件。'
      : undefined;
  if (myAction) state = 'changes-requested';
  return {
    kind: 'submission',
    number: pr.number,
    url: pr.url,
    title: pr.title,
    state,
    next: myAction ?? next,
    entryUrl,
    updatedAt: pr.updatedAt,
    recentReply: cleanReply(pr.comments.at(-1)),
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
  const assignees = issue.assignees.map((a) => a.login);
  const authoredByMe = isUser(author, login);
  const assignedToMe = assignees.some((a) => isUser(a, login));
  const state = issue.state === 'CLOSED' ? 'closed' : assignees.length ? 'assigned' : 'unassigned';
  const myAction =
    state === 'assigned' && assignedToMe && !replied ? '在原 Issue 回复这次分派的问题。' : undefined;
  const next =
    state === 'closed'
      ? '已关闭，可查看原讨论。'
      : state === 'unassigned'
        ? '可在 GitHub 为问题指定负责人。'
        : replied
          ? '你已回复本次分派。'
          : '请提问者或维护者核对回复，确认解决后关闭问题。';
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
    body: issue.body,
    assignees,
    ...(login ? { authoredByMe, assignedToMe, myAction } : {}),
    recentReply: cleanReply(latestComment),
    curatorReply: receipt?.body,
  };
}

async function personalBounty(repo: string, issue: Issue, login: string, signal?: AbortSignal) {
  const mine = issue.state === 'OPEN' && issue.assignees.some((a) => isUser(a.login, login));
  const assignment = mine
    ? assignmentReplies(await issueTimeline(repo, issue.number, signal)).get(login.toLowerCase())
    : undefined;
  return { ...bounty(issue, login, assignment?.replied), assignmentId: assignment?.id };
}

async function bountyIssues(repo: string, projectId: string, filters: string[] = []): Promise<Issue[]> {
  return JSON.parse(
    await github(repo, [
      'issue',
      'list',
      '--state',
      'all',
      '--label',
      'bounty',
      '--label',
      'project:' + projectId,
      ...filters,
      '--limit',
      String(listLimit),
      '--json',
      issueFields,
    ]),
  );
}

export interface TeamQuestion {
  title: string;
  body: string;
}

export async function createBounty(projectDir: string, draft: TeamQuestion) {
  const { repo, projectId } = await binding(projectDir);
  if (typeof draft?.title !== 'string' || !draft.title.trim()) throw Error('请填写问题标题。');
  if (typeof draft.body !== 'string' || !draft.body.trim()) throw Error('请填写问题正文。');
  const result = await command(
    'gh',
    [
      'issue',
      'create',
      '--repo',
      repo,
      '--label',
      'bounty',
      '--label',
      'project:' + projectId,
      '--title',
      '[团队提问] ' + draft.title.trim(),
      '--body-file',
      '-',
    ],
    { input: draft.body },
  );
  return result.toString().trim();
}

export async function getBounty(projectDir: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1)
    throw new SuperWikiError('INVALID_ARGUMENT', '团队问题编号无效。');
  const { repo, projectId } = await binding(projectDir);
  const raw = await github(repo, ['issue', 'view', String(number), '--json', issueFields]);
  const issue = JSON.parse(raw) as Issue;
  if (!hasLabel(issue, 'bounty') || !hasLabel(issue, 'project:' + projectId))
    throw Error('该 Issue 没有团队问题标签。');
  return bounty(issue);
}

/** Fetch the current discussion before preparing or publishing a member reply. */
export async function assistantBounty(
  repo: string,
  projectId: string,
  number: number,
  login: string,
  signal?: AbortSignal,
) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('团队问题编号无效。');
  const issue: Issue = JSON.parse(
    await github(repo, ['issue', 'view', String(number), '--json', issueFields], { signal }),
  );
  const thread = await personalBounty(repo, issue, login, signal);
  const eligible =
    thread.state === 'assigned' &&
    Boolean(thread.assignedToMe) &&
    hasLabel(issue, 'bounty') &&
    hasLabel(issue, 'project:' + projectId);
  return { thread, eligible, comments: issue.comments };
}

export async function assignedBountyNumbers(
  repo: string,
  projectId: string,
  login: string,
  signal?: AbortSignal,
) {
  const rows = await github(
    repo,
    [
      'api',
      '--paginate',
      'repos/' +
        repo +
        '/issues?state=open&labels=bounty,project:' +
        projectId +
        '&per_page=100&assignee=' +
        encodeURIComponent(login),
      '--jq',
      '.[] | select(.pull_request == null) | .number',
    ],
    { signal },
  );
  return rows.split(/\s+/).filter(Boolean).map(Number);
}

export async function listBounties(projectDir: string) {
  const p = await binding(projectDir);
  const issues = await bountyIssues(p.repo, p.projectId);
  return {
    items: issues.map((issue) => bounty(issue)).sort(byUpdated),
    limited: issues.length === listLimit,
  };
}

export async function listReviews(repo: string, projectId: string) {
  const prs: PR[] = JSON.parse(
    await github(repo, ['pr', 'list', '--state', 'open', '--limit', String(listLimit), '--json', prFields]),
  );
  const items = prs
    .filter(
      (pr) =>
        pr.headRefName.startsWith('wiki-edit/' + projectId + '/') ||
        (isSubmission(pr) &&
          submissionBranch(pr.headRefName)?.projectId === projectId &&
          hasLabel(pr, 'superwiki-review')),
    )
    .map((pr) => {
      const item = submission(repo, projectId, pr);
      if (pr.headRefName.startsWith('wiki-edit/')) {
        item.state = 'review';
        item.next = '请维护者在 GitHub 审阅 Wiki 修改并合并。';
      }
      return item;
    })
    .sort(byUpdated);
  return { items, limited: prs.length === listLimit };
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
  const saved = await readActivityFile(await local(p, 'state/activity-v2.json'));
  if (!saved || saved.repo !== p.repo || !isUser(saved.login, p.memberLogin)) return null;
  return { login: saved.login, items: saved.items, refreshedAt: saved.refreshedAt, stale: false };
}

export async function listActivity(projectDir: string): Promise<Activity> {
  const p = await binding(projectDir);
  const cache = await local(p, 'state/activity-v2.json');
  const records = await readSubmissions(p);
  const memberRecords = (login: string | undefined) =>
    records.filter((r) => isUser(r.memberLogin ?? r.branch?.split('/')[1], login ?? ''));
  let login: string | undefined;
  try {
    const account = (login = await currentLogin());
    const [prs, assigned, authored, disputes] = await Promise.all([
      github(p.repo, [
        'pr',
        'list',
        '--state',
        'all',
        '--label',
        'superwiki-submission',
        '--label',
        'project:' + p.projectId,
        '--author',
        login,
        '--limit',
        '100',
        '--json',
        prFields,
      ]),
      bountyIssues(p.repo, p.projectId, ['--assignee', login]),
      bountyIssues(p.repo, p.projectId, ['--author', login]),
      conflictIssues(p.repo, p.projectId, 'all', login),
    ]);
    const pulls: PR[] = JSON.parse(prs);
    const mine = memberRecords(account);
    for (const r of mine.filter((r) => r.kind !== 'issue' && !pulls.some((pr) => pr.number === r.number))) {
      pulls.push(JSON.parse(await github(p.repo, ['pr', 'view', String(r.number), '--json', prFields])));
    }
    const issues = new Map([...assigned, ...authored].map((issue) => [issue.number, issue]));
    const items = [
      ...disputes
        .filter(
          ({ issue, dispute }) =>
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
      ...pulls
        .filter((pr) => isSubmission(pr) && submissionBranch(pr.headRefName)?.projectId === p.projectId)
        .map((pr) =>
          submission(
            p.repo,
            p.projectId,
            pr,
            mine.find((r) => r.number === pr.number),
            isUser(pr.author?.login, account),
          ),
        ),
      ...(await Promise.all(Array.from(issues.values(), (issue) => personalBounty(p.repo, issue, account)))),
    ].sort(byUpdated);
    const result: Activity = { login: account, items, stale: false, refreshedAt: new Date().toISOString() };
    await writeJson(cache, { ...result, repo: p.repo, login });
    return result;
  } catch (e) {
    const prev = await readActivityFile(cache);
    const account = login ?? p.memberLogin;
    const valid = prev?.repo === p.repo && account && isUser(prev.login, account) ? prev : null;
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
      refreshedAt: valid?.refreshedAt ?? null,
      stale: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
