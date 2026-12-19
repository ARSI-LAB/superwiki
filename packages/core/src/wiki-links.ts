import type { Snapshot } from './knowledge.js';

export type SnapshotRevision = Pick<Snapshot, 'repo' | 'commit' | 'projectId'>;

export interface KnowledgeSource {
  title: string;
  path: string;
  url: string;
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function keywords(term: string) {
  if (term.includes('/')) return term.split(/\s+/);
  const query = term.replace(/请问|如何|怎么|怎样/g, ' ');
  // Keep a plain phrase intact. Only segment a question, otherwise unrelated
  // headings and link fragments can match different parts of a file search.
  const question = query !== term || /[?？]/.test(term);
  const words = query
    .replace(/(\p{Script=Han}+)/gu, ' $1 ')
    .split(/[\s?？!！,，、。]+/)
    .filter(Boolean)
    .flatMap((word) => {
      if (!question || !/^\p{Script=Han}{4,}$/u.test(word)) return word;
      const parts = Array.from(segmenter.segment(word), (part) => part.segment);
      // Keep phrases such as 缓存未命中 intact when ICU returns isolated characters.
      return parts.every((part) => part.length > 1) ? parts : word;
    });
  return words.length ? words : [term];
}

function searchTerms(term: string) {
  // Keep a Markdown heading together so '#' elsewhere cannot satisfy the query.
  if (/^#{1,6}\s/.test(term)) return { words: [term], fold: (text: string) => text };
  // Hyphens and underscores are common variants in technical names, but distinct in paths.
  const aliases = /[_-]/.test(term) && !term.includes('/');
  const fold = (text: string) => (aliases ? text.replaceAll('_', '-') : text);
  return { words: keywords(term).map(fold), fold };
}

export function searchKnowledge<T extends { title: string; path: string; body: string }>(
  entries: T[],
  query: string,
): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return entries;
  const { words, fold } = searchTerms(term);
  const matches = (text: string) => words.every((word) => text.includes(word));
  function rank(entry: T) {
    const title = entry.title.toLowerCase();
    if (title === term) return 7;
    if (title.includes(term)) return 6;
    const path = entry.path.toLowerCase();
    if (path.includes(term)) return 5;
    const heading = fold(title);
    if (matches(heading)) return 4;
    const header = heading + '\n' + fold(path);
    if (matches(header)) return 3;
    const body = entry.body.toLowerCase();
    if (body.includes(term)) return 2;
    return matches(header + '\n' + fold(body)) ? 1 : 0;
  }
  return entries
    .map((entry) => ({ entry, score: rank(entry) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((hit) => hit.entry);
}

// Prefer the full phrase. For split queries use the last required keyword,
// matching the reader position used by the agent's paginated search.
export function knowledgeMatch(body: string, query: string) {
  const term = query.trim().toLowerCase();
  if (!term) return null;
  const { words, fold } = searchTerms(term);
  const text = fold(body.toLowerCase());
  const exact = text.indexOf(fold(term));
  if (exact >= 0) return { start: exact, end: exact + term.length };
  let match: { start: number; end: number } | null = null;
  for (const word of words) {
    const start = text.indexOf(word);
    if (start > (match?.start ?? -1)) match = { start, end: start + word.length };
  }
  return match;
}

export function repositoryFileUrl(repo: string, commit: string, path: string) {
  return `https://github.com/${repo}/blob/${commit}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

export function knowledgeSource(
  snapshot: SnapshotRevision,
  entry: { title: string; path: string },
): KnowledgeSource {
  return {
    path: entry.path,
    title: entry.title,
    url: repositoryFileUrl(snapshot.repo, snapshot.commit, snapshot.projectId + '/' + entry.path),
  };
}

export function wikiCitation(text: string, repo: string, projectId: string) {
  const url = URL.parse(text);
  const prefix = '/' + repo + '/blob/';
  if (url?.origin !== 'https://github.com' || !url.pathname.toLowerCase().startsWith(prefix.toLowerCase()))
    return null;
  const match = /^([a-f0-9]{40}|[a-f0-9]{64})\/([^/]+)\/(.+)$/i.exec(url.pathname.slice(prefix.length));
  if (!match || match[2] !== projectId) return null;
  try {
    return { commit: match[1]!.toLowerCase(), path: decodeURIComponent(match[3]!), url: url.href };
  } catch {
    return null;
  }
}
