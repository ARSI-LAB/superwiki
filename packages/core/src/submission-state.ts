import { git, github, repoURL } from './adapters.js';
import { readdir } from 'node:fs/promises';
import { local, readJson, sameRepository, type Project } from './local.js';

export interface Submission {
  kind?: 'issue';
  repo: string;
  login: string;
  id: string;
  number: number;
  url: string;
  branch: string;
  hash: string;
  title: string;
}

const files = {
  preview: ['state/previews', '.json'],
  lock: ['state/submissions', '.lock'],
  intent: ['state/submissions', '.pending'],
  receipt: ['state/submissions', '.json'],
} as const;

// Separate account-scoped draft receipts from project-wide draft receipts.
export function submissionStateFile(
  project: Project,
  draft: { id: string; draftLogin?: string },
  kind: keyof typeof files,
) {
  const key = draft.draftLogin ? 'member.' + draft.draftLogin + '.' + draft.id : draft.id;
  const [directory, suffix] = files[kind];
  return local(project, directory, key + suffix);
}

export async function readSubmissions(p: Project): Promise<Submission[]> {
  const dir = await local(p, 'state/submissions');
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const records: Submission[] = [];
  for (const name of names.filter((n) => /^(?:member\.[a-z\d-]+\.)?[a-z\d][a-z\d_-]*\.json$/i.test(n))) {
    const record = await readJson<Submission>(await local(p, 'state/submissions', name));
    if (record && sameRepository(record.repo, p.repo)) records.push(record);
  }
  return records;
}

export interface Pull {
  baseRefName: string;
  state: string;
  number: number;
  url: string;
  isCrossRepository: boolean;
  headRefName: string;
}
export async function findPull(repo: string, branch: string): Promise<Pull | undefined> {
  const rows: Pull[] = JSON.parse(
    await github(repo, [
      'pr',
      'list',
      '--head',
      branch,
      '--state',
      'all',
      '--json',
      'number,url,isCrossRepository,headRefName,baseRefName,state',
    ]),
  );
  return rows.find((p) => !p.isCrossRepository && p.headRefName === branch);
}

// Check inside the submission lock. A delayed save is as destructive to a
// recoverable submission as deleting its source file.
export async function checkDraftWritable(project: Project, draft: { id: string; draftLogin?: string }) {
  const record = await readJson<Submission>(await submissionStateFile(project, draft, 'receipt'));
  if (record && sameRepository(record.repo, project.repo) && record.number > 0)
    throw Error('这份草稿已分享，请保留你的编辑，使用新标识创建草稿。');
  const pending = await readJson<{ repo: string; branch: string }>(
    await submissionStateFile(project, draft, 'intent'),
  );
  if (!pending || !sameRepository(pending.repo, project.repo)) return;
  const ref = 'refs/heads/' + pending.branch;
  const remote = await git(project.projectDir, ['ls-remote', '--refs', repoURL(project.repo) + '.git', ref]);
  if (remote || (await findPull(project.repo, pending.branch)))
    throw Error('已有远端投稿或分支，请先核对并续办分享，再处理本地草稿。');
}
