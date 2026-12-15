import { typedArtifact, validateMeasurement } from 'arsi/contracts';
import { aggregate, findingSummarySchemaId } from '../../finding-summary.mjs';

const jsonSchema = { type: 'object' };
const metricInfo = {
  recall: [
    'ratio',
    'Unique confirmed fixes detected / eligible confirmed fixes',
  ],
  noise: [
    'findings/PR',
    'Matched unacted critiques plus duplicate matches to a historical label per PR',
  ],
  maxFindingsPerPr: ['findings', 'Maximum number of findings returned on any one replay PR'],
  overLimitPrCount: ['PRs', 'Number of replay PRs whose finding count exceeds their changed-line limit'],
  bytes: [
    'UTF-8 bytes',
    'Total UTF-8 byte length of the skill index and references',
  ],
};

export async function recordResult(
  ctx,
  candidateRef,
  startedAt,
  conditions,
  comparisonKey,
  evaluation,
  skill,
) {
  const { records, executedRunId, receipts } = evaluation;
  const summary = aggregate(records, skill.bytes);
  const put = (x) => ctx.artifacts.putJson(x);
  const typed = async (id, x) => typedArtifact(id, jsonSchema, await put(x));
  const totalsRef = await put(summary);
  const metrics = {};
  for (const [id, [unit, description]] of Object.entries(metricInfo)) {
    metrics[id] = {
      definitionRef: await put({
        id,
        description,
        unit,
        valueKind: 'scalar',
        version: 1,
        aggregation: 'three-PR cohort',
        mapping: description,
      }),
      status: 'available',
      value: { kind: 'scalar', value: summary[id] },
      source: { artifactRef: totalsRef, pointer: '/' + id },
    };
  }
  const entries = [],
    items = [];
  for (const record of records) {
    const itemId = record.key.taskId,
      attemptId = record.key.attemptId;
    const details = await typed('cc-memory.replay-case/v1', record);
    const entry = {
      id: 'replay-' + itemId,
      kind: 'native-replay',
      artifactRef: details.artifactRef,
      mediaType: 'application/json',
      sizeBytes: null,
      itemId,
      attemptId,
      access: 'private',
      integrity: 'complete',
    };
    entries.push(entry);
    items.push({
      id: itemId,
      subject: { kind: 'github-pr', id: itemId, parameters: null },
      status: 'succeeded',
      coverage: 'complete',
      comparisonKey,
      metrics: {},
      evaluation: null,
      details,
      evidenceIndexRef: await put({
        schemaVersion: 'rsi.measurement-evidence/v1',
        entries: [entry],
      }),
    });
  }
  const measurement = {
    schemaVersion: 'rsi.measurement/v1',
    ref: 'pending',
    experimentId: ctx.experimentId,
    callId: ctx.callId,
    candidateRef,
    evaluator: {
      pluginId: 'evaluator.pr-review',
      implementationDigest: conditions.implementationDigest,
    },
    startedAt,
    finishedAt: new Date().toISOString(),
    status: 'succeeded',
    coverage: 'complete',
    comparisonKey,
    metrics,
    conditions: await typed('cc-memory.replay-conditions/v1', conditions),
    provenance: await typed('cc-memory.replay-provenance/v1', {
      sdkRunId: executedRunId,
      skillDigest: skill.digest,
      cacheHit: receipts.every(receipt => receipt.cacheHit),
      cases: receipts,
      caseCount: records.length,
    }),
    itemsRef: await put({ schemaVersion: 'rsi.measurement-items/v1', items }),
    evidenceIndexRef: await put({
      schemaVersion: 'rsi.measurement-evidence/v1',
      entries,
    }),
    profile: await typed('cc-memory.replay-profile/v1', {
      kind: 'historical-review',
      sdk: 'arsi-evaluator',
    }),
    diagnosticsRef: null,
    extensions: [
      await typed('cc-memory.rule-attribution/v1', { rules: summary.rules }),
      await typed(findingSummarySchemaId, summary.findingSummary),
    ],
  };
  validateMeasurement(measurement);
  return { measurementRef: await ctx.recordMeasurement(measurement) };
}
