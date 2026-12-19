import { posix } from 'node:path';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { isMemberFile, git, readGitBlobs, readWikiTree } from '@superwiki/core';

import { redactExperienceText } from '@superwiki/collector';
import { evidenceAt, fixedSource } from './dream-evidence.js';
import { formalPath } from './dream-paths.js';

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
  discussions: ReadonlySet<string> = new Set(),
  revisedSources: ReadonlySet<string> = new Set(),
  adjudicated: ReadonlySet<string> = new Set(),
) {
  const changed = new Set(
    (await git(dir, ['diff', '--no-renames', '--name-only', '-z', base, tree, '--']))
      .split('\0')
      .filter(Boolean),
  );
  const counts = { added: 0, updated: 0, verified: 0 };
  if (!changed.size && !revisedSources.size) return counts;
  for (const path of changed) {
    if (!formalPath(projectId, path)) throw Error('Dreaming 编辑超出正式知识范围：' + path);
  }
  const files = await readWikiTree(dir, tree, projectId);
  const deleted = new Set([...changed].filter((path) => !files.has(path)));
  const inspect = [...files].filter(
    ([path]) =>
      path.endsWith('.md') &&
      !isMemberFile(path) &&
      (changed.has(path) || deleted.size || revisedSources.size),
  );
  const fixedPrefix = 'https://github.com/' + repo + '/blob/';
  const decisionLinks = (old: Set<string>) =>
    [...old].filter(
      (link) =>
        link.startsWith('https://github.com/' + repo + '/') &&
        (link.includes('/curator/decisions/') ||
          link.includes('/curator/conflicts/team/tc-') ||
          /\/(?:pull|issues)\/\d+#issuecomment-\d+$/.test(link)),
    );
  const retained = new Set<string>();
  const removedAuthorities = new Set<string>();
  for (const path of deleted) {
    if (path.endsWith('.md') && !adjudicated.has(path)) {
      const old = markdownLinks(await git(dir, ['show', base + ':' + path]));
      for (const url of decisionLinks(old)) removedAuthorities.add(url);
    }
  }
  const active = evidenceAt(dir, repo, projectId, base);
  const verified = new Set<string>();
  const originals = (await git(dir, ['ls-tree', '-r', '-z', base, '--', projectId + '/members'])).split('\0');
  const renames = (
    await git(dir, ['diff', '--name-status', '-M100%', '-z', base, tree, '--', projectId])
  ).split('\0');
  const moved = new Set<string>();
  for (let i = 0; i < renames.length;) {
    const status = renames[i++]!,
      old = renames[i++]!;
    if (status.startsWith('R')) {
      const next = renames[i++]!;
      if (formalPath(projectId, old)) moved.add(next);
    }
  }
  const sourceModes = new Set(
    originals.filter((v) => isMemberFile(v.split('\t')[1] ?? '')).map((v) => v.split('\t')[0]),
  );
  for (const path of changed) {
    const blob = files.get(path);
    if (!blob || (path.endsWith('.md') && !blob.executable)) continue;
    const mode = (blob.executable ? '100755' : '100644') + ' blob ' + blob.oid;
    const old = await git(dir, ['ls-tree', base, '--', path]);
    if (!sourceModes.has(mode) && !old.startsWith(mode + '\t'))
      throw Error('Skill 附件需要可核对的原始内容和执行权限：' + path);
  }
  for await (const [entry, bytes] of readGitBlobs(
    dir,
    inspect.map(([path, f]) => ({ path, ...f })),
  )) {
    const body = bytes.toString();
    const edited = changed.has(entry.path);
    if (edited && redactExperienceText(body) !== body) throw Error('正式页面含敏感值：' + entry.path);
    let supported = false;
    const links = markdownLinks(body);
    if (edited) for (const url of links) retained.add(url);
    if (edited) {
      const previous = await git(dir, ['ls-tree', base, '--', entry.path]);
      if (previous) counts.updated++;
      else counts.added++;
      if (previous && !adjudicated.has(entry.path)) {
        const old = markdownLinks(await git(dir, ['show', base + ':' + entry.path]));
        const authority = decisionLinks(old);
        if (authority.some((link) => links.has(link))) supported = true;
        if (authority.some((link) => !links.has(link)))
          throw Error('已有人工裁决的来源须保留，改变裁决请提交团队争议：' + entry.path);
      }
    }
    const dependent =
      !!revisedSources.size &&
      [...links].some((link) => {
        if (!link.toLowerCase().startsWith(fixedPrefix.toLowerCase())) return false;
        const ref = fixedSource(repo, link);
        return ref && revisedSources.has(ref.path);
      });
    for (const link of links) {
      if ((edited || dependent) && discussions.has(link)) {
        supported = true;
      } else if ((edited || dependent) && link.toLowerCase().startsWith(fixedPrefix.toLowerCase())) {
        if ((await active(link)) && fixedSource(repo, link)?.path !== entry.path) {
          verified.add(link);
          supported = true;
        }
      } else if (!/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(link)) {
        const relative = decodeURIComponent(link.split('#')[0]!);
        if (!relative) continue;
        const target = relative.startsWith('/')
          ? posix.normalize(relative).slice(1)
          : posix.normalize(posix.join(posix.dirname(entry.path), relative));
        if (edited && (target.startsWith('../') || target === '..'))
          throw Error('站内链接超出 Wiki：' + link);
        if (
          deleted.has(target) ||
          (changed.has(entry.path) &&
            !files.has(target) &&
            !(await git(dir, ['cat-file', '-e', tree + ':' + target]).then(
              () => true,
              () => false,
            )))
        )
          throw Error('站内链接目标不存在：' + entry.path + ' → ' + link);
      }
    }
    if (
      (edited || dependent) &&
      !/(?:^|\/)(?:index|PROJECT|README)\.md$/i.test(entry.path) &&
      !supported &&
      !moved.has(entry.path) &&
      !(
        entry.path.endsWith('/SKILL.md') &&
        sourceModes.has((entry.executable ? '100755' : '100644') + ' blob ' + entry.oid)
      )
    ) {
      throw Error('正式知识缺少仍然有效的固定来源：' + entry.path);
    }
  }
  if ([...removedAuthorities].some((link) => !retained.has(link)))
    throw Error('移除已有人工裁决的页面前请保留裁决依据，或提交团队争议。');
  counts.verified = verified.size;
  return counts;
}
