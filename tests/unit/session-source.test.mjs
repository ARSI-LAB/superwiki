import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sessionEvidenceDate,
  sessionSource,
  sessionSourceLine,
} from '../../packages/core/src/session-source.ts';

const mtime = Date.parse('2026-12-15T02:00:00.000Z');
const evidence = Date.parse('2026-12-01T23:59:59.999Z');

test('来源行生成与去重使用相同的会话和线程标识，忽略时间变化并保留换行', () => {
  const session = sessionSource('demo', 'demo', evidence, mtime);
  const fork = sessionSource('child', 'parent', undefined, mtime);
  assert.equal(session.dated, '来源：Codex 会话 `demo`，会话证据更新时间 `2026-12-01T23:59:59.999Z`。');
  assert.equal(
    fork.dated,
    '来源：Codex 会话 `child`，线程 `parent`，会话文件修改时间 `2026-12-15T02:00:00.000Z`。',
  );
  const body = ['# 结论', session.dated, fork.dated, session.undated].join('\r\n');
  assert.equal(
    body.replace(sessionSourceLine, '$1。'),
    ['# 结论', session.undated, fork.undated, session.undated].join('\r\n'),
  );
});

test('成员经验只显示唯一的证据日期，跨日整合、未注明时间和文件修改时间不推断日期', () => {
  const first = sessionSource('demo', 'demo', evidence, mtime);
  const same = sessionSource('child', 'parent', evidence - 1, mtime);
  const later = sessionSource('other', 'other', evidence + 1, mtime);
  const local = sessionSource('local', 'local', undefined, mtime);
  assert.equal(sessionEvidenceDate(first.dated + '\r\n' + same.dated), '2026-12-01');
  assert.equal(sessionEvidenceDate(first.dated + '\n' + later.dated), undefined);
  assert.equal(sessionEvidenceDate(first.undated), undefined);
  assert.equal(sessionEvidenceDate(local.dated), undefined);
  assert.equal(sessionEvidenceDate(first.dated.replace('12-01', '02-30')), undefined);
  assert.equal(sessionEvidenceDate('正文引用 ' + first.dated), undefined);
});
