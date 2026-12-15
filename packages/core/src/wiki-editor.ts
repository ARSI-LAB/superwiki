// Manual edits have their own Git tree. The mirror's index and the official snapshot are never edited.
import { randomUUID } from 'node:crypto';
import { writeGitTree, type TreeEdit } from './git-tree.js';
import { checkMemberLogin, currentLogin, git, gitBytes } from './adapters.js';
import { binding, local, locked, readJson, sameWikiProject, writeJson } from './local.js';
import { checkWikiPath } from './wiki-tree.js';
import { mirror, snapshotState } from './knowledge.js';
import { publishWikiRevision, verifyWikiReceipt, type WikiRevision } from './wiki-publish.js';

interface Session extends WikiRevision {
  receipt?: Awaited<ReturnType<typeof publishWikiRevision>>;
}
interface EditorFile {
  path: string;
  mode: string;
  oid: string;
}
export type WikiChange =
  | { kind: 'save'; path: string; text: string }
  | { kind: 'move'; path: string; destination: string }
  | { kind: 'remove'; path: string };

async function session<T>(
  projectDir: string,
  fn: (dir: string, s: Session, persist: () => Promise<void>, memberLogin?: string) => Promise<T>,
  refresh = false,
) {
  const project = await binding(projectDir);
  return locked(await local(project, 'state/wiki-editor.lock'), async () => {
    const dir = await mirror(project);
    const file = await local(project, 'state/wiki-editor.json');
    const saved = await readJson<Session>(file);
    if (saved && !sameWikiProject(saved, project)) throw Error('编辑工作区与当前知识库不匹配。');
    let s = saved;
    if (!s || refresh) {
      const snapshot = await snapshotState(project);
      if (!snapshot) throw Error('请先同步团队知识。');
      if (
        !s ||
        (s.base !== snapshot.commit && s.tree === (await git(dir, ['rev-parse', s.base + '^{tree}'])))
      ) {
        s = {
          repo: project.repo,
          projectId: project.projectId,
          id: randomUUID(),
          base: snapshot.commit,
          tree: await git(dir, ['rev-parse', snapshot.commit + '^{tree}']),
          receipt: s?.receipt,
        };
        await git(dir, ['update-ref', 'refs/superwiki/editor/base', s.base]);
        await writeJson(file, s);
      }
    }
    const current = s!;
    const persist = async () => {
      await git(dir, ['update-ref', 'refs/superwiki/editor/tree', current.tree]);
      await writeJson(file, current);
    };
    return fn(dir, current, persist, project.memberLogin);
  });
}

