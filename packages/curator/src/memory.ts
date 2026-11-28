import { git, gitBytes } from '@superwiki/core';
import { InvalidDecision, type Proposal } from './agent.js';
import type { Comment, Host, Pull, ReviewFeedback } from './github.js';

export const memoryPath = 'curator/memory.md';
const maxBytes = 120_000;

export async function readMemory(dir: string, commit: string) {
  const entry = await git(dir, ['ls-tree', '-l', commit, '--', memoryPath]);
  if (!entry) return { oid: '', body: '' };
  const blob = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t/.exec(entry);
  if (!blob || Number(blob[2]) > maxBytes)
    throw new InvalidDecision(memoryPath + ' 需要是 120 KB 以内的 UTF-8 Markdown 文件。');
  const bytes = await gitBytes(dir, ['cat-file', 'blob', blob[1]]);
  try {
    return { oid: blob[1], body: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    throw new InvalidDecision(memoryPath + ' 使用了无效的 UTF-8 编码。');
  }
}

export async function submissionFeedback(
  host: Host, pr: Pull, owner: string, comments: Comment[],
): Promise<ReviewFeedback[]> {
  const discussion = comments.map(c => ({
    source: pr.html_url + '#issuecomment-' + c.id, author: c.user.login, body: c.body, at: c.updated_at,
  }));
  const reviews = await host.reviewFeedback?.(pr.number) ?? [];
  const entries = [...discussion, ...reviews]
    .filter(c => c.body.trim() && !c.author.endsWith('[bot]'));
  const allowed = new Set([owner.toLowerCase()]);
  for (const login of new Set(entries.map(c => c.author.toLowerCase()))) {
    if (allowed.has(login)) continue;
    const member = host.isCollaborator ? await host.isCollaborator(login) : await host.canMaintain?.(login);
    if (member) allowed.add(login);
  }
  const feedback = entries.filter(c => allowed.has(c.author.toLowerCase()));
  if (feedback.reduce((total, c) => total + c.body.length, 0) > 72_000)
    throw new InvalidDecision('投稿讨论过长，请在原 PR 核对分类和整理约定。');
  return feedback.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || a.source.localeCompare(b.source));
}

export function appendNotes(body: string, notes: NonNullable<Proposal['memoryNotes']>, feedback: ReviewFeedback[]) {
  let result = body;
  for (const note of notes) {
    if (!feedback.some(c => c.source === note.source && c.body.includes(note.scopeQuote.trim())))
      throw new InvalidDecision('记忆提案需要从本 PR 的团队反馈中引用适用于后续投稿的原话。');
    const line = '- ' + note.text.trim() + ' [来源](' + note.source + ')';
    if (!result.split('\n').includes(line)) result = (result.trimEnd() || '# Curator 整理记忆') + '\n\n' + line + '\n';
  }
  if (Buffer.byteLength(result) > maxBytes)
    throw new InvalidDecision('记忆提案超过 120 KB，请先合并重复约定。');
  return result;
}
