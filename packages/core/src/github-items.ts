import { github } from './adapters.js';
import type { WorkItem } from './work-items.js';

export async function openRepositoryIssues<T extends WorkItem & { pull_request?: unknown }>(
  repo: string,
  signal?: AbortSignal,
) {
  // Apply project and owner filters to the repository feed so recent label and
  // assignment changes do not have to appear in separate server-side indexes.
  const pages: T[][] = JSON.parse(
    await github(
      repo,
      [
        'api',
        '--paginate',
        '--slurp',
        'repos/' + repo + '/issues?per_page=100&state=open',
        '-H',
        'Cache-Control: no-cache',
      ],
      { signal },
    ),
  );
  return pages.flat().filter((item) => !item.pull_request && item.state.toLowerCase() === 'open');
}

export async function ensureHumanLabel(repo: string) {
  const existing: { name: string }[] = JSON.parse(
    await github(repo, ['label', 'list', '--search', 'needs-human', '--json', 'name']),
  );
  if (existing.some((label) => label.name.toLowerCase() === 'needs-human')) return;
  await github(repo, [
    'label',
    'create',
    'needs-human',
    '--color',
    'C07923',
    '--description',
    '需要人工处理，完成后移除',
    '--force',
  ]);
}

interface LabelledItem {
  labels: { name: string }[];
}

export function hasLabel(item: LabelledItem, label: string) {
  return item.labels.some(({ name }) => name.toLowerCase() === label.toLowerCase());
}