async function filesAt(dir: string, tree: string, id: string): Promise<EditorFile[]> {
  const raw = await gitBytes(dir, ['ls-tree', '-rz', tree, '--', id]);
  return raw
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const tab = row.indexOf('\t');
      const [mode, , oid] = row.slice(0, tab).split(' ');
      return { path: row.slice(tab + 1), mode, oid };
    });
}
function verify(s: Session, revision: string) {
  if (revision !== s.projectId + ':' + s.base + ':' + s.tree)
    throw Error('工作区已更新，请先复制当前编辑，再重新打开工作区。');
}
function validPath(path: string) {
  if (
    typeof path !== 'string' ||
    !path ||
    /[\\\0\r\n]/.test(path) ||
    path.split('/').some((p) => !p || ['.', '..', '.git'].includes(p.toLowerCase()))
  ) {
    throw Error('请输入有效的仓库相对路径。');
  }
}
async function view(dir: string, s: Session) {
  const [files, baseFiles] = await Promise.all([
    filesAt(dir, s.tree, s.projectId),
    filesAt(dir, s.base, s.projectId),
  ]);
  const originals = new Map(baseFiles.map((f) => [f.path, f]));
  const entries = files.map((f) => {
    const original = originals.get(f.path);
    originals.delete(f.path);
    const change = !original ? '新增' : original.oid !== f.oid || original.mode !== f.mode ? '已修改' : '';
    return { ...f, change };
  });
  return {
    files: entries,
    changes: entries.filter((f) => f.change).length + originals.size,
    repo: s.repo,
    projectId: s.projectId,
    base: s.base,
    revision: s.projectId + ':' + s.base + ':' + s.tree,
    receipt: s.receipt,
  };
}
export function wikiEditor(projectDir: string) {
  return session(projectDir, view, true);
}
export function wikiFile(projectDir: string, revision: string, path: string) {
  return session(projectDir, async (dir, s) => {
    verify(s, revision);
    const file = (await filesAt(dir, s.tree, s.projectId)).find((f) => f.path === path);
    if (!file) throw Error('此文件已移动或删除，请从工作区选择文件。');
    if (!['100644', '100755'].includes(file.mode)) return { text: null };
    // The shared Git command transport can return at most 64 MiB.
    if (Number(await git(dir, ['cat-file', '-s', file.oid])) >= 64 * 1024 * 1024) return { text: null };
    const bytes = await gitBytes(dir, ['cat-file', 'blob', file.oid]);
    if (bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes)) return { text: null };
    return { text: bytes.toString() };
  });
}
export function changeWikiFile(projectDir: string, revision: string, change: WikiChange) {
  return session(projectDir, async (dir, s, persist) => {
    verify(s, revision);
    if (
      !change ||
      !['save', 'move', 'remove'].includes(change.kind) ||
      (change.kind === 'save' && typeof change.text !== 'string')
    )
      throw Error('无效的 Wiki 编辑操作。');
    validPath(change.path);
    const target = change.kind === 'move' ? change.destination : change.path;
    if (change.kind === 'move') validPath(target);
    const files = await filesAt(dir, s.tree, s.projectId);
    const source = files.find((f) => f.path === change.path);
    if (!source && change.kind !== 'save') throw Error('文件不存在。');
    if (![target, change.path].every((p) => p.startsWith(s.projectId + '/')))
      throw Error('只能编辑当前项目。');
    if (
      change.kind !== 'remove' &&
      files.some(
        (f) =>
          f.path !== change.path &&
          (target === f.path || target.startsWith(f.path + '/') || f.path.startsWith(target + '/')),
      )
    )
      throw Error('目标路径已被占用。');
    if (change.kind !== 'remove') {
      const keys = new Map<string, string>();
      // Compare the new name against the remaining paths, including directory prefixes.
      if (target !== source?.path) {
        for (const file of files) {
          if (file.path !== source?.path) checkWikiPath(file.path, keys);
        }
      }
      checkWikiPath(target, keys);
    }
    const edits: TreeEdit[] = [];
    if (change.kind === 'move' || change.kind === 'remove') edits.push({ path: change.path, remove: true });
    if (change.kind === 'move') edits.push({ path: target, mode: source!.mode, oid: source!.oid });
    if (change.kind === 'save') {
      if (source && !['100644', '100755'].includes(source.mode)) throw Error('此条目不支持文本编辑。');
      edits.push({ path: target, mode: source?.mode ?? '100644', body: change.text });
    }
    s.tree = await writeGitTree(dir, s.tree, edits);
    await persist();
    return view(dir, s);
  });
}
export function wikiDiff(projectDir: string, revision: string) {
  return session(projectDir, async (dir, s) => {
    verify(s, revision);
    return (
      await gitBytes(dir, [
        '-c',
        'core.quotePath=false',
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames',
        s.base,
        s.tree,
        '--',
      ])
    ).toString();
  });
}

export function publishWikiEdit(projectDir: string, revision: string, title: string, pushRepo: string) {
  return session(projectDir, async (dir, s, persist, memberLogin) => {
    if (
      s.receipt &&
      revision === s.projectId + ':' + s.receipt.base + ':' + s.receipt.tree &&
      revision !== s.projectId + ':' + s.base + ':' + s.tree
    ) {
      checkMemberLogin(memberLogin, await currentLogin());
      await verifyWikiReceipt(dir, s.repo, pushRepo, s.receipt);
      return s.receipt;
    }
    verify(s, revision);
    const original = await git(dir, ['rev-parse', s.base + '^{tree}']);
    if (original === s.tree) throw Error('工作区没有改动。');
    const receipt = await publishWikiRevision(dir, s, {
      memberLogin,
      title,
      target: pushRepo,
      description: '通过 SuperWiki 工作台直接编辑知识库。',
    });
    s.receipt = receipt;
    s.id = randomUUID();
    s.tree = original;
    await persist();
    return receipt;
  });
}
