import test from 'node:test';
import assert from 'node:assert/strict';
import { rankPassages, resolveAnswer } from '../../apps/desktop/src/main/knowledge-passages.ts';

test('问题正文和上一轮问题共同决定排序，返回最多八个非空片段', () => {
  const article = (path, body) => ({ path, title: '', body });
  const entries = [
    article('empty', ''),
    article('a', 'wiki'),
    article('b', 'wiki git'),
    article('c', 'git'),
    article('d', 'x'.repeat(20_000)),
  ];
  const passages = rankPassages(entries, 'WIKI', 'git');
  assert.equal(passages.length, 8);
  assert.deepEqual(
    passages.slice(0, 3).map((p) => p.path),
    ['b', 'a', 'c'],
  );
  assert.ok(passages.every((p) => p.text.length > 0 && p.text.length <= 2000));
});

test('片段编号从 1 开始，同一文章的多个引用只展示一次', () => {
  const source = (path) => ({ path, title: path, url: 'https://example.invalid/' + path });
  const a = source('a'),
    b = source('b');
  assert.deepEqual(resolveAnswer({ answer: '  答复 ', sources: [3, 2, 2] }, [a, b, b]), {
    answer: '答复',
    sources: [b],
    checked: [a, b],
  });
  assert.deepEqual(resolveAnswer({ answer: ' ', sources: [] }, [a, a, b]), {
    answer: '',
    sources: [],
    checked: [a, b],
  });
});

test('拒绝编号越界、缺少引用或形状错误的模型输出', () => {
  const source = { path: 'a', title: 'A', url: 'https://example.invalid/a' };
  for (const value of [
    null,
    {},
    { answer: '', sources: [1] },
    ...[[], [0], [2], ['1'], [1.2]].map((sources) => ({ answer: '答复', sources })),
  ]) {
    assert.throws(() => resolveAnswer(value, [source]), /引用无法核对/);
  }
});
