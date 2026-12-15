import type { ActivitySnapshot, ActivitySource } from '../shared';

export type ActivityItem = ActivitySnapshot['items'][number];
export type ActivityView = 'tasks' | 'teamTasks' | 'submissions' | 'bounties';
export const taskKinds = ['全部', 'Issue', 'PR'] as const;
export type TaskKind = (typeof taskKinds)[number];
export const bountyFilters = { all: '全部', authored: '我发起的', assigned: '分派给我' };
type BountyFilter = keyof typeof bountyFilters;

export function activityRoute({ pathname, searchParams }: URL) {
  const raw = pathname === '/bounties' ? searchParams.get('filter') : null;
  const filter: BountyFilter = raw === 'assigned' || raw === 'authored' ? raw : 'all';
  const source: ActivitySource = pathname === '/bounties' && filter === 'all' ? 'bounties' : 'personal';
  const number = Number(searchParams.get('item'));
  const linkedItem = Number.isSafeInteger(number) && number > 0 ? number : null;
  return { filter, source, linkedItem };
}

export function activityItems(
  activity: ActivitySnapshot | null,
  view: ActivityView,
  kind: TaskKind,
  filter: BountyFilter,
  openAssigned: boolean,
) {
  const items = view === 'teamTasks' ? activity?.teamTasks : activity?.items;
  return (items ?? []).filter((item) => {
    switch (view) {
      case 'tasks':
      case 'teamTasks':
        if (view === 'tasks' && !item.myAction) return false;
        return kind === '全部' || (item.kind === 'submission' ? 'PR' : 'Issue') === kind;
      case 'submissions':
        // Local submission receipts may be the only record when GitHub is offline.
        return item.kind !== 'bounty' && item.authoredByMe !== false;
      case 'bounties':
        if (item.kind !== 'bounty') return false;
        if (filter === 'assigned') return item.assignedToMe && (!openAssigned || item.state !== 'closed');
        return filter === 'all' || item.authoredByMe;
    }
  });
}

export function searchActivities(items: ActivityItem[], query: string) {
  const term = query.trim().toLocaleLowerCase();
  if (!term) return items;
  return items.filter((item) =>
    [item.title, item.body, item.recentReply, item.curatorReply, '#' + item.number].some((text) =>
      text?.toLocaleLowerCase().includes(term),
    ),
  );
}

export function selectedActivity(items: ActivityItem[], selected: number | null, linked?: ActivityItem) {
  if (!selected) return;
  const listed = items.find((item) => item.number === selected);
  if (linked?.number === selected && (!listed || (linked.updatedAt ?? '') > (listed.updatedAt ?? '')))
    return linked;
  return listed;
}

export function githubListPath(
  projectId: string,
  view: 'submissions' | 'bounties',
  filter: BountyFilter,
  openAssigned: boolean,
  query: string,
) {
  const project = 'label:project:' + projectId;
  if (view === 'submissions') return '/pulls?q=' + encodeURIComponent('is:pr ' + project + ' author:@me');
  const terms = ['is:issue', project, 'label:bounty'];
  if (filter === 'authored') terms.push('author:@me');
  if (filter === 'assigned') {
    terms.push('assignee:@me');
    if (openAssigned) terms.push('is:open');
  }
  if (query.trim()) terms.push(query.trim());
  return '/issues?q=' + encodeURIComponent(terms.join(' '));
}
