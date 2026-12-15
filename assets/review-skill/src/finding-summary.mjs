export const scoringProtocol = 'historical-label-match/v3';
export const findingLimitPolicy = Object.freeze({ min: 3, max: 12, changedLinesPerFinding: 250 });

export function findingLimit(changedLines) {
  if (!Number.isSafeInteger(changedLines) || changedLines < 0)
    throw Error('Expected a nonnegative integer changed-line count');
  const { min, max, changedLinesPerFinding } = findingLimitPolicy;
  return Math.min(max, Math.max(min, Math.ceil(changedLines / changedLinesPerFinding)));
}

export const findingSummarySchemaId = 'cc-memory.finding-summary/v3';

const nonnegativeInteger = n => Number.isSafeInteger(n) && n >= 0;

function validRuleCounts(rows, findingCount) {
  return Array.isArray(rows) && rows.every(row => row && typeof row.ruleId === 'string' &&
    (row.ruleId === '' || /^[a-z][a-z0-9-]*$/.test(row.ruleId)) &&
    Number.isSafeInteger(row.count) && row.count > 0) &&
    rows.reduce((sum, row) => sum + row.count, 0) === findingCount;
}

export async function readFindingSummary(measurement, artifacts) {
  const extension = measurement.extensions?.find(item => item.schemaId === findingSummarySchemaId);
  return extension ? validateFindingSummary(await artifacts.readJson(extension.artifactRef)) : null;
}

function validateFindingSummary(summary) {
  const rows = summary?.perPr;
  if (!Array.isArray(rows) || rows.length !== 3 ||
      rows.some(row => !row || typeof row.prId !== 'string' || !row.prId ||
        !nonnegativeInteger(row.findingCount) || !nonnegativeInteger(row.changedLines) ||
        row.findingLimit !== findingLimit(row.changedLines) || !Array.isArray(row.unmatched) ||
        !validRuleCounts(row.ruleCounts, row.findingCount)) ||
      new Set(rows.map(row => row.prId)).size !== rows.length ||
      Math.max(...rows.map(row => row.findingCount)) !== summary.maxFindingsPerPr ||
      rows.filter(row => row.findingCount > row.findingLimit).length !== summary.overLimitPrCount ||
      rows.reduce((sum, row) => sum + row.unmatched.length, 0) !== summary.unmatchedCount)
    throw Error('Inconsistent per-PR finding limit summary');
  return summary;
}

export function aggregate(records, bytes) {
  let hits = 0,
    confirmed = 0,
    noise = 0;
  const rules = new Map();
  const perPr = [];
  for (const record of records) {
    const d = record.verdict.details;
    for (const key of ['confirmed', 'hits', 'noise'])
      if (!Number.isSafeInteger(d[key]) || d[key] < 0)
        throw Error('Malformed verdict counts');
    if (d.hits > d.confirmed) throw Error('Invalid hit count');
    hits += d.hits;
    confirmed += d.confirmed;
    noise += d.noise;
    const findings = JSON.parse(record.solve.finalText).findings;
    if (!Array.isArray(findings) || findings.length !== d.findingCount ||
        ![d.unacted, d.duplicates].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !Array.isArray(d.unmatched) || d.noise !== d.unacted + d.duplicates ||
        d.findingCount !== d.hits + d.noise + d.unmatched.length ||
        !validRuleCounts(d.ruleCounts, d.findingCount))
      throw Error('Inconsistent historical match or finding counts');
    if (!nonnegativeInteger(d.changedLines) || d.findingLimit !== findingLimit(d.changedLines))
      throw Error('Invalid changed-line finding limit in replay verdict');
    perPr.push({
      prId: record.key.taskId,
      findingCount: d.findingCount,
      changedLines: d.changedLines,
      findingLimit: d.findingLimit,
      ruleCounts: d.ruleCounts,
      unmatched: d.unmatched,
    });
    for (const r of d.rules) {
      const row = rules.get(r.ruleId) ?? {
        ruleId: r.ruleId,
        matchedFixes: 0,
        excessNoise: 0,
      };
      row.matchedFixes += r.matchedFixes;
      row.excessNoise += r.excessNoise;
      rules.set(r.ruleId, row);
    }
  }
  if (!confirmed || records.length !== 3)
    throw Error('Incomplete regression cohort');
  const result = {
    scoringProtocol,
    hits,
    confirmed,
    noiseCount: noise,
    recall: hits / confirmed,
    noise: noise / records.length,
    bytes,
    rules: [...rules.values()],
  };
  const maxFindingsPerPr = Math.max(...perPr.map(row => row.findingCount));
  const overLimitPrCount = perPr.filter(row => row.findingCount > row.findingLimit).length;
  const findingSummary = {
    maxFindingsPerPr,
    overLimitPrCount,
    unmatchedCount: perPr.reduce((count, row) => count + row.unmatched.length, 0),
    perPr,
  };
  return { ...result, maxFindingsPerPr, overLimitPrCount, findingSummary: validateFindingSummary(findingSummary) };
}
