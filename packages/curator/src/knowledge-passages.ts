import type { KnowledgeSource } from '@superwiki/core';

export interface KnowledgeAnswer {
  answer: string;
  sources: KnowledgeSource[];
  checked: KnowledgeSource[];
}

interface Article {
  path: string;
  title: string;
  body: string;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function terms(query: string) {
  const words = Array.from(segmenter.segment(query.toLowerCase()));
  return [...new Set(words.filter((word) => word.isWordLike).map((word) => word.segment))];
}

export function rankPassages(entries: Article[], question: string, previousQuestion = '') {
  const current = terms(question);
  const previous = terms(previousQuestion);
  function score(value: string) {
    const text = value.toLowerCase();
    return (
      current.reduce((sum, term) => sum + (text.includes(term) ? term.length : 0), 0) +
      previous.filter((term) => text.includes(term)).length * 0.25
    );
  }
  return entries
    .flatMap((entry) => {
      const weight = score(entry.title + ' ' + entry.path);
      const chunks = [];
      for (let offset = 0; offset < entry.body.length; offset += 1800) {
        const text = entry.body.slice(offset, offset + 2000);
        chunks.push({ path: entry.path, title: entry.title, text, score: weight + score(text) });
      }
      return chunks;
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(/^members\/[^/]+\/inbox\//i.test(a.path)) - Number(/^members\/[^/]+\/inbox\//i.test(b.path)),
    )
    .slice(0, 8);
}

export function resolveAnswer(result: unknown, sources: KnowledgeSource[]): KnowledgeAnswer {
  const checked = [...new Map(sources.map((source) => [source.path, source])).values()];
  if (
    result &&
    typeof result === 'object' &&
    'answer' in result &&
    typeof result.answer === 'string' &&
    'sources' in result &&
    Array.isArray(result.sources)
  ) {
    const answer = result.answer.trim();
    if (!answer && !result.sources.length) return { answer, sources: [], checked };
    const ids: unknown[] = result.sources;
    if (
      answer &&
      ids.length &&
      ids.every(
        (id): id is number =>
          typeof id === 'number' && Number.isInteger(id) && id >= 1 && id <= sources.length,
      )
    ) {
      const cited = new Set(ids.map((id) => sources[id - 1].path));
      return { answer, sources: checked.filter((source) => cited.has(source.path)), checked };
    }
  }
  throw Error('模型返回的回答或引用无法核对，请重试。');
}
