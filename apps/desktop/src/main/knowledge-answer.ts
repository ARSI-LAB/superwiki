import { answerKnowledgeQuestion } from '@superwiki/curator';
import { listKnowledge } from '@superwiki/core';
import type { KnowledgeAnswer } from '../shared.js';

import { rankPassages, resolveAnswer } from './knowledge-passages.js';

export async function askKnowledge(
  dir: string,
  question: string,
  context: { question: string; answer: string }[] = [],
): Promise<KnowledgeAnswer> {
  if (typeof question !== 'string' || !question.trim() || question.length > 2000)
    throw Error('请输入 1 到 2000 字的问题。');
  const { entries, snapshot } = await listKnowledge(dir);
  const recent = context
    .slice(-4)
    .map((turn) => ({ question: turn.question.slice(0, 2000), answer: turn.answer.slice(0, 2000) }));
  const passages = rankPassages(entries, question, recent.at(-1)?.question);
  const sources = passages.map((p) => ({
    title: p.title,
    path: p.path,
    url:
      'https://github.com/' +
      snapshot.repo +
      '/blob/' +
      snapshot.commit +
      '/wiki/' +
      p.path.split('/').map(encodeURIComponent).join('/'),
  }));
  if (!passages.length) return { answer: '', sources: [], checked: [] };

  const result = await answerKnowledgeQuestion({
    question,
    conversation: recent,
    passages: passages.map((p, i) => ({ id: i + 1, title: p.title, text: p.text })),
  });
  return resolveAnswer(result, sources);
}
