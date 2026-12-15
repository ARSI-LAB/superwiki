import test from 'node:test';
import assert from 'node:assert/strict';
import { selectReviewInput } from '../../assets/review-skill/src/evaluator-plugin/index.mjs';
import { reviewProtocol } from '../../assets/review-skill/src/review-layout.mjs';
import { aggregate, findingSummarySchemaId } from '../../assets/review-skill/src/finding-summary.mjs';
import { findingSummary } from '../../assets/review-skill/scripts/finding-report.mjs';

test('检视回放可补读路由外的候选 Skill 主题', () => {
  const entry = '# 团队检视';
  const topic = 'references/storage.md';
  const docs = new Map([
    ['SKILL.md', entry],
    [topic, '### checkpoint'],
  ]);
  const input = {
    protocol: reviewProtocol,
    context: {
      incumbentIndex: entry,
      documents: { 'AGENTS.md': '项目约定' },
      routes: [{ paths: ['storage/'], topics: ['storage'], documents: [] }],
    },
  };
  const review = selectReviewInput(input, docs, ['api/client.ts']);
  assert.equal(review.routed.has(topic), false);
  assert.equal(review.mount.get(topic), '### checkpoint');
});

test('评测与报告共用每个 PR 的检视上限，拒绝不一致的统计', async () => {
  const records = [
    [1, 3],
    [751, 4],
    [5000, 12],
  ].map(([changedLines, findingLimit], i) => ({
    key: { taskId: String(i + 1) },
    solve: { finalText: '{"findings":[]}' },
    verdict: {
      details: {
        confirmed: 1,
        hits: 0,
        noise: 0,
        unacted: 0,
        duplicates: 0,
        findingCount: 0,
        ruleCounts: [],
        rules: [],
        unmatched: [],
        changedLines,
        findingLimit,
      },
    },
  }));
  const summary = aggregate(records, 100).findingSummary;
  const report = (schemaId) =>
    findingSummary('ref', {
      facts: { read: async () => ({ extensions: [{ schemaId, artifactRef: 'summary' }] }) },
      artifacts: { readJson: async () => summary },
    });
  assert.equal(await report(findingSummarySchemaId), summary);
  assert.equal(await report('cc-memory.finding-summary/v2'), null);
  summary.perPr[1].findingLimit = 3;
  await assert.rejects(report(findingSummarySchemaId), /Inconsistent per-PR/);
});
