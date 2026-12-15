import {
  conflictIssues,
  handoffWork,
  type WorkTarget,
  type PullReviews,
  type WorkSnapshot,
  hasLabel,
  openRepositoryIssues,
  projectIssue,
  readConflictBody,
  github,
  currentLogin,
  validWikiSegment,
} from '@superwiki/core';
import type { AssignmentEvent } from './state.js';
import { setTimeout as wait } from 'node:timers/promises';

export async function recheckEmptyQueue<T>(read: () => Promise<T[]>, signal: AbortSignal) {
  // Repository lists can lag behind a just-created Issue or its assignment.
  let items = await read();
  for (const delay of [2500, 5000, 10000]) {
    if (items.length) break;
    await wait(delay, undefined, { signal });
    items = await read();
  }
  return items;
}

export interface Comment {
  id: number;
  user: { login: string };
  body: string;
  updated_at: string;
}
export interface Issue {
  user?: { login: string } | null;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  state: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  pull_request?: unknown;
  updated_at?: string;
  comments?: number;
  reopened?: number;
}
export interface Pull extends Issue {
  user: { login: string } | null;
  author_association: string;
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { sha: string; ref: string; repo: { full_name: string } };
  merged: boolean;
  merge_commit_sha: string | null;
  draft: boolean;
  mergeable_state?: string;
}
export interface Meta {
  default_branch: string;
  clone_url: string;
  allow_merge_commit: boolean;
  allow_squash_merge: boolean;
  allow_rebase_merge: boolean;
  owner: { login: string };
}
export interface Host {
  login(): Promise<string>;
  meta(): Promise<Meta>;
  pull(n: number): Promise<Pull>;
  issue(n: number): Promise<Issue>;
  lastReopen(n: number): Promise<{ id: number; created_at: string } | undefined>;
  handoff(expected: Issue, target: WorkTarget): Promise<WorkSnapshot>;
  pullPaths(n: number): Promise<string[]>;

  pullReview(n: number): Promise<
    PullReviews & {
      headRefOid?: string;
      baseRefName?: string;
      statusCheckRollup?: { status?: string; state?: string; conclusion?: string }[];
    }
  >;
  closeIssue(n: number): Promise<Issue>;
  comments(n: number): Promise<Comment[]>;
  assignmentEvents(n: number): Promise<AssignmentEvent[]>;
  openBounties(signal?: AbortSignal): Promise<Issue[]>;
  openConflicts(): ReturnType<typeof conflictIssues>;
  teamIssues(): Promise<Issue[]>;
  openSubmissions(): Promise<Pull[]>;
  comment(n: number, body: string): Promise<Comment>;
  merge(n: number, sha: string, method: string): Promise<{ merged: boolean; sha: string; message: string }>;
}
export function isProjectQuestion(issue: Issue, projectId: string) {
  return (
    !issue.pull_request && projectIssue(issue, projectId) && !readConflictBody(projectId, issue.body ?? '')
  );
}
export function memberPull(p: Pull, repo: string) {
  return (
    !!p.user &&
    /^[a-z\d][a-z\d-]*$/i.test(p.user.login) &&
    validWikiSegment(p.user.login) &&
    ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(p.author_association) &&
    p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
    p.base.repo.full_name.toLowerCase() === repo.toLowerCase()
  );
}
export { maintainsWiki } from '@superwiki/core';
export function makeHost(repo: string, projectId: string): Host {
  const endpoint = 'repos/' + repo;
  async function get<T>(suffix: string): Promise<T> {
    return JSON.parse(await github(repo, ['api', endpoint + suffix]));
  }
  async function list<T>(suffix: string): Promise<T[]> {
    const pages: T[][] = JSON.parse(await github(repo, ['api', '--paginate', '--slurp', endpoint + suffix]));
    return pages.flat();
  }
  async function mutate<T>(method: string, suffix: string, data: unknown): Promise<T> {
    return JSON.parse(
      await github(repo, ['api', '--method', method, endpoint + suffix, '--input', '-'], {
        input: JSON.stringify(data),
      }),
    );
  }
  async function bounties(state: string) {
    return (await list<Issue>('/issues?per_page=100&labels=bounty&state=' + state)).filter(
      (i) => hasLabel(i, 'bounty') && isProjectQuestion(i, projectId),
    );
  }
  const issueEvents = (n: number) =>
    list<{
      id: number;
      event: string;
      assignee?: { login: string } | null;
      created_at: string;
    }>('/issues/' + n + '/events?per_page=100');
  const lastReopen = async (n: number) =>
    (await issueEvents(n)).findLast((event) => event.event === 'reopened');
  return {
    lastReopen,
    login: currentLogin,
    meta: () => get<Meta>(''),
    pull: (n) => get<Pull>('/pulls/' + n),
    issue: async (n) => {
      const issue = await get<Issue>('/issues/' + n);
      if (issue.state === 'open' && isProjectQuestion(issue, projectId))
        issue.reopened = (await lastReopen(n))?.id;
      return issue;
    },
    closeIssue: (n) => mutate<Issue>('PATCH', '/issues/' + n, { state: 'closed', state_reason: 'completed' }),
    comments: (n) => list<Comment>('/issues/' + n + '/comments?per_page=100'),
    handoff: (expected, target) => handoffWork(repo, expected, target),
    pullPaths: async (n) =>
      (
        await list<{ filename: string; previous_filename?: string }>('/pulls/' + n + '/files?per_page=100')
      ).flatMap((file) =>
        file.previous_filename ? [file.filename, file.previous_filename] : [file.filename],
      ),

    pullReview: async (n) =>
      JSON.parse(
        await github(repo, [
          'pr',
          'view',
          String(n),
          '--json',
          'headRefOid,baseRefName,reviewDecision,statusCheckRollup,reviews',
        ]),
      ),
    assignmentEvents: async (n) => {
      const events = await issueEvents(n);
      const history = new Map<number, AssignmentEvent>();
      for (const { id, event, assignee, created_at } of events) {
        if ((event === 'assigned' || event === 'unassigned') && assignee?.login)
          history.set(id, { id, action: event, login: assignee.login, at: created_at });
      }
      return [...history.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
    },
    openBounties: async (signal) =>
      (await openRepositoryIssues<Issue>(repo, signal)).filter((i) => isProjectQuestion(i, projectId)),
    openConflicts: () => conflictIssues(repo, projectId, 'open'),
    teamIssues: () => bounties('all'),
    openSubmissions: () => list<Pull>('/pulls?state=open&per_page=100'),
    comment: (n, body) => mutate<Comment>('POST', '/issues/' + n + '/comments', { body }),
    merge: (n, sha, method) => mutate('PUT', '/pulls/' + n + '/merge', { sha, merge_method: method }),
  };
}
