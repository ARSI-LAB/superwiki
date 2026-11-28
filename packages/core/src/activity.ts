import { readdir } from 'node:fs/promises';
import { command, currentLogin, github, repoURL } from './adapters.js';
import { binding, local, readJson, writeJson } from './local.js';
import { isMemberInbox } from './wiki-format.js';
import type { Submission } from './submissions.js';

export interface ActivityItem {
  kind: 'bounty'|'submission'; number: number; url: string; title: string; state: string; next: string;
  updatedAt?: string; entryUrl?: string; assignees?: string[]; recentReply?: string; draftId?: string;
  author?: string; body?: string; curatorReply?: string; files?: string[];
  authoredByMe?: boolean; assignedToMe?: boolean; myAction?: string;
}
export interface Activity { login?: string; items: ActivityItem[]; refreshedAt: string | null; stale: boolean; error?: string }
interface Comment { url?: string; body: string; authorAssociation?: string; author?: { login: string } | null }
interface Fields {
  number: number; url: string; title: string; state: string; updatedAt: string; labels: {name:string}[]; comments: Comment[];
  author?: { login: string } | null;
}
interface PR extends Fields {
  headRefName: string; isCrossRepository: boolean; mergeCommit: {oid:string} | null; files: {path:string}[];
  reviewDecision?: string;
}
interface Issue extends Fields { assignees: { login: string }[]; body?: string }
interface Receipt { v: number; kind: string; status: string; input: string; entryPath?: string }

const prFields = 'number,url,title,state,updatedAt,labels,comments,author,headRefName,isCrossRepository,mergeCommit,files,reviewDecision';
const issueFields = 'number,url,title,state,updatedAt,labels,comments,author,assignees,body';
const marker = /(?:^|\n)<!-- superwiki:curator (\{[^\n]+\}) -->\s*$/;
const listLimit = 100;
const byUpdated = (a: ActivityItem, b: ActivityItem) => (b.updatedAt || '').localeCompare(a.updatedAt || '');
const isSubmission = (pr: PR) => !pr.isCrossRepository && pr.headRefName.startsWith('submissions/');
const isUser = (author: string | undefined, login: string) => author?.toLowerCase() === login.toLowerCase();

function commentReceipt(comment: Comment, kind: string) {
  if (!['OWNER','MEMBER','COLLABORATOR'].includes(comment.authorAssociation || '')) return;
  const match = marker.exec(comment.body);
  if (!match) return;
  try {
    const value = JSON.parse(match[1]!) as Receipt;
    if (value.v === 1 && value.kind === kind && /^[a-f0-9]{64}$/.test(value.input)) return value;
  } catch { /* Ordinary comments can also discuss the marker format. */ }
}

function latestReceipt(comments: Comment[], kind: string) {
  for (let index = comments.length - 1; index >= 0; index--) {
    const comment = comments[index]!;
    const value = commentReceipt(comment, kind);
    if (value) return { value, index, body: cleanReply(comment) };
  }
}

function cleanReply(comment?: Comment) {
  return comment?.body.replace(marker,'').trim().slice(0,2000);
}

function submission(repo: string, pr: PR, localRecord?: Submission, personal = false): ActivityItem {
  const receipt = latestReceipt(pr.comments,'submission');
  const files = pr.files.map(f => f.path).filter(p => p.startsWith('wiki/') && !isMemberInbox(p) && p.endsWith('.md'));
  let state = 'submitted', next = '等待 Curator 在原 PR 整理。';
  let entryUrl: string | undefined;
  if (pr.state === 'MERGED') {
    state = 'merged'; next = '同步团队知识后可查阅已合并内容。';
    const entries = files.filter(p => !p.endsWith('/index.md'));
    const entryPath = receipt?.value.entryPath;
    const path = entryPath && files.includes(entryPath) ? entryPath : entries.length === 1 ? entries[0] : undefined;
    if (path && pr.mergeCommit && /^[a-f0-9]{40,64}$/.test(pr.mergeCommit.oid)) {
      entryUrl = repoURL(repo) + '/blob/' + pr.mergeCommit.oid + '/' + path.split('/').map(encodeURIComponent).join('/');
    }
  } else if (pr.state === 'CLOSED') { state = 'closed'; next = '投稿已关闭，可打开 PR 查看原因。'; }
  else if (pr.labels.some(x => x.name === 'superwiki-review') || receipt?.value.status === 'review') { state = 'review'; next = '可在原 PR 中讨论和审阅。'; }
  else if (files.length) { state = 'processing'; next = 'Curator 已整理正文，请查看原 PR。'; }
  const myAction = personal && pr.state === 'OPEN' && pr.reviewDecision === 'CHANGES_REQUESTED'
    ? '查看审阅意见并补充证据或修改稿件。'
    : undefined;
  if (myAction) state = 'changes-requested';
  return { kind:'submission', number:pr.number, url:pr.url, title:pr.title, state, next:myAction ?? next,
    entryUrl, updatedAt:pr.updatedAt, recentReply:cleanReply(pr.comments.at(-1)),
    draftId:localRecord?.id, author:pr.author?.login, curatorReply:receipt?.body, files, myAction };
}

