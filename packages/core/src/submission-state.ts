import { readdir } from 'node:fs/promises';
import { local, readJson, type Project } from './local.js';

export interface Submission {
  kind?: 'issue';
  memberLogin?: string;
  repo: string;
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

// Personal inbox and project drafts can have the same ID; existing checkouts store them separately.
export function submissionStateFile(
  project: Project,
  draft: { id: string; inboxLogin?: string },
  kind: keyof typeof files,
) {
  const key = draft.inboxLogin ? 'inbox.' + draft.inboxLogin + '.' + draft.id : draft.id;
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
  for (const name of names.filter((n) => /^(?:inbox\.[a-z\d-]+\.)?[a-z\d][a-z\d_-]*\.json$/i.test(n))) {
    const record = await readJson<Submission>(await local(p, 'state/submissions', name));
    if (record?.repo === p.repo) {
      if (record.kind === 'issue') record.memberLogin = /^inbox\.([a-z\d-]+)\./i.exec(name)?.[1];
      records.push(record);
    }
  }
  return records;
}
