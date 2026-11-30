import { issueTimeline, assignmentReplies } from './issue-replies.js';
import { readdir } from 'node:fs/promises';
import { command, currentLogin, github, repoURL } from './adapters.js';
import { binding, local, readJson, writeJson } from './local.js';
import { isMemberInbox } from './wiki-format.js';
import { parseCuratorReceipt, type CuratorReceipt } from './curator-receipt.js';
import type { Submission } from './submissions.js';

export interface ActivityItem {
  kind: 'bounty' | 'submission';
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
const isSubmission = (pr: PR) => !pr.isCrossRepository && pr.headRefName.startsWith('submissions/');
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

function submission(repo: string, pr: PR, localRecord?: Submission, personal = false): ActivityItem {
  const receipt = latestReceipt(pr.comments, 'submission');
  const files = pr.files
    .map((f) => f.path)
    .filter((p) => p.startsWith('wiki/') && !isMemberInbox(p) && p.endsWith('.md'));
  let state = 'submitted',
    next = '等待将原始材料归档到成员 inbox。';
  let entryUrl: string | undefined;
  if (pr.state === 'MERGED') {
    state = 'merged';
    next = '同步团队知识后可查阅已合并内容。';
    const entries = files.filter((p) => !p.endsWith('/index.md'));
    const entryPath = receipt?.value.entryPath;
    const inbox =
      'wiki/members/' +
      pr.headRefName.split('/')[1]?.toLowerCase() +
      '/inbox/' +
      pr.headRefName.split('/')[2];
    const raw =
      pr.files.every((f) => f.path === inbox + '.md' || f.path.startsWith(inbox + '/')) &&
      pr.files.find((f) => f.path === inbox + '.md' || f.path === inbox + '/SKILL.md');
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
      entryUrl =
        repoURL(repo) +
        '/blob/' +
        pr.mergeCommit.oid +
        '/' +
        path.split('/').map(encodeURIComponent).join('/');
    }
  } else if (pr.state === 'CLOSED') {
    state = 'closed';
    next = '分享已关闭，可打开 PR 查看原因。';
  } else if (pr.labels.some((x) => x.name === 'superwiki-review') || receipt?.value.status === 'review') {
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

async function bountyIssues(repo: string, filters: string[] = []): Promise<Issue[]> {
  return JSON.parse(
    await github(repo, [
      'issue',
      'list',
      '--state',
      'all',
      '--label',
      'bounty',
      ...filters,
      '--limit',
      String(listLimit),
      '--json',
      issueFields,
    ]),
  );
}

export type TeamQuestion =
  { title: string; body: string } | { title: string; question: string; checked: string; evidence: string };

export async function createBounty(projectDir: string, draft: TeamQuestion) {
  const { repo } = await binding(projectDir);
  if (typeof draft?.title !== 'string' || !draft.title.trim()) throw Error('请填写问题标题。');
  let body: string;
  if ('body' in draft) {
    if (typeof draft.body !== 'string' || !draft.body.trim()) throw Error('请填写问题正文。');
    body = draft.body;
  } else {
    // Keep existing question.json files usable with the CLI.
    if (
      [draft.question, draft.checked, draft.evidence].some(
        (value) => typeof value !== 'string' || !value.trim(),
      )
    )
      throw Error('请在 body 中填写问题正文。');
    body = [
      '### 需要解决的问题',
      draft.question.trim(),
      '### 已查阅的知识',
      draft.checked.trim(),
      '### 需要的验证依据',
      draft.evidence.trim(),
    ].join('\n\n');
  }
  const result = await command(
    'gh',
    [
      'issue',
      'create',
      '--repo',
      repo,
      '--label',
      'bounty',
      '--title',
      '[团队提问] ' + draft.title.trim(),
      '--body-file',
      '-',
    ],
    { input: body },
  );
  return result.toString().trim();
}

export async function getBounty(projectDir: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('团队问题编号无效。');
  const { repo } = await binding(projectDir);
  const raw = await github(repo, ['issue', 'view', String(number), '--json', issueFields]);
  const issue = JSON.parse(raw) as Issue;
  if (!issue.labels.some((label) => label.name === 'bounty')) throw Error('该 Issue 没有团队问题标签。');
  return bounty(issue);
}

/** Fetch the current discussion before preparing or publishing a member reply. */
export async function assistantBounty(repo: string, number: number, login: string, signal?: AbortSignal) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('团队问题编号无效。');
  const issue: Issue = JSON.parse(
    await github(repo, ['issue', 'view', String(number), '--json', issueFields], { signal }),
  );
  const thread = await personalBounty(repo, issue, login, signal);
  const eligible = Boolean(thread.myAction) && issue.labels.some((l) => l.name.toLowerCase() === 'bounty');
  return { thread, eligible, comments: issue.comments };
}

export async function assignedBountyNumbers(repo: string, login: string, signal?: AbortSignal) {
  const rows = await github(
    repo,
    [
      'api',
      '--paginate',
      'repos/' + repo + '/issues?state=open&labels=bounty&per_page=100&assignee=' + encodeURIComponent(login),
      '--jq',
      '.[] | select(.pull_request == null) | .number',
    ],
    { signal },
  );
  return rows.split(/\s+/).filter(Boolean).map(Number);
}

export async function listBounties(projectDir: string) {
  const p = await binding(projectDir);
  const issues = await bountyIssues(p.repo);
  return {
    items: issues.map((issue) => bounty(issue)).sort(byUpdated),
    limited: issues.length === listLimit,
  };
}

export async function listReviews(repo: string) {
  const prs: PR[] = JSON.parse(
    await github(repo, ['pr', 'list', '--state', 'open', '--limit', String(listLimit), '--json', prFields]),
  );
  const items = prs
    .filter(
      (pr) =>
        pr.headRefName.startsWith('wiki-edit/') ||
        (isSubmission(pr) &&
          ['superwiki-review', 'superwiki-submission'].every((name) =>
            pr.labels.some((label) => label.name === name),
          )),
    )
    .map((pr) => {
      const item = submission(repo, pr);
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
  const dir = await local(p, 'state/submissions');
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const records: Submission[] = [];
  for (const name of names.filter((n) => /^(?:inbox\.[a-z\d-]+\.)?[a-z\d][a-z\d_-]*\.json$/i.test(n))) {
    const record = await readJson<Submission>(await local(p, 'state/submissions', name));
    if (record?.repo === p.repo) records.push(record);
  }
  const memberRecords = (login: string | undefined) =>
    records.filter((r) => isUser(r.branch?.split('/')[1], login ?? ''));
  let login: string | undefined;
  try {
    const account = (login = await currentLogin());
    const [prs, assigned, authored] = await Promise.all([
      github(p.repo, [
        'pr',
        'list',
        '--state',
        'all',
        '--label',
        'superwiki-submission',
        '--author',
        login,
        '--limit',
        '100',
        '--json',
        prFields,
      ]),
      bountyIssues(p.repo, ['--assignee', login]),
      bountyIssues(p.repo, ['--author', login]),
    ]);
    const pulls: PR[] = JSON.parse(prs);
    const mine = memberRecords(account);
    for (const r of mine.filter((r) => !pulls.some((pr) => pr.number === r.number))) {
      pulls.push(JSON.parse(await github(p.repo, ['pr', 'view', String(r.number), '--json', prFields])));
    }
    const issues = new Map([...assigned, ...authored].map((issue) => [issue.number, issue]));
    const items = [
      ...pulls.filter(isSubmission).map((pr) =>
        submission(
          p.repo,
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
      if (!items.some((i) => i.kind === 'submission' && i.number === r.number))
        items.push({
          kind: 'submission',
          number: r.number,
          title: r.title,
          url: r.url,
          state: 'unknown',
          next: '打开分享 PR 核实当前状态。',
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
