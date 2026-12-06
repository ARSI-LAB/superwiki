import { posix } from 'node:path';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { isMemberInbox, git, gitBytes, readGitBlobs, readWikiTree } from '@superwiki/core';

const markdown = new MarkdownIt();
export function markdownLinks(body: string) {
  const result = new Set<string>();
  function visit(tokens: Token[]) {
    for (const token of tokens) {
      const url = token.attrGet(token.type === 'image' ? 'src' : 'href');
      if (url) result.add(url);
      if (token.children) visit(token.children);
    }
  }
  visit(markdown.parse(body, {}));
  return result;
}

/** Validate the actual candidate, whether the Agent edited, moved, copied or committed the files. */
export async function validateDreamTree(
  dir: string,
  base: string,
  tree: string,
  repo: string,
  projectId: string,
) {
  const changed = new Set(
    (await git(dir, ['diff', '--no-renames', '--name-only', '-z', base, tree, '--']))
      .split('\0')
      .filter(Boolean),
  );
  if (!changed.size) return;
  for (const path of changed) {
    if (!path.startsWith(projectId + '/') || isMemberInbox(path) || path.startsWith(projectId + '/curator/'))
      throw Error('Dreaming 编辑超出正式知识范围：' + path);
  }
  const files = await readWikiTree(dir, tree, projectId);
  const deleted = new Set([...changed].filter((path) => !files.has(path)));
  const inspect = [...files].filter(
    ([path]) => path.endsWith('.md') && !isMemberInbox(path) && (changed.has(path) || deleted.size),
  );
  const fixedPrefix = 'https://github.com/' + repo + '/blob/' + base + '/';
  for await (const [entry, bytes] of readGitBlobs(
    dir,
    inspect.map(([path, f]) => ({ path, ...f })),
  )) {
    for (const link of markdownLinks(bytes.toString())) {
      if (link.startsWith(fixedPrefix) && changed.has(entry.path)) {
        const [name, fragment] = link.slice(fixedPrefix.length).split('#');
        const path = decodeURIComponent(name!);
        if (!path.startsWith(projectId + '/')) continue;
        const content = await gitBytes(dir, ['show', base + ':' + path]).catch(() => {
          throw Error('来源文件不存在：' + link);
        });
        const range = /^L(\d+)(?:-L(\d+))?$/.exec(fragment ?? '');
        if (range) {
          const start = Number(range[1]),
            end = Number(range[2] ?? range[1]);
          const lines = content.length ? content.toString().replace(/\n$/, '').split('\n').length : 0;
          if (start < 1 || end < start || end > lines) throw Error('来源行段无效：' + link);
        }
      } else if (!/^(?:[a-z][a-z\d+.-]*:|#|\/)/i.test(link)) {
        const relative = decodeURIComponent(link.split('#')[0]!);
        if (!relative) continue;
        const target = posix.normalize(posix.join(posix.dirname(entry.path), relative));
        if (
          deleted.has(target) ||
          (changed.has(entry.path) &&
            target.startsWith(projectId + '/') &&
            !files.has(target) &&
            !(await git(dir, ['cat-file', '-e', tree + ':' + target]).then(
              () => true,
              () => false,
            )))
        )
          throw Error('站内链接目标不存在：' + entry.path + ' → ' + link);
      }
    }
  }
}
