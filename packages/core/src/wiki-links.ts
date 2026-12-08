import type { Snapshot } from './knowledge.js';

export type SnapshotRevision = Pick<Snapshot, 'repo' | 'commit' | 'projectId'>;

export interface KnowledgeSource {
  title: string;
  path: string;
  url: string;
}

export function searchKnowledge<T extends { title: string; path: string; body: string }>(
  entries: T[],
  query: string,
): T[] {
  const term = query.trim().toLowerCase();
  if (!term) return entries;
  const words = term.split(/\s+/);
  return entries
    .map((entry) => {
      const title = entry.title.toLowerCase(),
        path = entry.path.toLowerCase(),
        text = title + '\n' + path + '\n' + entry.body.toLowerCase();
      const score =
        title === term
          ? 5
          : title.includes(term)
            ? 4
            : path.includes(term)
              ? 3
              : text.includes(term)
                ? 2
                : words.every((w) => text.includes(w))
                  ? 1
                  : 0;
      return { entry, score };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((hit) => hit.entry);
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
