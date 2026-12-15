import { join } from 'node:path';
import { dream } from './dreaming.js';
import { reviewExperienceConflicts } from './experience-conflicts.js';
import { makeHost } from './github.js';
import { createItemQueue } from './item-queue.js';
import { generateReviewSkill, reviewSkillStatus } from './review-skill.js';
import type { ScanPlan } from './schedule.js';
import { readJson, type Options, type paths, type Status, type Task } from './state.js';

// Keep the queue's observations and the conflict deadline across scans of the same worker.
export function createCuratorScanner(
  repo: string,
  dir: ReturnType<typeof paths>,
  opts: Options,
  wake: () => void,
) {
  const team = { repo, projectId: opts.projectId };
  const host = makeHost(repo, opts.projectId);
  const items = createItemQueue(repo, dir, opts, host, wake);
  let nextConflictCheck = 0;

  return async function scan(status: Status, plan: ScanPlan, signal: AbortSignal) {
    const errors: string[] = [];
    const failed = new Set<Task>();
    const attempted: Task[] = [];
    for (const kind of plan.due) {
      if (signal.aborted) break;
      attempted.push(kind);
      const manual = plan.requested.has(kind);
      const row = (plan.history[kind] ??= {});
      row.lastRun = new Date().toISOString();
      if (manual) row.lastManual = status.lastManualAt;
      try {
        if (kind === 'dreaming') {
          status.dreaming = await dream(repo, opts.projectId, dir.root, host, manual);
        } else if (kind === 'reviewSkill') {
          const review = await reviewSkillStatus(team);
          if (review.job?.phase !== 'running' && review.job?.phase !== 'publishing') {
            await generateReviewSkill(team, opts.stateDir, manual);
          }
        } else {
          await items.scan(kind, manual, plan.starting.has(kind), signal);
        }
      } catch (error) {
        const failure = error as Error;
        failed.add(kind);
        if (
          signal.aborted &&
          (failure.name === 'AbortError' || (failure.cause as Error)?.name === 'AbortError')
        )
          break;
        errors.push(failure.message);
      }
    }
    const hadItems = items.pending;
    const itemErrors = await items.drain(status, () => signal.aborted);
    const pendingConflicts = (await readJson<{ open?: boolean }>(join(dir.root, 'experience-conflicts.json')))
      ?.open;
    const checkConflicts =
      attempted.includes('dreaming') ||
      (pendingConflicts && (hadItems || (!opts.once && plan.started >= nextConflictCheck))) ||
      attempted.includes('submission');
    if (!signal.aborted && checkConflicts) {
      nextConflictCheck = Date.now() + 60_000;
      try {
        const results = await reviewExperienceConflicts(repo, { ...opts, signal });
        for (const result of results)
          if (result.status === 'failed') {
            failed.add('submission');
            errors.push(result.url + ' ' + result.error);
          }
      } catch (error) {
        failed.add('submission');
        errors.push((error as Error).message);
      }
    }
    for (const error of itemErrors) {
      failed.add(error.kind);
      errors.push(error.message);
    }

    return {
      attempted,
      failed,
      errors,
      stopped: signal.aborted,
      pending: items.pending,
      conflictDeadline: pendingConflicts ? nextConflictCheck : Infinity,
    };
  };
}
