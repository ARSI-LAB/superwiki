import { isDeepStrictEqual } from 'node:util';
import { workRoute } from '@superwiki/core';
import { memberPull, type Host, type Pull } from './github.js';

export interface RevisionTask {
  head: string;
  owners: string[];
  amend: boolean;
}

type ManualReview = { next: 'manual'; reason: string };
type SubmissionRoute =
  | ManualReview
  | { next: 'human' }
  | { next: 'assign-author'; author: string }
  | { next: 'assistant'; owners: string[]; amend: boolean; sameTask: boolean }
  | { next: 'inspect' };

// Called only for open, non-draft submissions whose project and review head have been verified.
export function submissionRoute(
  pr: Pull,
  repo: string,
  projectId: string,
  review: {
    needsChanges: boolean;
    revised: boolean;
    escalated: boolean;
    revision?: RevisionTask;
  },
): SubmissionRoute {
  const { needsChanges, revised, escalated, revision } = review;
  const { owners, human, queue } = workRoute(pr);
  const author = pr.user?.login?.toLowerCase();
  const decision = pr.head.ref.startsWith('decisions/' + projectId + '/');
  const newVersion = revised || (revision?.amend && revision.head !== pr.head.sha);
  if (newVersion && (!human || (owners.length === 1 && owners[0] === author)))
    return { next: 'manual', reason: '改稿已提交，请重新审阅当前版本。' };

  const amend = !!(
    needsChanges &&
    author &&
    !decision &&
    ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association)
  );
  const sameTask =
    !!revision &&
    revision.head === pr.head.sha &&
    revision.amend === amend &&
    isDeepStrictEqual(revision.owners, owners);
  if (amend && author) {
    if (human && (owners.includes(author) || escalated)) return { next: 'human' };
    // A recheck can delegate investigation to another assistant without returning the task to the author.
    if (human || !owners.length || (!owners.includes(author) && !sameTask))
      return { next: 'assign-author', author };
  }
  if (human) return { next: 'human' };
  if (queue === 'assistant') return { next: 'assistant', owners, amend, sameTask };
  if (decision || !memberPull(pr, repo))
    return { next: 'manual', reason: '请审阅并手动合并此知识变更，或关闭 PR。' };
  return { next: 'inspect' };
}

type Review = Awaited<ReturnType<Host['pullReview']>>;

export function checksPending(review: Review) {
  return (review.statusCheckRollup ?? []).some((check) =>
    check.status ? check.status !== 'COMPLETED' : ['PENDING', 'EXPECTED'].includes(check.state ?? ''),
  );
}

export function mergeReadiness(
  review: Review,
  needsChanges: boolean,
  mergeableState?: string,
): ManualReview | { next: 'wait' } | { next: 'ready' } {
  if (review.reviewDecision === 'REVIEW_REQUIRED' || needsChanges)
    return { next: 'manual', reason: '请完成 GitHub 要求的审阅。' };
  if (checksPending(review)) return { next: 'wait' };
  if (
    review.statusCheckRollup?.some((c) =>
      ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(
        c.conclusion ?? c.state ?? '',
      ),
    )
  )
    return { next: 'manual', reason: '自动检查未通过，请核对失败项。' };
  if (['dirty', 'blocked', 'unstable', 'behind'].includes(mergeableState ?? ''))
    return {
      next: 'manual',
      reason: 'GitHub 合并状态为 ' + mergeableState + '，请检查冲突、审批和分支保护。',
    };
  return { next: 'ready' };
}
