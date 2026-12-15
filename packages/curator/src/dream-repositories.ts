import {
  CodeRepositories,
  experienceRemotes,
  gitBytes,
  repositoryDirectories,
  repositoryIndex,
  type CodeProject,
  readGitBlobs,
  readWikiTree,
  isMemberFile,
  git,
  writeGitTree,
} from '@superwiki/core';
import { evidenceAt, fixedSource } from './dream-evidence.js';
import { markdownLinks } from './dream-edits.js';
import { formalPath } from './dream-paths.js';

interface Attribution {
  remote: string;
  project: CodeProject | null;
}
export async function dreamRepositories(dir: string, base: string, project: string) {
  const files = await readWikiTree(dir, base, project);
  const indexPath = repositoryIndex(project);
  const indexBlob = files.get(indexPath);
  const index = indexBlob ? (await gitBytes(dir, ['cat-file', 'blob', indexBlob.oid])).toString() : '';
  const directories = repositoryDirectories(index);
  const lookup = new CodeRepositories();
  const sources = [...files]
    .filter(([path]) => isMemberFile(path) && path.endsWith('.md'))
    .map(([path, blob]) => ({ path, ...blob }));
  const origins: Record<string, Attribution[]> = Object.create(null);
  for await (const [entry, bytes] of readGitBlobs(dir, sources)) {
    const remotes = experienceRemotes(bytes.toString());
    if (remotes.length)
      origins[entry.path] = await Promise.all(
        remotes.map(async (remote) => ({
          remote,
          project: await lookup.project(await lookup.lookup(remote), directories),
        })),
      );
  }
  return { project, indexPath, indexPresent: Boolean(indexBlob), directories, origins };
}

// Learn the directory actually adopted by the Wiki, so later submissions from
// differently named forks reuse it. Maintainers alone declare independent forks.
export async function bindDreamDirectories(
  dir: string,
  base: string,
  tree: string,
  repo: string,
  state: Awaited<ReturnType<typeof dreamRepositories>>,
  inspectExisting = false,
) {
  const { project, indexPath } = state;
  const files = await readWikiTree(dir, tree, project);
  const indexBlob = files.get(indexPath);
  if (state.indexPresent && !indexBlob) throw Error('代码仓库索引必须保留。');
  const index = indexBlob ? (await gitBytes(dir, ['cat-file', 'blob', indexBlob.oid])).toString() : '';
  const directories = repositoryDirectories(index);
  if (
    directories.size !== state.directories.size ||
    [...state.directories].some(([id, name]) => directories.get(id) !== name)
  )
    throw Error('Dreaming 不能修改维护者登记的代码项目归属。');
  const mapped = new Map([...directories].map(([id, name]) => [name.normalize('NFC').toLowerCase(), id]));
  const additions: string[] = [];
  const lookup = new CodeRepositories();
  const known = new Map(
    Object.values(state.origins)
      .flat()
      .map((item) => [item.remote, item]),
  );
  const active = evidenceAt(dir, repo, project, base);
  const changed = new Set(
    (await git(dir, ['diff', '--no-renames', '--name-only', '-z', base, tree, '--', project])).split('\0'),
  );
  // During a full review, existing shared pages may already cite an unregistered repository.
  const checkShared =
    inspectExisting && [...known.values()].some((item) => item.project && !directories.has(item.project.id));
  const paths = (checkShared ? [...files.keys()] : [...changed])
    .filter((path) => changed.has(path) || !path.startsWith(project + '/repos/'))
    .filter(
      (path) => path !== indexPath && path.endsWith('.md') && files.has(path) && formalPath(project, path),
    )
    // A repository can contribute to both its own directory and shared pages in one publication.
    .sort((a, b) => Number(b.startsWith(project + '/repos/')) - Number(a.startsWith(project + '/repos/')));
  const pages = paths.map((path) => ({ path, ...files.get(path)! }));
  for await (const [entry, bytes] of readGitBlobs(dir, pages)) {
    const [, area, name, nested] = entry.path.split('/');
    const folder = area === 'repos' && name && nested ? name : '.';
    const evidence: Attribution[] = [];
    for (const link of markdownLinks(bytes.toString())) {
      // Historical links that no longer resolve are not evidence for a new registration.
      if (!changed.has(entry.path) && !(await active(link).catch(() => false))) continue;
      const source = fixedSource(repo, link);
      if (!source || !isMemberFile(source.path)) continue;
      if (source.commit === base && state.origins[source.path]) evidence.push(...state.origins[source.path]!);
      else if (source.commit !== base && source.path.startsWith(project + '/')) {
        if (!(await active(link))) continue;
        const old = await gitBytes(dir, ['show', source.commit + ':' + source.path]);
        for (const remote of experienceRemotes(old.toString())) {
          evidence.push(
            known.get(remote) ?? {
              remote,
              project: await lookup.project(await lookup.lookup(remote), directories),
            },
          );
        }
      }
    }
    if (!evidence.length) continue;
    if (folder !== '.' && evidence.some((item) => !item.project))
      throw Error('来源的 GitHub 代码项目尚未核实，请保留待求证状态。');
    for (const { project: origin } of evidence) {
      if (!origin) continue;
      const { id, name } = origin;
      if (directories.get(id) === folder) continue;
      if (folder === '.' && directories.has(id)) continue;
      const key = folder.normalize('NFC').toLowerCase();
      if (folder !== '.' && (mapped.has(key) || directories.has(id)))
        throw Error('收录目录与来源的代码项目不符：' + folder + '（' + entry.path + '）。');
      // Shared knowledge can cite multiple repositories. Only repos/<name> is exclusive.
      const marker = '<!-- superwiki-project: github.com:' + id + ' ' + folder + ' -->';
      repositoryDirectories(marker);
      mapped.set(key, id);
      directories.set(id, folder);
      additions.push('- [' + name + '](https://github.com/' + name + ')\n' + marker);
    }
  }
  if (!additions.length) return tree;
  const body = index.trimEnd() + '\n\n' + additions.join('\n') + '\n';
  if (repositoryDirectories(body).size !== directories.size)
    throw Error('无法确认代码仓库登记，请核对项目首页。');
  return writeGitTree(dir, tree, [
    { path: indexPath, mode: indexBlob?.executable ? '100755' : '100644', body },
  ]);
}
