import { fileURLToPath } from 'node:url';
import { benchmark } from './benchmark.mjs';
import { solver } from './solver.mjs';
import { modelCall } from './accounting.mjs';

export { withAccounting } from './accounting.mjs';
export { hasReviewEvidence, loadCases, readSkill, sha256 } from './replay.mjs';
export { readReviewInput, selectReviewInput } from './review-input.mjs';
export { describeReplay } from './solver.mjs';

export const patchPath = fileURLToPath(new URL('./patch.yaml', import.meta.url));
export const evaluatorSources = [
  './index.mjs',
  './patch.yaml',
  './accounting.mjs',
  './replay.mjs',
  './review-input.mjs',
  './solver.mjs',
  './benchmark.mjs',
].map(path => new URL(path, import.meta.url));

export const inject = ['evaluator'];
export function apply(ctx) {
  ctx.evaluator.register(
    'benchmark',
    'pr-review-replay',
    (value) => value,
    (config) => benchmark(config, modelCall(config.chargeTracked)),
  );
  ctx.evaluator.register(
    'solver',
    'pr-review-skill',
    (value) => value,
    (config) => solver(config, modelCall(config.chargeTracked)),
  );
}
