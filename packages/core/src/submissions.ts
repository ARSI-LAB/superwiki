import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { commitIdentity, currentLogin, defaultHead, git, gitBytes, github, repoURL } from './adapters.js';
import { atomicWrite, binding, local, locked, readJson, scratch, sha, writeJson, type Project } from './local.js';

export interface Draft { id: string; file: string; body: string; title: string }
export interface Preview extends Draft { projectDir: string; repo: string; hash: string }
export interface Submission { repo: string; id: string; number: number; url: string; branch: string; hash: string; title: string }

async function draftPath(project: Project, input: string) {
  const dir = await local(project, 'drafts');
  if (typeof input !== 'string' || !input.trim()) throw new Error('请指定草稿 Markdown 文件。');
  const file = input.includes('/') || input.includes('\\') || isAbsolute(input)
    ? resolve(project.projectDir, input)
    : join(dir,input.endsWith('.md') ? input : input + '.md');
  const filename = basename(file);
  if (dirname(file) !== dir || !/^[a-z\d][a-z\d_-]{0,119}\.md$/i.test(filename)) {
    throw new Error('请选择 .superwiki/drafts/ 内的 Markdown 草稿，标识可用字母、数字、连字符或下划线。');
  }
  return { id: filename.slice(0,-3), file: await local(project,'drafts',filename) };
}

