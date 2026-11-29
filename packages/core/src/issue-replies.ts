import { github } from './adapters.js';
import { parseCuratorReceipt } from './curator-receipt.js';

export interface IssueTimelineEvent {
  event: string;
  id?: number;
  assignee?: { login: string } | null;
  user?: { login: string } | null;
  body?: string;
}

// GitHub timeline order distinguishes a reply and a reassignment in the same second.
export function assignmentReplies(events: IssueTimelineEvent[]) {
  const assigned = new Map<string, { id?: number; replied: boolean }>();
  for (const event of events) {
    const owner = event.assignee?.login.toLowerCase();
    if (owner && (event.event === 'assigned' || event.event === 'unassigned')) {
      if (event.event === 'assigned') assigned.set(owner, { id: event.id, replied: false });
      else assigned.delete(owner);
    }
    const author = event.user?.login.toLowerCase();
    const assignment = author && assigned.get(author);
    if (assignment && event.event === 'commented' && !parseCuratorReceipt(event.body ?? ''))
      assignment.replied = true;
  }
  return assigned;
}

export async function issueTimeline(
  repo: string,
  number: number,
  signal?: AbortSignal,
): Promise<IssueTimelineEvent[]> {
  const pages = await github(
    repo,
    ['api', '--paginate', '--slurp', 'repos/' + repo + '/issues/' + number + '/timeline?per_page=100'],
    { signal },
  );
  return (JSON.parse(pages) as IssueTimelineEvent[][]).flat();
}
