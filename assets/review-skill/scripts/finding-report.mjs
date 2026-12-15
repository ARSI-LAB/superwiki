import { redact } from '../src/ingest/common.mjs';
import { findingLimitPolicy, readFindingSummary } from '../src/finding-summary.mjs';

export async function findingSummary(measurementRef, { facts, artifacts }) {
  return readFindingSummary(await facts.read('measurements', measurementRef), artifacts);
}

export function findingLimitSection(summary) {
  const { min, max, changedLinesPerFinding } = findingLimitPolicy;
  return [
    '## Finding limits by replay PR', '',
    'The cap is one finding per ' + changedLinesPerFinding + ' changed text lines, rounded up, with a minimum of ' + min + ' and a maximum of ' + max + '.', '',
    '| PR | Added + deleted lines | Findings | Limit |',
    '| --- | ---: | ---: | ---: |',
    ...summary.perPr.map(row => '| #' + row.prId + ' | ' + row.changedLines + ' | ' + row.findingCount + ' | ' + row.findingLimit + ' |'),
  ].join('\n');
}

// Keep model-authored prose literal in GitHub Markdown, including mentions,
// links and headings, and remove machine-local or credential-shaped text.
function literal(value) {
  return redact(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

export function unmatchedSection(summary, repository) {
  if (!summary) throw Error('Re-evaluate this selection under the objective noise rubric before publishing.');
  const lines = ['## Findings unmatched by historical review', '',
    summary.unmatchedCount + (summary.unmatchedCount === 1 ? ' finding' : ' findings') +
    ' had no historical label match. These findings are available for maintainer review and contribute zero to the noise score.'];
  for (const {prId, unmatched} of summary.perPr) {
    if (!unmatched.length) continue;
    lines.push('', '[' + repository + '#' + prId + '](https://github.com/' + repository + '/pull/' + prId + ') (' + unmatched.length + ')', '');
    for (const row of unmatched) lines.push('    ' + literal(row.file) + ':' + row.line + '  ' + literal(row.summary));
  }
  return lines.join('\n');
}