function bounty(issue: Issue, login: string): ActivityItem {
  const receipt = latestReceipt(issue.comments,'bounty');
  const author = issue.author?.login;
  const assignees = issue.assignees.map(a => a.login);
  const authoredByMe = isUser(author, login);
  const assignedToMe = assignees.some(a => isUser(a, login));
  const actions: Record<string,string> = {
    assigned:'查看问题和证据要求，在原 Issue 回复验证结果。', answered:'提问方核对回答后可关闭 Bounty。',
    clarification:'提问方补充 Curator 请求的信息。', related:'查看关联 Issue 并跟进已有讨论。',
    reviewed:'提问方验证复核结果后可关闭 Bounty。', maintainer:'待确认负责人。',
  };
  const status = receipt?.value.status ?? '';
  const state = issue.state === 'CLOSED' ? 'closed'
    : Object.hasOwn(actions,status) ? status : assignees.length ? 'assigned' : 'open';
  let next = state === 'closed' ? '已关闭，可查看原讨论。' : actions[state] ?? '等待 Curator 分流。';
  const latestComment = issue.comments.findLast(comment => !commentReceipt(comment, 'bounty'));
  if (state === 'open' && authoredByMe && latestComment?.author?.login &&
      !isUser(latestComment.author.login, login) && !marker.test(latestComment.body)) {
    next = '已有回复，请查看最近回复并核对证据。';
  }
  let myAction: string | undefined;
  const needsRequester = authoredByMe && ['clarification','answered','reviewed','related'].includes(state);
  const needsAssignee = assignedToMe && ['assigned','maintainer'].includes(state);
  if (needsRequester || needsAssignee) {
    const replied = issue.comments.slice((receipt?.index ?? -1) + 1).some(c =>
      isUser(c.author?.login, login) && !marker.test(c.body));
    if (replied) next = '你的回复已提交，等待 Curator 复核。';
    else if (needsRequester) {
      if (state === 'clarification') myAction = '补充 Curator 请求的信息。';
      else if (state === 'related') myAction = '核对关联 Issue 是否覆盖你的问题。';
      else myAction = '验证复核结果，确认解决后在原 Issue 关闭 Bounty。';
    }
    else myAction = state === 'maintainer' ? '确认负责人或补充分派信息。' : next;
  }
  return {kind:'bounty',number:issue.number,url:issue.url,title:issue.title,updatedAt:issue.updatedAt,
    state,next:myAction ?? next,author,body:issue.body,assignees,authoredByMe,assignedToMe,
    recentReply:cleanReply(latestComment),curatorReply:receipt?.body,myAction};
}

async function bountyIssues(repo: string, filters: string[] = []): Promise<Issue[]> {
  return JSON.parse(await github(repo,['issue','list','--state','all','--label','bounty',...filters,
    '--limit',String(listLimit),'--json',issueFields]));
}

export interface TeamQuestion { title: string; question: string; checked: string; evidence: string }

export async function createBounty(projectDir: string, draft: TeamQuestion) {
  const { repo } = await binding(projectDir);
  const fields = [draft?.title, draft?.question, draft?.checked, draft?.evidence];
  if (fields.some(value => typeof value !== 'string' || !value.trim()))
    throw Error('请填写标题、需要解决的问题、已查阅的知识和验证依据。');
  const body = [
    '### 需要解决的问题', draft.question.trim(),
    '### 已查阅的知识', draft.checked.trim(),
    '### 需要的验证依据', draft.evidence.trim(),
  ].join('\n\n');
  const result = await command('gh', [
    'issue', 'create', '--repo', repo, '--label', 'bounty',
    '--title', '[Bounty] ' + draft.title.trim(), '--body-file', '-',
  ], { input: body });
  return result.toString().trim();
}

export async function getBounty(projectDir: string, number: number) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('团队问题编号无效。');
  const { repo } = await binding(projectDir);
  const [raw, login] = await Promise.all([
    github(repo, ['issue', 'view', String(number), '--json', issueFields]), currentLogin(),
  ]);
  const issue = JSON.parse(raw) as Issue;
  if (!issue.labels.some(label => label.name === 'bounty')) throw Error('该 Issue 没有团队问题标签。');
  return bounty(issue, login);
}

/** Fetch the current discussion before preparing or publishing a member reply. */
export async function assistantBounty(repo: string, number: number, login: string, signal?: AbortSignal) {
  if (!Number.isSafeInteger(number) || number < 1) throw Error('团队问题编号无效。');
  const issue: Issue = JSON.parse(await github(repo, ['issue', 'view', String(number), '--json', issueFields], { signal }));
  const thread = bounty(issue, login);
  const last = issue.comments.findLast(c => !commentReceipt(c, 'bounty'));
  const eligible = issue.state === 'OPEN' && issue.labels.some(l => l.name.toLowerCase() === 'bounty')
    && thread.assignedToMe && thread.state !== 'maintainer'
    && (Boolean(thread.myAction && thread.state === 'assigned') || Boolean(last && !isUser(last.author?.login, login)
      && last === issue.comments.at(-1)));
  return { thread, eligible, comments: issue.comments };
}

