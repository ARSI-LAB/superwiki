export interface CuratorReceipt {
  v: 1;
  kind: 'bounty' | 'submission';
  status: string;
  input: string;
  entryPath?: string;
  entryUrl?: string;
}

const statuses = {
  bounty: [
    'unassigned',
    'answered',
    'assigned',
    'related',
    'reviewed',
    'review',
    'maintainer',
    'unclaimed',
    'clarification',
  ],
  submission: ['review', 'merged'],
};

export function parseCuratorReceipt(body: string): { receipt: CuratorReceipt; summary: string } | undefined {
  const match = /(?:^|\n)<!-- superwiki:curator (\{[^\n]+\}) -->\s*$/.exec(body);
  if (!match) return;
  try {
    const receipt: CuratorReceipt = JSON.parse(match[1]!);
    if (
      receipt.v === 1 &&
      (receipt.kind === 'bounty' || receipt.kind === 'submission') &&
      statuses[receipt.kind].includes(receipt.status) &&
      typeof receipt.input === 'string' &&
      /^[a-f0-9]{64}$/.test(receipt.input) &&
      (receipt.entryPath === undefined || typeof receipt.entryPath === 'string') &&
      (receipt.entryUrl === undefined || typeof receipt.entryUrl === 'string')
    )
      return { receipt, summary: body.slice(0, match.index).trim() };
  } catch {
    /* A member may quote or discuss the marker format. */
  }
}

export function withCuratorReceipt(summary: string, receipt: CuratorReceipt) {
  return summary.trim() + '\n\n<!-- superwiki:curator ' + JSON.stringify(receipt) + ' -->';
}
