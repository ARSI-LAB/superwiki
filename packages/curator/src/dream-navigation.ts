import { posix } from 'node:path';
import { git, gitBytes, readGitBlobs, readWikiTree, writeGitTree } from '@superwiki/core';
import { markdownLinks } from './dream-edits.js';
import { formalPath } from './dream-paths.js';

/** Compute reachability using the Wiki's own navigation, including custom directories. */
export async function navigation(dir: string, tree: string, project: string) {
  const files = await readWikiTree(dir, tree, project);
  const pages = new Map<string, string>();
  for await (const [entry, body] of readGitBlobs(
    dir,
    [...files]
      .filter(([p]) => p.endsWith('.md') && formalPath(project, p))
      .map(([path, b]) => ({ path, ...b })),
  ))
    pages.set(entry.path, body.toString());
  const home = project + '/PROJECT.md',
    reachable = new Set<string>(),
    todo = [home];
  while (todo.length) {
    const page = todo.pop()!;
    if (reachable.has(page) || !pages.has(page)) continue;
    reachable.add(page);
    for (const link of markdownLinks(pages.get(page)!)) {
      if (/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(link)) continue;
      const path = decodeURIComponent(link.split('#')[0]!);
      const target = path.startsWith('/')
        ? posix.normalize(path.slice(1))
        : posix.normalize(posix.join(posix.dirname(page), path));
      if (!reachable.has(target)) todo.push(target);
      if (!reachable.has(target + '/index.md')) todo.push(target + '/index.md');
    }
  }
  return { home, pages, reachable };
}

/** The adjudicator can only author the approved targets. Link a newly created target
 * into the nearest already reachable index as a mechanical part of the same reviewed PR. */
export async function linkDecisionPages(
  dir: string,
  base: string,
  tree: string,
  project: string,
  targets: string[],
) {
  const { home, pages, reachable } = await navigation(dir, tree, project);
  const changed = new Map<string, string>();
  for (const path of targets) {
    if (!pages.has(path) || reachable.has(path) || (await git(dir, ['ls-tree', base, '--', path]))) continue;
    let folder = posix.dirname(path);
    while (folder !== project && !reachable.has(folder + '/index.md')) folder = posix.dirname(folder);
    const index = reachable.has(folder + '/index.md') ? folder + '/index.md' : home;
    const source = changed.get(index) ?? (await gitBytes(dir, ['show', tree + ':' + index])).toString();
    const title = (/^#\s+(.+)$/m.exec(pages.get(path)!)?.[1] ?? posix.basename(path))
      .trim()
      .replace(/[\[\]\\]/g, '\\$&');
    changed.set(
      index,
      source.trimEnd() +
        '\n\n- [' +
        title +
        '](' +
        posix.relative(posix.dirname(index), path).split('/').map(encodeURIComponent).join('/') +
        ')\n',
    );
  }
  return changed.size
    ? writeGitTree(
        dir,
        tree,
        [...changed].map(([path, body]) => ({ path, mode: '100644', body })),
      )
    : tree;
}

export async function checkNewEntrypoints(dir: string, base: string, tree: string, project: string) {
  const added = (
    await git(dir, [
      'diff',
      '--no-renames',
      '--diff-filter=A',
      '--name-only',
      '-z',
      base,
      tree,
      '--',
      project,
    ])
  )
    .split('\0')
    .filter((p) => p.endsWith('.md') && formalPath(project, p));
  if (!added.length) return;
  const { reachable } = await navigation(dir, tree, project);
  const missing = added.filter((p) => !reachable.has(p));
  if (missing.length) throw Error('新增页面需要从项目首页或已链接的分类索引可达：' + missing.join('、'));
}
