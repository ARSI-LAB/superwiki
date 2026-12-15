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
    const prs = await host.openSubmissions();
    for (const p of prs) {
      if (terminal.delete(p.number)) observed.delete('submission:' + p.number);
      enqueue(
        'submission',
        p.number,
        digest([p.head.sha, p.base.sha, p.base.ref, p.updated_at, p.draft, p.labels, p.assignees]),
      );
    }
    return prs;
  }

  // Tracked issues and submissions may be closed outside the open feed.
  async function reconcileMissing(kind: Kind, open: Set<number>) {
    for (const file of await readdir(dir.items)) {
      const match = /^(submission|bounty)-(\d+)\.json$/.exec(file);
      if (!match || match[1] !== kind) continue;
      const number = Number(match[2]);
      if (terminal.has(number) || open.has(number)) continue;
      const journal = await readJson<{ result?: Result; archive?: unknown; resolution?: unknown }>(
        join(dir.items, file),
      );
      if (journal?.result && ['merged', 'closed'].includes(journal.result.status)) terminal.add(number);
      else if (journal?.archive || journal?.result || journal?.resolution) {
        observed.delete(kind + ':' + number);
        enqueue(kind, number);
      }
    }
  }

  async function scan(kind: Kind, manual: boolean, starting: boolean, signal: AbortSignal) {
    if (manual || starting)
      for (const key of observed.keys()) if (key.startsWith(kind + ':')) observed.delete(key);
    if (kind === 'submission') {
      const prs = await scanSubmissions();
      await reconcileMissing(kind, new Set(prs.map((p) => p.number)));
    } else {
      const read = () => host.openBounties(signal);
      const bounties = manual && !opts.once ? await recheckEmptyQueue(read, signal) : await read();
      for (const b of bounties) {
        if (terminal.delete(b.number)) observed.delete('bounty:' + b.number);
        enqueue(
          'bounty',
          b.number,
          digest([b.updated_at, b.comments, b.labels, b.title, b.body, b.assignees]),
        );
      }
      await reconcileMissing(kind, new Set(bounties.map((b) => b.number)));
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
        if (['merged', 'closed'].includes(result.status)) terminal.add(number);
        else terminal.delete(number);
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
