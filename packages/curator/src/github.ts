import {
  hasLabel,
  isSubmissionPull,
  github,
  currentLogin,
  issueTimeline,
  type IssueTimelineEvent,
} from '@superwiki/core';
import type { AssignmentEvent } from './state.js';

export interface Comment {
  id: number;
  user: { login: string };
  body: string;
  updated_at: string;
}
export interface Issue {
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
  comments(n: number): Promise<Comment[]>;
  assignmentEvents(n: number): Promise<AssignmentEvent[]>;
  timeline(n: number): Promise<IssueTimelineEvent[]>;
  createQuestion(title: string, body: string): Promise<Issue>;
  openBounties(): Promise<Issue[]>;
  otherBounties(title: string): Promise<Issue[]>;
  openSubmissions(): Promise<Pull[]>;
  assignable(): Promise<string[]>;
  comment(n: number, body: string): Promise<Comment>;
  label(n: number, label: string): Promise<unknown>;
  assign(n: number, login: string): Promise<unknown>;
  merge(n: number, sha: string, method: string): Promise<{ merged: boolean; sha: string; message: string }>;
}
export function isBounty(issue: Issue) {
  return !issue.pull_request && hasLabel(issue, 'bounty');
}
export function isSubmission(p: Pull, repo: string) {
  return isSubmissionPull(
    p,
    p.head.ref,
    p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
      p.base.repo.full_name.toLowerCase() === repo.toLowerCase(),
  );
}
export function makeHost(repo: string): Host {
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
    return (await list<Issue>('/issues?per_page=100&labels=bounty&state=' + state)).filter(isBounty);
  }
  return {
    login: currentLogin,
    meta: () => get<Meta>(''),
    pull: (n) => get<Pull>('/pulls/' + n),
    issue: (n) => get<Issue>('/issues/' + n),
    comments: (n) => list<Comment>('/issues/' + n + '/comments?per_page=100'),
    assignmentEvents: async (n) => {
      const events = await list<{
        id: number;
        event: string;
        assignee?: { login: string } | null;
        created_at: string;
      }>('/issues/' + n + '/events?per_page=100');
      const history = new Map<number, AssignmentEvent>();
      for (const { id, event, assignee, created_at } of events) {
        if ((event === 'assigned' || event === 'unassigned') && assignee?.login)
          history.set(id, { id, action: event, login: assignee.login, at: created_at });
      }
      return [...history.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
    },
    timeline: (n) => issueTimeline(repo, n),
    createQuestion: (title, body) => mutate<Issue>('POST', '/issues', { title, body, labels: ['bounty'] }),
    openBounties: () => bounties('open'),
    otherBounties: async (title) => {
      if (!title) return bounties('all');
      const recent = await get<Issue[]>(
        '/issues?labels=bounty&state=all&sort=updated&direction=desc&per_page=50',
      );
      const words = title
        .match(/[\p{L}\p{N}_-]+/gu)
        ?.filter((w) => w.length > 1)
        .slice(0, 6)
        .join(' ');
      if (!words || recent.length < 50) return recent.filter(isBounty);
      const search = JSON.parse(
        await github(repo, [
          'api',
          '--method',
          'GET',
          'search/issues',
          '-f',
          'q=repo:' + repo + ' is:issue label:bounty in:title ' + words,
          '-f',
          'per_page=50',
        ]),
      ) as { items: Issue[] };
      const issues = new Map([...recent, ...search.items].filter(isBounty).map((i) => [i.number, i]));
      return [...issues.values()];
    },
    openSubmissions: async () =>
      (await list<Pull>('/pulls?state=open&per_page=100')).filter((p) => isSubmission(p, repo)),
    assignable: async () => (await list<{ login: string }>('/assignees?per_page=100')).map((x) => x.login),
    comment: (n, body) => mutate<Comment>('POST', '/issues/' + n + '/comments', { body }),
    label: (n, label) => mutate('POST', '/issues/' + n + '/labels', { labels: [label] }),
    assign: (n, login) => mutate('POST', '/issues/' + n + '/assignees', { assignees: [login] }),
    merge: (n, sha, method) => mutate('PUT', '/pulls/' + n + '/merge', { sha, merge_method: method }),
  };
}
