import type { CodeProject, ExperienceConflict, Submission } from '@superwiki/core';
export interface Candidate {
  key: string;
  session: string;
  thread: string;
  version: string;
  slug: string;
  markdown: string;
  file: string;
  repo: string | null;
  codeProject?: CodeProject | null;
  commit?: string | null;
}

export function sourceName(c: Pick<Candidate, 'thread' | 'slug'>) {
  return c.thread + '--' + c.slug + '.md';
}

export interface Page {
  name: string;
  body: string;
  remote: string | null;
  localFile?: string;
  group?: string;
}
export interface Change {
  name: string;
  before: string | null;
  localBefore?: string;
  after: string | null;
  reason: string;
}
export interface Group {
  modifiedAt?: string;
  id: string;
  keys: string[];
  title: string;
  reason: string;
  changes: Change[];
  base: string | null;
  basis: string;
  conflict?: ExperienceConflict;
  selected?: { file: string };
  published?: Submission;
  previousSubmission?: Submission;
  previousHead?: string;
  remoteChanges?: Change[];
  scope: string;
  closed?: boolean;
  rejected?: boolean;
  obsolete?: boolean;
  memberEdit?: boolean;
  withdrawalPending?: boolean;
  previewHash?: string;
  previewTarget?: string;
  intent?: { base: string; tree: string; hash: string };
}
export interface Ledger {
  projections?: Record<string, { name: string; hash: string; group: string; source?: boolean }>;
  sources: Record<string, { integrated?: string | null; integratedVersion?: string; withdrawn?: boolean }>;
  runs: Record<string, { candidate: Candidate; groups: string[]; reason: string }>;
  groups: Record<string, Group>;
}
export interface View {
  pages: Map<string, Page>;
  base: string | null;
  fingerprint: string;
}
