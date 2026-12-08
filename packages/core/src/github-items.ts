import { github } from './adapters.js';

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
