import { conflictIssues } from './conflict-issues.js';
import { createHash, randomUUID } from 'node:crypto';
import { repositoryFileUrl } from './wiki-links.js';
import { hasLabel } from './github-items.js';
import { issueTimeline, assignmentReplies } from './issue-replies.js';
import { currentLogin, github, repoSlug } from './adapters.js';
import { binding, local, locked, readJson, writeJson } from './local.js';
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
  reviewRequests?: { login?: string; slug?: string }[];
  reviewDecision?: string;
}
interface Issue extends Fields {
  assignees: { login: string }[];
  body?: string;
}

const prFields =
  'number,url,title,state,updatedAt,labels,comments,author,isCrossRepository,mergeCommit,files,reviewDecision,reviewRequests,assignees';
const issueFields = 'number,url,title,state,updatedAt,labels,comments,author,assignees,body';
const listLimit = 100;
// gh paginates filtered open queues to exhaustion. History views have a separate display limit.
const openQueueLimit = 2147483647;
const byUpdated = (a: ActivityItem, b: ActivityItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '');
function belongsToProject(pr: PR, project: string) {
  return hasLabel(pr, 'project:' + project) || pr.files.some((f) => f.path.startsWith(project + '/'));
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
    next = ownFiles(pr, projectId) ? '等待合入成员目录。' : '等待仓库成员合入。';
  }
  const changesRequested = pr.reviewDecision === 'CHANGES_REQUESTED';
  const reviewers = pr.reviewRequests ?? [];
  const owners = changesRequested
    ? [pr.author?.login]
    : reviewers.length
      ? reviewers.map((r) => r.login ?? (r.slug ? '@' + r.slug : undefined))
      : (pr.assignees ?? []).map((a) => a.login);
  let myAction: string | undefined;
  if (state === 'review') {
    if (!owners.length) {
      state = 'unclaimed';
      next = '待认领，请在 GitHub 指定负责人。';
    } else if (changesRequested) state = 'changes-requested';
    if (owners.some((owner) => isUser(owner, login)))
      myAction = changesRequested
        ? '查看审阅意见并修改稿件。'
        : '请审阅或处理此 PR，完成后移除 needs-human。';
  }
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
    authoredByMe: isUser(pr.author?.login, login),
    assignees: owners.filter((owner): owner is string => !!owner),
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
  const human = hasLabel(issue, 'needs-human');
  const state =
    issue.state === 'CLOSED' ? 'closed' : assignees.length ? 'assigned' : human ? 'unclaimed' : 'unassigned';
  const myAction =
    state === 'assigned' && assignedToMe && human
      ? '请完成人工处理，在原帖说明结果并移除 needs-human。'
      : undefined;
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
  const assignment = mine
    ? assignmentReplies(await issueTimeline(repo, issue.number, signal)).get(login.toLowerCase())
    : undefined;
  return { ...bounty(issue, login, assignment?.replied), assignmentId: assignment?.id };
}

async function bountyIssues(
  repo: string,
  projectId: string,
  filters: string[] = [],
  openHuman = false,
): Promise<Issue[]> {
  return JSON.parse(
    await github(repo, [
      'issue',
      'list',
      '--state',
      openHuman ? 'open' : 'all',
      '--label',
      'bounty',
      '--label',
      'project:' + projectId,
      ...filters,
      ...(openHuman ? ['--label', 'needs-human'] : []),
      '--limit',
      String(openHuman ? openQueueLimit : listLimit),
      '--json',
      issueFields,
    ]),
  );
}

export interface TeamQuestion {
  title: string;
  body: string;
}

export async function createBounty(projectDir: string, draft: TeamQuestion, turnId?: string) {
  const started = Date.now();
  const project = await binding(projectDir);
  const { repo, projectId } = project;
  if (typeof draft?.title !== 'string' || !draft.title.trim()) throw Error('请填写问题标题。');
  if (typeof draft.body !== 'string' || !draft.body.trim()) throw Error('请填写问题正文。');
  const actor = await currentLogin().catch((error) => {
    throw new Error('GitHub 暂时无法连接或登录已失效，请核对 gh auth status 后重试。', { cause: error });
  });
  const key = createHash('sha256')
    .update(JSON.stringify([actor, turnId, draft.title.trim(), draft.body]))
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
          .update(JSON.stringify([projectId, turnId, 'issue', draft.title, draft.body]))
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
        '[团队提问] ' + draft.title.trim(),
        '--body-file',
        '-',
      ],
      { input: turnId ? draft.body.trimEnd() + '\n\n' + marker : marker + '\n\n' + draft.body },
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
    !hasLabel(issue, 'needs-human') &&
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
  const [history, human] = await Promise.all([
    bountyIssues(p.repo, p.projectId),
    bountyIssues(p.repo, p.projectId, [], true),
  ]);
  const issues = [...new Map([...history, ...human].map((i) => [i.number, i])).values()];
  return {
    items: issues.map((issue) => bounty(issue)).sort(byUpdated),
    limited: history.length === listLimit,
  };
}

export async function listReviews(repo: string, projectId: string) {
  const prs: PR[] = JSON.parse(
    await github(repo, [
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
  );
  return {
    items: prs
      .filter((pr) => belongsToProject(pr, projectId))
      .map((pr) => submission(repo, projectId, pr))
      .sort(byUpdated),
    limited: false,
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
  const saved = await readActivityFile(await local(p, 'state/activity-v3.json'));
  if (!saved || saved.repo !== p.repo || !isUser(saved.login, p.memberLogin)) return null;
  return {
    login: saved.login,
    limited: saved.limited,
    items: saved.items,
    refreshedAt: saved.refreshedAt,
    stale: false,
  };
}

export async function listActivity(projectDir: string): Promise<Activity> {
  const p = await binding(projectDir);
  const cache = await local(p, 'state/activity-v3.json');
  const records = await readSubmissions(p);
  const memberRecords = (login: string | undefined) => records.filter((r) => isUser(r.login, login ?? ''));
  let login: string | undefined;
  try {
    const account = (login = await currentLogin());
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
      bountyIssues(p.repo, p.projectId, ['--assignee', login], true),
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
    const issues = new Map([...assigned, ...authored, ...humanIssues].map((issue) => [issue.number, issue]));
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
    const result: Activity = {
      login: account,
      items,
      limited:
        assigned.length >= listLimit || authored.length >= listLimit || JSON.parse(prs).length >= listLimit,
      stale: false,
      refreshedAt: new Date().toISOString(),
    };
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
      limited: valid?.limited,
      refreshedAt: valid?.refreshedAt ?? null,
      stale: true,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