function draftTitle(body: string, id: string) { return /^#\s+(.+)$/m.exec(body)?.[1]?.trim() || id; }
function digest(body: string) { return createHash('sha256').update(body).digest('hex'); }

async function readBoundDraft(project: Project, path: string): Promise<Draft> {
  const {id,file} = await draftPath(project,path);
  const data = await readFile(file);
  const body = new TextDecoder('utf-8', {fatal:true,ignoreBOM:true}).decode(data);
  return { id, file, body, title: draftTitle(body,id) };
}

export async function readDraft(projectDir: string, file: string) {
  return readBoundDraft(await binding(projectDir), file);
}

export async function saveDraft(projectDir: string, file: string, body: string) {
  if (typeof body !== 'string') throw new Error('草稿正文必须是文本。');
  const p = await binding(projectDir);
  const draft = await draftPath(p,file || randomUUID());
  await atomicWrite(draft.file,body);
  return { ...draft, body, title: draftTitle(body,draft.id) };
}

export async function listDrafts(projectDir: string) {
  const p = await binding(projectDir);
  const files = await readdir(await local(p,'drafts'), { withFileTypes: true });
  const drafts: Draft[] = [];
  for (const f of files) {
    if (!f.isFile() || !/^[a-z\d][a-z\d_-]{0,119}\.md$/i.test(f.name)) continue;
    const id = f.name.slice(0,-3);
    const record = await readJson<Submission>(await local(p,'state/submissions',id + '.json'));
    if (record?.repo === p.repo && Number.isInteger(record.number) && record.number > 0) continue;
    drafts.push(await readBoundDraft(p,f.name));
  }
  return drafts.sort((a,b) => a.title.localeCompare(b.title));
}

export async function preview(projectDir: string, file: string): Promise<Preview> {
  const p = await binding(projectDir);
  const draft = await readBoundDraft(p,file);
  if (!draft.body.trim()) throw new Error('草稿为空，请先补充可分享的经验。');
  return { ...draft, projectDir: p.projectDir, repo: p.repo, hash: digest(draft.body) };
}

interface Pull { number: number; url: string; isCrossRepository: boolean; headRefName: string }
async function findPull(repo: string, branch: string): Promise<Pull | undefined> {
  const rows: Pull[] = JSON.parse(await github(repo, ['pr','list','--head',branch,'--state','all','--json','number,url,isCrossRepository,headRefName']));
  return rows.find(p => !p.isCrossRepository && p.headRefName === branch);
}

async function verifyOriginal(dir: string, ref: string, path: string, body: string) {
  const additions = (await git(dir, ['log', '--format=%H', '--diff-filter=A',ref,'--',path])).split('\n').filter(Boolean);
  const first = additions.at(-1);
  if (!first || !sha(first)) throw new Error('投稿分支缺少原始稿件，请检查已有投稿。');
  const changes = await git(dir, ['diff-tree','--no-commit-id','--name-status','-r',first]);
  if (changes !== 'A\t' + path || !(await gitBytes(dir, ['show',first + ':' + path])).equals(Buffer.from(body))) {
    throw new Error('此标识已发布过不同版本，请另建草稿并引用已有投稿。');
  }
}

async function stageSubmission(dir: string, base: string, path: string, body: string, title: string) {
  await git(dir, ['read-tree',base]);
  // The index is assembled from Git blobs. Existing repository files are never checked out.
  const blob = await git(dir,['hash-object','-w','--stdin'],{ input: body });
  if (!sha(blob)) throw new Error('Git 没有生成草稿对象。');
  await git(dir,['update-index','--add','--cacheinfo','100644',blob,path]);
  const tree = await git(dir,['write-tree']);
  return git(dir,['commit-tree',tree,'-p',base], { input: '提交知识草稿：' + title + '\n' });
}

async function recoverOrCreate(v: Preview, branch: string, login: string): Promise<Pull> {
  const path = 'submissions/' + v.id + '.md';
  const remoteRef = 'refs/heads/' + branch;
  return scratch(async dir => {
    await git(dir, ['init','--quiet']);
    await git(dir, ['remote','add','origin',repoURL(v.repo) + '.git']);
    let pr = await findPull(v.repo,branch);
    const remote = await git(dir, ['ls-remote','--refs','origin',remoteRef]);
    if (pr || remote) {
      const ref = remote ? remoteRef : 'refs/pull/' + pr!.number + '/head';
      await git(dir, ['fetch','--no-tags','origin',ref]);
      await verifyOriginal(dir, 'FETCH_HEAD', path, v.body);
      if (pr) return pr;
    } else {
      const base = await defaultHead(dir);
      await git(dir, ['fetch','--no-tags','origin','refs/heads/' + base]);
      if (await git(dir, ['ls-tree','FETCH_HEAD','--',path])) throw new Error('默认分支已使用该草稿标识。');
      await commitIdentity(dir,login);
      const commit = await stageSubmission(dir,'FETCH_HEAD',path,v.body,v.title);
      try { await git(dir, ['push','--force-with-lease=' + remoteRef + ':','origin',commit + ':' + remoteRef]); }
      catch (e) {
        if (!await git(dir,['ls-remote','--refs','origin',remoteRef])) throw e;
        await git(dir,['fetch','--no-tags','origin',remoteRef]);
        await verifyOriginal(dir,'FETCH_HEAD',path,v.body);
      }
    }
    const base = await defaultHead(dir);
    try {
      const url = (await github(v.repo, ['pr','create','--base',base,'--head',branch,'--title',v.title.slice(0,240),'--body','来自成员确认的草稿 `' + path + '`。请在本 PR 整理并保留来源。','--label','superwiki-submission'])).trim();
      const number = Number(/\/pull\/(\d+)\/?$/.exec(url)?.[1]);
      if (Number.isSafeInteger(number) && number > 0) return { number,url,headRefName:branch,isCrossRepository:false };
    } catch (e) {
      pr = await findPull(v.repo,branch);
      if (!pr) throw e;
      return pr;
    }
    pr = await findPull(v.repo,branch);
    if (!pr) throw new Error('无法确认投稿 PR。再次发布同一草稿可恢复。');
    return pr;
  });
}

export async function publish(input: Preview | string, file?: string): Promise<Submission> {
  const expected = typeof input === 'string' ? null : input;
  const project = await binding(typeof input === 'string' ? input : input.projectDir);
  const selected = typeof input === 'string' ? file : input.file;
  if (!selected) throw new Error('请选择草稿文件。');
  const path = await draftPath(project,selected);
  return locked(await local(project,'state/submissions',path.id + '.lock'),async () => {
    const v = await preview(project.projectDir,path.file);
    if (expected && (expected.repo !== v.repo || expected.hash !== v.hash || expected.id !== v.id || expected.projectDir !== v.projectDir || expected.body !== v.body)) {
      throw new Error('草稿或目标仓库已发生变化，请重新预览并确认。');
    }
    const recordFile = await local(project, 'state/submissions',v.id + '.json');
    const saved = await readJson<Submission>(recordFile);
    if (saved && saved.repo === v.repo) {
      if (saved.hash !== v.hash) throw new Error('这份草稿已投稿。请用新的草稿标识提交更正，并引用原投稿。');
      return saved;
    }
    const intentFile = await local(project, 'state/submissions',v.id + '.pending');
    const intent = await readJson<{branch:string; login:string; repo:string}>(intentFile);
    const login = await currentLogin();
    if (intent && (intent.repo !== project.repo || intent.login.toLowerCase() !== login.toLowerCase())) throw new Error('请使用最初发布草稿的 GitHub 账号续办。');
    const branch = 'submissions/' + login + '/' + v.id;
    await writeJson(intentFile,{ repo: project.repo, login, branch });
    const pr = await recoverOrCreate(v,branch,login);
    const result = { repo:v.repo,id:v.id,hash:v.hash,title:v.title,branch,number:pr.number,url:pr.url };
    await writeJson(recordFile,result);
    return result;
  });
}
