import { github, currentLogin } from '@superwiki/core';
import type { AssignmentEvent, Kind } from './state.js';

export interface Comment {
  id: number;
  user: { login: string };
  body: string;
  updated_at: string;
}
export interface ReviewFeedback {
  source: string;
  author: string;
  body: string;
  at?: string;
  path?: string;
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
  reviewFeedback?(n: number): Promise<ReviewFeedback[]>;
  isCollaborator?(login: string): Promise<boolean>;
  /** Compatibility with injected hosts that predate read-only collaborator feedback. */
  canMaintain?(login: string): Promise<boolean>;
  assignmentEvents(n: number): Promise<AssignmentEvent[]>;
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
  return !issue.pull_request && issue.labels.some((x) => x.name.toLowerCase() === 'bounty');
}
export function isSubmission(p: Pull, repo: string) {
  return (
    p.labels.some(label => label.name.toLowerCase() === 'superwiki-submission') &&
    p.head.repo?.full_name.toLowerCase() === repo.toLowerCase() &&
    /^submissions\/[A-Za-z\d-]+\/[A-Za-z\d][\w.-]{0,127}$/.test(p.head.ref) &&
    p.base.repo.full_name.toLowerCase() === repo.toLowerCase()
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
    reviewFeedback: async (n) => {
      type Review = { id: number; user: { login: string } | null; body: string | null; state?: string;
        path?: string; submitted_at?: string; updated_at?: string };
      const [reviews, inline] = await Promise.all([
        list<Review>('/pulls/' + n + '/reviews?per_page=100'),
        list<Review>('/pulls/' + n + '/comments?per_page=100'),
      ]);
      const url = 'https://github.com/' + repo + '/pull/' + n;
      const entries = (items: Review[], fragment: string) => items.flatMap(item =>
        item.user && item.body?.trim() && !['DISMISSED', 'PENDING'].includes(item.state ?? '')
          ? [{ source: url + fragment + item.id, author: item.user.login, body: item.body, path: item.path,
              at: item.updated_at ?? item.submitted_at }]
          : []);
      return [...entries(reviews, '#pullrequestreview-'), ...entries(inline, '#discussion_r')];
    },
    isCollaborator: async login => {
      try {
        await github(repo, ['api', '--silent', endpoint + '/collaborators/' + encodeURIComponent(login)]);
        return true;
      } catch (error) {
        if (/\bHTTP 404\b/.test(String(error))) return false;
        throw error;
      }
    },
    assignmentEvents: async (n) => {
      const events = await list<{
        id: number; event: string; assignee?: { login: string } | null; created_at: string;
      }>('/issues/' + n + '/events?per_page=100');
      const history = new Map<number, AssignmentEvent>();
      for (const { id, event, assignee, created_at } of events) {
        if ((event === 'assigned' || event === 'unassigned') && assignee?.login)
          history.set(id, { id, action: event, login: assignee.login, at: created_at });
      }
      return [...history.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id);
    },
    openBounties: () => bounties('open'),
    otherBounties: async (title) => {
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
export interface Receipt {
  v: 1;
  kind: Kind;
  status: string;
  input: string;
  entryPath?: string;
  entryUrl?: string;
}
export function readReceipt(c: Comment, actor: string): Receipt | undefined {
  if (c.user.login.toLowerCase() !== actor.toLowerCase()) return;
  const match = /\n?<!-- superwiki:curator (\{[^\n]+\}) -->\s*$/.exec(c.body);
  if (!match?.[1]) return;
  try {
    const value = JSON.parse(match[1]) as Receipt;
    if (
      value.v === 1 &&
      typeof value.status === 'string' &&
      (value.kind === 'bounty'
        ? ['answered', 'assigned', 'related', 'reviewed', 'maintainer', 'clarification'].includes(
            value.status,
          )
        : value.kind === 'submission' && ['review', 'merged'].includes(value.status)) &&
      /^[a-f0-9]{64}$/.test(value.input)
    )
      return value;
  } catch {
    /* An ordinary member reply can contain a quoted marker. */
  }
}
export function withReceipt(summary: string, receipt: Receipt) {
  return summary.trim() + '\n\n<!-- superwiki:curator ' + JSON.stringify(receipt) + ' -->';
}
