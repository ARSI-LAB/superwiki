import { readdir } from 'node:fs/promises';
import { currentLogin, github, repoURL } from './adapters.js';
import { binding, local, readJson, writeJson } from './local.js';
import type { Submission } from './submissions.js';

export interface ActivityItem {
  kind: 'bounty'|'submission'; number: number; url: string; title: string; state: string; next: string;
  updatedAt?: string; entryUrl?: string; assignees?: string[]; recentReply?: string; draftId?: string;
}
export interface Activity { items: ActivityItem[]; refreshedAt: string | null; stale: boolean; error?: string }
interface Comment { body: string; authorAssociation?: string }
interface Fields {
  number: number; url: string; title: string; state: string; updatedAt: string; labels: {name:string}[]; comments: Comment[];
}
interface PR extends Fields {
  headRefName: string; isCrossRepository: boolean; mergeCommit: {oid:string} | null; files: {path:string}[];
}
interface Issue extends Fields { assignees: { login: string }[] }
interface Receipt { v: number; kind: string; status: string; input: string; entryPath?: string }

const prFields = 'number,url,title,state,updatedAt,labels,comments,headRefName,isCrossRepository,mergeCommit,files';
const issueFields = 'number,url,title,state,updatedAt,labels,comments,assignees';
const marker = /(?:^|\n)<!-- superwiki:curator (\{[^\n]+\}) -->\s*$/;

function latestReceipt(comments: Comment[], kind: string) {
  for (const c of [...comments].reverse()) {
    if (!['OWNER','MEMBER','COLLABORATOR'].includes(c.authorAssociation || '')) continue;
    const match = marker.exec(c.body);
    if (!match) continue;
    try {
      const value = JSON.parse(match[1]!) as Receipt;
      if (value.v === 1 && value.kind === kind && /^[a-f0-9]{64}$/.test(value.input)) return value;
    } catch { /* Ordinary comments can also discuss the marker format. */ }
  }
}

function recent(comments: Comment[]) {
  return comments.at(-1)?.body.replace(marker,'').trim().slice(0,2000);
}

function submission(repo: string, pr: PR, localRecord?: Submission): ActivityItem {
  const receipt = latestReceipt(pr.comments,'submission');
  let state = 'submitted', next = '等待 Curator 在原 PR 整理。';
  let entryUrl: string | undefined;
  if (pr.state === 'MERGED') {
    state = 'merged'; next = '同步团队知识后可查阅已合并内容。';
    const files = pr.files.map(f => f.path).filter(p => p.startsWith('wiki/') && p.endsWith('.md'));
    const entries = files.filter(p => !p.endsWith('/index.md'));
    const path = receipt?.entryPath && files.includes(receipt.entryPath) ? receipt.entryPath : entries.length === 1 ? entries[0] : undefined;
    if (path && pr.mergeCommit && /^[a-f0-9]{40,64}$/.test(pr.mergeCommit.oid)) {
      entryUrl = repoURL(repo) + '/blob/' + pr.mergeCommit.oid + '/' + path.split('/').map(encodeURIComponent).join('/');
    }
  } else if (pr.state === 'CLOSED') { state = 'closed'; next = '投稿已关闭，可打开 PR 查看原因。'; }
  else if (pr.labels.some(x => x.name === 'superwiki-review') || receipt?.status === 'review') { state = 'review'; next = '等待维护者在 GitHub 审阅。'; }
  else if (pr.files.some(f => f.path.startsWith('wiki/'))) { state = 'processing'; next = 'Curator 已整理正文，请查看原 PR。'; }
  return { kind:'submission', number:pr.number, url:pr.url, title:pr.title, state, next, entryUrl, updatedAt:pr.updatedAt, recentReply:recent(pr.comments), draftId:localRecord?.id };
}

function bounty(issue: Issue): ActivityItem {
  const receipt = latestReceipt(issue.comments,'bounty');
  const actions: Record<string,string> = {
    assigned:'查看问题和证据要求，在原 Issue 回复验证结果。', answered:'提问方核对回答后可关闭 Bounty。',
    clarification:'提问方补充 Curator 请求的信息。', related:'查看关联 Issue 并跟进已有讨论。',
    reviewed:'提问方验证复核结果后可关闭 Bounty。', maintainer:'等待维护者确认负责人。',
  };
  let state = 'assigned', next = actions.assigned!;
  if (issue.state === 'CLOSED') { state = 'closed'; next = '已关闭，可查看原讨论。'; }
  else if (receipt && Object.hasOwn(actions,receipt.status)) { state = receipt.status; next = actions[state]!; }
  return {kind:'bounty',number:issue.number,url:issue.url,title:issue.title,updatedAt:issue.updatedAt,state,next,assignees:issue.assignees.map(a => a.login),recentReply:recent(issue.comments)};
}

export async function listActivity(projectDir: string): Promise<Activity> {
  const p = await binding(projectDir);
  const cache = await local(p,'state/activity.json');
  const dir = await local(p,'state/submissions');
  let names: string[] = [];
  try { names = await readdir(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
  const records: Submission[] = [];
  for (const name of names.filter(n => /^[a-z\d][a-z\d_-]*\.json$/i.test(n))) {
    const record = await readJson<Submission>(await local(p,'state/submissions',name));
    if (record?.repo === p.repo) records.push(record);
  }
  let login: string | undefined;
  try {
    login = await currentLogin();
    const [prs, issues] = await Promise.all([
      github(p.repo,['pr','list','--state','all','--label','superwiki-submission','--author',login,'--limit','100','--json',prFields]),
      github(p.repo,['issue','list','--state','all','--label','bounty','--assignee',login,'--limit','100','--json',issueFields]),
    ]);
    const pulls: PR[] = JSON.parse(prs);
    for (const r of records.filter(r => !pulls.some(pr => pr.number === r.number))) {
      pulls.push(JSON.parse(await github(p.repo,['pr','view',String(r.number),'--json',prFields])));
    }
    const items = [...pulls.filter(pr => !pr.isCrossRepository && pr.headRefName.startsWith('submissions/')).map(pr => submission(p.repo,pr,records.find(r => r.number === pr.number))), ...(JSON.parse(issues) as Issue[]).map(bounty)];
    items.sort((a,b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const result: Activity = { items, stale:false, refreshedAt:new Date().toISOString() };
    await writeJson(cache,{ ...result, repo:p.repo, login });
    return result;
  } catch (e) {
    const prev = await readJson<Activity & {repo:string;login:string}>(cache);
    const valid = prev?.repo === p.repo && (!login || prev.login === login) ? prev : null;
    const items: ActivityItem[] = [...(valid?.items || [])];
    for (const r of records) {
      if (!items.some(i => i.kind === 'submission' && i.number === r.number)) items.push({kind:'submission',number:r.number,title:r.title,url:r.url,state:'unknown',next:'打开投稿 PR 核实当前状态。',draftId:r.id});
    }
    return { items, refreshedAt:valid?.refreshedAt ?? null, stale:true, error:e instanceof Error ? e.message : String(e) };
  }
}
