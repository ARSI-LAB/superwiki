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
import { fixedSource } from './dream-evidence.js';
import { markdownLinks } from './dream-edits.js';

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
  const changed = (
    await git(dir, ['diff', '--no-renames', '--name-only', '-z', base, tree, '--', project + '/repos'])
  )
    .split('\0')
    .filter((path) => path !== indexPath && path.endsWith('.md') && files.has(path));
  const pages = changed.map((path) => ({ path, ...files.get(path)! }));
  for await (const [entry, bytes] of readGitBlobs(dir, pages)) {
    const folder = entry.path.split('/')[2];
    if (!folder || entry.path.split('/').length < 4) continue;
    const evidence: Attribution[] = [];
    for (const link of markdownLinks(bytes.toString())) {
      const source = fixedSource(repo, link);
      if (!source || !isMemberFile(source.path)) continue;
      if (state.origins[source.path]) evidence.push(...state.origins[source.path]!);
      else if (source.commit !== base && source.path.startsWith(project + '/')) {
        if ((await git(dir, ['merge-base', source.commit, base])) !== source.commit)
          throw Error('来源提交不在本项目历史中。');
        const old = await gitBytes(dir, ['show', source.commit + ':' + source.path]);
        const lookup = new CodeRepositories();
        for (const remote of experienceRemotes(old.toString())) {
          const known = Object.values(state.origins)
            .flat()
            .find((item) => item.remote === remote);
          evidence.push(
            known ?? { remote, project: await lookup.project(await lookup.lookup(remote), directories) },
          );
        }
      }
    }
    if (!evidence.length) continue;
    if (evidence.some((item) => !item.project))
      throw Error('来源的 GitHub 代码项目尚未核实，请保留待求证状态。');
    const ids = new Set(evidence.map((item) => item.project!.id));
    const key = folder.normalize('NFC').toLowerCase();
    const assigned = mapped.get(key);
    if (assigned !== undefined && ids.size === 1 && ids.has(assigned) && directories.get(assigned) === folder)
      continue;
    const id = evidence[0]!.project!.id;
    const expected = evidence[0]!.project!.directory;
    if (assigned !== undefined || ids.size !== 1 || directories.has(id) || (expected && expected !== folder))
      throw Error('收录目录与来源的代码项目不符：' + folder + '（' + entry.path + '）。');
    // Apply the same path and collision checks to automatic and human registrations.
    const marker = '<!-- superwiki-project: github.com:' + id + ' ' + folder + ' -->';
    repositoryDirectories(marker);
    mapped.set(key, id);
    directories.set(id, folder);
    additions.push(marker);
  }
  if (!additions.length) return tree;
  const body = index.trimEnd() + '\n\n' + additions.join('\n') + '\n';
  return writeGitTree(dir, tree, [{ path: indexPath, mode: '100644', body }]);
}