export async function assignedBountyNumbers(repo: string, login: string, signal?: AbortSignal) {
  const rows = await github(repo, ['api', '--paginate', 'repos/' + repo + '/issues?state=open&labels=bounty&per_page=100&assignee='
    + encodeURIComponent(login), '--jq', '.[] | select(.pull_request == null) | .number'], { signal });
  return rows.split(/\s+/).filter(Boolean).map(Number);
}

export async function listBounties(projectDir: string) {
  const p = await binding(projectDir);
  const [issues, login] = await Promise.all([bountyIssues(p.repo), currentLogin()]);
  return { items: issues.map(issue => bounty(issue, login)).sort(byUpdated), limited: issues.length === listLimit };
}

export async function listReviews(repo: string) {
  const prs: PR[] = JSON.parse(await github(repo,['pr','list','--state','open','--label','superwiki-review',
    '--limit',String(listLimit),'--json',prFields]));
  const items = prs.filter(pr => isSubmission(pr) && pr.labels.some(label => label.name === 'superwiki-submission'))
    .map(pr => submission(repo, pr)).sort(byUpdated);
  return { items, limited: prs.length === listLimit };
}

type StoredActivity = Activity & { repo: string; login: string };

async function readActivityFile(file: string) {
  const data = await readJson<StoredActivity>(file).catch(error => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  return data && typeof data.login === 'string' && Array.isArray(data.items) ? data : null;
}

export async function readCachedActivity(projectDir: string): Promise<Activity | null> {
  const p = await binding(projectDir);
  const saved = await readActivityFile(await local(p, 'state/activity.json'));
  if (!saved || saved.repo !== p.repo || (p.memberLogin && !isUser(saved.login, p.memberLogin))) return null;
  return { login: saved.login, items: saved.items, refreshedAt: saved.refreshedAt, stale: false };
}

export async function listActivity(projectDir: string): Promise<Activity> {
  const p = await binding(projectDir);
  const cache = await local(p,'state/activity.json');
  const dir = await local(p,'state/submissions');
  let names: string[] = [];
  try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const records: Submission[] = [];
  for (const name of names.filter(n => /^(?:inbox\.[a-z\d-]+\.)?[a-z\d][a-z\d_-]*\.json$/i.test(n))) {
    const record = await readJson<Submission>(await local(p,'state/submissions',name));
    if (record?.repo === p.repo) records.push(record);
  }
  const memberRecords = (login: string | undefined) =>
    records.filter(r => isUser(r.branch?.split('/')[1], login ?? ''));
  let login: string | undefined;
  try {
    const account = login = await currentLogin();
    const [prs, assigned, authored] = await Promise.all([
      github(p.repo,['pr','list','--state','all','--label','superwiki-submission','--author',login,'--limit','100','--json',prFields]),
      bountyIssues(p.repo, ['--assignee',login]),
      bountyIssues(p.repo, ['--author',login]),
    ]);
    const pulls: PR[] = JSON.parse(prs);
    const mine = memberRecords(account);
    for (const r of mine.filter(r => !pulls.some(pr => pr.number === r.number))) {
      pulls.push(JSON.parse(await github(p.repo,['pr','view',String(r.number),'--json',prFields])));
    }
    const issues = new Map([...assigned, ...authored].map(issue => [issue.number, issue]));
    const items = [...pulls.filter(isSubmission).map(pr =>
      submission(p.repo,pr,mine.find(r => r.number === pr.number),isUser(pr.author?.login, account))),
      ...Array.from(issues.values(), issue => bounty(issue, account))].sort(byUpdated);
    const result: Activity = { login: account, items, stale:false, refreshedAt:new Date().toISOString() };
    await writeJson(cache,{ ...result, repo:p.repo, login });
    return result;
  } catch (e) {
    const prev = await readActivityFile(cache);
    const account = login ?? p.memberLogin ?? prev?.login;
    const valid = prev?.repo === p.repo && account && isUser(prev.login, account) ? prev : null;
    const items: ActivityItem[] = [...(valid?.items || [])];
    for (const r of memberRecords(account)) {
      if (!items.some(i => i.kind === 'submission' && i.number === r.number)) items.push({kind:'submission',number:r.number,title:r.title,url:r.url,state:'unknown',next:'打开投稿 PR 核实当前状态。',draftId:r.id});
    }
    return { login: account, items, refreshedAt:valid?.refreshedAt ?? null, stale:true, error:e instanceof Error ? e.message : String(e) };
  }
}
