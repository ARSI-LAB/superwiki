import { randomUUID } from 'node:crypto';
import { git, gitBytes } from './adapters.js';
import { writeGitTree } from './git-tree.js';
import { mirror, snapshotState } from './knowledge.js';
import { binding } from './local.js';
import { publishWikiRevision } from './wiki-publish.js';

const formatPath = 'format.md';

async function formatSnapshot(projectDir: string) {
  const project = await binding(projectDir);
  const snapshot = await snapshotState(project);
  if (!snapshot) throw Error('请先同步团队知识。');
  return {
    repo: project.repo,
    projectId: project.projectId,
    base: snapshot.commit,
    memberLogin: project.memberLogin,
    dir: await mirror(project),
  };
}

export async function readWikiFormat(projectDir: string) {
  const { repo, projectId, base, dir } = await formatSnapshot(projectDir);
  const entry = await git(dir, ['ls-tree', base, '--', formatPath]);
  const mode = entry.split(' ')[0];
  if (mode !== '100644' && mode !== '100755') throw Error('找不到可编辑的知识库格式规范。');
  const object = base + ':' + formatPath;
  if (Number(await git(dir, ['cat-file', '-s', object])) > 120000)
    throw Error('格式规范过长，请在 GitHub 上编辑根目录的 format.md。');
  const body = (await gitBytes(dir, ['cat-file', 'blob', object])).toString();
  return { repo, projectId, base, mode, body };
}

export async function previewWikiFormat(
  projectDir: string,
  original: Awaited<ReturnType<typeof readWikiFormat>>,
  body: string,
) {
  const { repo, projectId, base, dir } = await formatSnapshot(projectDir);
  if (original.projectId !== projectId || original.repo !== repo || original.base !== base)
    throw Error('知识库已更新，请重新生成修改。');
  if (original.body.trim() === body.trim()) throw Error('Agent 生成的格式规范没有改动。');
  const tree = await writeGitTree(dir, base, [{ path: formatPath, body, mode: original.mode }]);
  const diff = (
    await gitBytes(dir, ['diff', '--no-ext-diff', '--no-textconv', base, tree, '--', formatPath])
  ).toString();
  return { revision: { id: randomUUID(), repo, projectId, base, tree }, diff, path: formatPath };
}

export async function publishWikiFormat(
  projectDir: string,
  { revision }: Awaited<ReturnType<typeof previewWikiFormat>>,
) {
  const { repo, projectId, base, dir, memberLogin } = await formatSnapshot(projectDir);
  if (revision.projectId !== projectId || revision.repo !== repo || revision.base !== base)
    throw Error('知识库已更新，请重新生成修改。');
  return publishWikiRevision(dir, revision, {
    memberLogin,
    title: '更新知识库格式规范',
    target: repo,
    description: '通过 SuperWiki Agent 助手更新全库格式规范。',
  });
}
