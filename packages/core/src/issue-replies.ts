import { github } from './adapters.js';
import { parseCuratorReceipt } from './curator-receipt.js';

interface IssueTimelineEvent {
  event: string;
  id?: number;
  actor?: { login: string } | null;
  label?: { name: string } | null;
  created_at?: string;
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

// Queue membership always comes from the current fields. Only a team claim
// permits release. A direct assignment, including a single label+owner PATCH,
// must not turn a personal decision into an open team task.
export function humanStep(events: IssueTimelineEvent[], login: string) {
  const member = login.toLowerCase();
  const owners = new Set<string>();
  let start: IssueTimelineEvent | undefined;
  const claimed = new Set<string>();
  let replied = false;
  for (const [index, event] of events.entries()) {
    if (event.label?.name.toLowerCase() === 'needs-human' && ['labeled', 'unlabeled'].includes(event.event)) {
      start = event.event === 'labeled' ? event : undefined;
      claimed.clear();
      replied = false;
    }
    const owner = event.assignee?.login.toLowerCase();
    if (owner && (event.event === 'assigned' || event.event === 'unassigned')) {
      if (owner === member) replied = false;
      if (event.event === 'unassigned') {
        owners.delete(owner);
        // A single PATCH can add the recipient just before a second boundary
        // and remove the claimant just after it. A later assignment following
        // a release must not inherit the previous claim.
        if (claimed.delete(owner)) {
          const actor = event.actor?.login.toLowerCase() ?? owner;
          const previous = events[index - 1];
          const removedSelfNextSecond =
            event.actor?.login.toLowerCase() === owner &&
            Date.parse(event.created_at ?? '') - Date.parse(previous?.created_at ?? '') === 1000;
          const recipient = [previous, events[index + 1]]
            .find(
              (other) =>
                other?.event === 'assigned' &&
                other.assignee?.login.toLowerCase() !== owner &&
                other.actor?.login.toLowerCase() === actor &&
                (other.created_at === event.created_at || (other === previous && removedSelfNextSecond)),
            )
            ?.assignee?.login.toLowerCase();
          if (recipient) claimed.add(recipient);
        }
      } else {
        if (
          start &&
          !owners.size &&
          event.actor?.login.toLowerCase() === owner &&
          (!start.created_at || start.created_at !== event.created_at)
        )
          claimed.add(owner);
        owners.add(owner);
      }
    }
    if (
      start &&
      owners.has(member) &&
      event.event === 'commented' &&
      event.user?.login.toLowerCase() === member &&
      event.body?.trim() &&
      !parseCuratorReceipt(event.body) &&
      !/<!-- superwiki:member-(?:reply|handoff) [a-f0-9]{64} -->$/.test(event.body.trimEnd())
    )
      replied = true;
  }
  return { transferable: claimed.has(member) && owners.has(member), replied };
}
