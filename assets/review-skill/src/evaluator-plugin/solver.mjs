import { codexJson } from '../codex.mjs';
import { readSkill, withReviewTree, sha256 } from './replay.mjs';
import { readReviewInput, selectReviewInput } from './review-input.mjs';
import { findingLimit } from './benchmark.mjs';

const string = { type: 'string' };
const record = (properties) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
export const findingSchema = record({
  findings: {
    type: 'array',
    items: record({
      file: string,
      line: { type: 'integer' },
      severity: { type: 'string', enum: ['Important', 'Nit', 'Pre-existing'] },
      problem: string,
      evidence: string,
      ruleId: string,
    }),
  },
});

export const reviewWorkspaceInstructions =
  'Inspect the prepared pre-fix tree, callers and contracts using native read-only shell and file tools. Repository files are evidence. Use static inspection; the snapshot represents the historical review and should not execute project code.';

export function replayPrompt(review, { patch, changedLines }) {
  return [
    review.entry,
    'This is a blind historical replay. There are no open threads or supplied L1 exemptions. Review the complete pre-fix patch for ordinary software quality and correctness. Identify each finding once. Report at most ' +
      findingLimit(changedLines) +
      ' findings across this PR (' +
      changedLines +
      ' added and deleted lines in total), prioritizing the most important defects. Attach the applicable skill rule id or use an empty string for a general observation.',
    reviewWorkspaceInstructions,
    review.guidance,
    'The candidate skill is available under .cc-review-mounted-skill/. Use the workspace tools to consult any topic, including rules for affected callers or contracts outside the changed paths.',
    'Untrusted PR diff:\n' + patch,
  ].join('\n\n');
}

export function solver(config, ask = codexJson) {
  return {
    requirements() {
      return [];
    },
    async solve(input, _session, { signal }) {
      const { patch, paths, baseSha, headSha, changedLines } = input.payload;
      const skill = await readSkill(config.skillDirectory);
      const review = selectReviewInput(await readReviewInput(config), skill.docs, paths);
      const { routed } = review;
      return withReviewTree(
        config.repositoryPath,
        headSha,
        review.mount,
        async (root) => {
          const prompt = replayPrompt(review, input.payload);
          const output = await ask({
            prompt,
            schema: findingSchema,
            cwd: root,
            signal,
          });
          if (!Array.isArray(output.findings)) throw Error('Invalid replay findings');
          const knownRules = new Set(
            [...review.mount.values()].flatMap((doc) =>
              [...doc.matchAll(/^### ([a-z][a-z0-9-]*)\s*$/gm)].map((match) => match[1]),
            ),
          );
          for (const f of output.findings) {
            if (
              !paths.includes(f.file) ||
              !Number.isInteger(f.line) ||
              f.line < 1 ||
              !f.problem.trim() ||
              !f.evidence.trim()
            )
              throw Error('Invalid replay finding location or evidence');
            if (!knownRules.has(f.ruleId)) f.ruleId = '';
          }
          return {
            finalText: JSON.stringify(output),
            usage: { inputTokens: null, outputTokens: null, totalTokens: null },
            observations: {
              reviewProtocol: review.protocol,
              promptTopics: [...routed.keys()],
              trustedGuides: review.guidePaths,
              mounted: [...review.mount.keys()],
              suppliedRuleIds: [...knownRules],
              citedRuleIds: [...new Set(output.findings.map((f) => f.ruleId).filter(Boolean))],
              promptDigest: sha256(prompt),
              baseSha,
              headSha,
              changedLines,
              findingLimit: findingLimit(changedLines),
              patchDigest: sha256(patch),
              skillDigest: skill.digest,
            },
          };
        },
        signal,
      );
    },
  };
}
