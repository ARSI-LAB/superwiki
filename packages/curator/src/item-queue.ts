import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { recheckEmptyQueue, type Host } from './github.js';
import { processItem } from './process-item.js';
import { readConfig } from './config.js';
import { digest, readJson, type Kind, type Options, type Result, type Status } from './state.js';

interface QueuedItem {
  kind: Kind;
  number: number;
  version?: string;
  manual: boolean;
}

function lastActivity(result: Result) {
  return Math.max(Date.parse(result.at), Date.parse(result.assignments?.[0]?.at ?? result.at));
}

export function createItemQueue(
  repo: string,
  dir: { items: string; config: string },
  opts: Options,
  host: Host,
  wake: () => void,
) {
  const queue = new Map<string, QueuedItem>();
  const observed = new Map<string, { version: string; at: number }>();
  const terminal = new Set<number>();

  function enqueue(kind: Kind, number: number, version?: string) {
    const key = kind + ':' + number;
    const last = observed.get(key);
    // Periodically reconcile even equal versions: GitHub timestamps can have second precision.
    if (version && last?.version === version && Date.now() - last.at < 10 * 60_000) return;
    const previous = queue.get(key);
    queue.set(key, {
      kind,
      number,
      version: version ?? previous?.version,
      manual: previous?.manual ?? false,
    });
    wake();
  }

  async function scanSubmissions() {
    const [prs, journals] = await Promise.all([host.openSubmissions(), readdir(dir.items)]);
    const open = new Set(prs.map((p) => p.number));
    for (const p of prs) {
      terminal.delete(p.number);
      enqueue(
        'submission',
        p.number,
        digest([p.head.sha, p.base.sha, p.base.ref, p.updated_at, p.draft, p.labels, p.assignees]),
      );
    }
    // Tracked submissions can close or merge outside the open feed, including manual reviews.
    for (const file of journals) {
      const match = /^submission-(\d+)\.json$/.exec(file);
      if (!match) continue;
      const number = Number(match[1]);
      if (terminal.has(number) || open.has(number)) continue;
      const journal = await readJson<{ result?: Result; archive?: unknown }>(join(dir.items, file));
      if (journal?.result && ['merged', 'closed'].includes(journal.result.status)) terminal.add(number);
      else if (journal?.archive || journal?.result) {
        observed.delete('submission:' + number);
        enqueue('submission', number);
      }
    }
  }

  async function scan(kind: Kind, manual: boolean, starting: boolean, signal: AbortSignal) {
    if (manual || starting)
      for (const key of observed.keys()) if (key.startsWith(kind + ':')) observed.delete(key);
    if (kind === 'submission') await scanSubmissions();
    else {
      const read = () => host.openBounties(signal);
      const bounties = manual && !opts.once ? await recheckEmptyQueue(read, signal) : await read();
      for (const b of bounties) {
        enqueue(
          'bounty',
          b.number,
          digest([b.updated_at, b.comments, b.labels, b.title, b.body, b.assignees]),
        );
      }
    }
    if (manual) for (const item of queue.values()) if (item.kind === kind) item.manual = true;
  }

  async function drain(status: Status, stopped: () => boolean) {
    const errors: { kind: Kind; message: string }[] = [];
    const history = (status.history ??= {});
    while (!stopped() && queue.size) {
      const [key, item] = queue.entries().next().value!;
      queue.delete(key);
      const { kind, number, version } = item;
      try {
        if (!item.manual && !(await readConfig(dir.config)).tasks[kind].enabled) continue;
        (history[kind] ??= {}).lastRun = new Date().toISOString();
        const result = await processItem(repo, kind, number, { ...opts, host });
        if (version && result.status !== 'changed') observed.set(key, { version, at: Date.now() });
        if (kind === 'submission') {
          if (['merged', 'closed'].includes(result.status)) terminal.add(number);
          else terminal.delete(number);
        }
        if (!['skipped', 'changed', 'draft'].includes(result.status)) {
          status.recent = [result, ...status.recent.filter((r) => r.kind !== kind || r.number !== number)]
            .sort((a, b) => lastActivity(b) - lastActivity(a))
            .slice(0, 60);
        }
      } catch (error) {
        errors.push({ kind, message: kind + ' #' + number + ': ' + (error as Error).message });
      }
    }
    return errors;
  }

  return {
    scan,
    drain,
    get pending() {
      return queue.size > 0;
    },
  };
}
