// Manual edits have their own Git tree. The mirror's index and the official snapshot are never edited.
import { randomUUID } from 'node:crypto';
import { writeGitTree, type TreeEdit } from './git-tree.js';
import { currentLogin, defaultHead, git, gitBytes, github, repoSlug, repoURL } from './adapters.js';
import { binding, local, locked, readJson, sha, writeJson } from './local.js';
import { isMemberInbox } from './wiki-format.js';
import { mirror } from './knowledge.js';

interface Receipt {
  url: string;
  branch: string;
  tree: string;
  base: string;
}
interface Session {
  repo: string;
  id: string;
  base: string;
  tree: string;
  receipt?: Receipt;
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
  fn: (dir: string, s: Session, persist: () => Promise<void>) => Promise<T>,
  refresh = false,
) {
  const project = await binding(projectDir);
  return locked(await local(project, 'state/wiki-editor.lock'), async () => {
    const dir = await mirror(project);
    const file = await local(project, 'state/wiki-editor.json');
    const saved = await readJson<Session>(file);
    if (saved && saved.repo !== project.repo) throw Error('编辑工作区与当前知识库不匹配。');
    let s = saved;
    if (!s || refresh) {
      const snapshot = await readJson<{ commit: string; repo: string }>(
        await local(project, 'state/current.json'),
      );
      if (!snapshot || snapshot.repo !== project.repo || !sha(snapshot.commit))
        throw Error('请先同步团队知识。');
      if (
        !s ||
        (s.base !== snapshot.commit && s.tree === (await git(dir, ['rev-parse', s.base + '^{tree}'])))
      ) {
        s = {
          repo: project.repo,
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
    return fn(dir, current, persist);
  });
}

async function filesAt(dir: string, tree: string): Promise<EditorFile[]> {
  const raw = await gitBytes(dir, ['ls-tree', '-rz', tree]);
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
  if (revision !== s.base + ':' + s.tree) throw Error('工作区已更新，请先复制当前编辑，再重新打开工作区。');
}
function validPath(path: string) {
  if (
    !path ||
    /[\\\0\r\n]/.test(path) ||
    path.split('/').some((p) => !p || ['.', '..', '.git'].includes(p.toLowerCase()))
  ) {
    throw Error('请输入有效的仓库相对路径。');
  }
}
async function view(dir: string, s: Session) {
  const [files, baseFiles] = await Promise.all([filesAt(dir, s.tree), filesAt(dir, s.base)]);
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
    base: s.base,
    revision: s.base + ':' + s.tree,
    receipt: s.receipt,
  };
}
export function wikiEditor(projectDir: string) {
  return session(projectDir, view, true);
}
export function wikiFile(projectDir: string, revision: string, path: string) {
  return session(projectDir, async (dir, s) => {
    verify(s, revision);
    const file = (await filesAt(dir, s.tree)).find((f) => f.path === path);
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
    validPath(change.path);
    const files = await filesAt(dir, s.tree);
    const source = files.find((f) => f.path === change.path);
    if (!source && change.kind !== 'save') throw Error('文件不存在。');
    const target = change.kind === 'move' ? change.destination : change.path;
    validPath(target);
    if ([target, change.path].some(isMemberInbox))
      throw Error('成员 inbox 保存原始材料，请通过待分享提交补充。');
    if (
      change.kind !== 'remove' &&
      files.some(
        (f) =>
          f.path !== change.path &&
          (target === f.path || target.startsWith(f.path + '/') || f.path.startsWith(target + '/')),
      )
    )
      throw Error('目标路径已被占用。');
    const edits: TreeEdit[] = [];
    if (source && change.kind !== 'save') edits.push({ path: source.path, remove: true });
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
  return session(projectDir, async (dir, s, persist) => {
    if (s.receipt && revision === s.receipt.base + ':' + s.receipt.tree && revision !== s.base + ':' + s.tree)
      return s.receipt;
    verify(s, revision);
    const target = repoSlug(pushRepo);
    const subject = title.trim();
    if (!subject || /[\r\n]/.test(subject)) throw Error('请输入单行 PR 标题。');
    const original = await git(dir, ['rev-parse', s.base + '^{tree}']);
    if (original === s.tree) throw Error('工作区没有改动。');
    const changed = (await git(dir, ['diff', '--no-renames', '--name-only', '-z', s.base, s.tree])).split(
      '\0',
    );
    if (changed.some(isMemberInbox)) throw Error('普通编辑不能修改归档材料，请通过待分享提交补充。');
    const receipt = await publishTree(
      dir,
      s,
      subject,
      target,
      await currentLogin(),
      '通过 SuperWiki 工作台直接编辑知识库。',
    );
    s.receipt = receipt;
    s.id = randomUUID();
    s.tree = original;
    await persist();
    return receipt;
  });
}

// Both personal profiles and manual edits publish an explicitly selected Git tree.
export async function publishTree(
  dir: string,
  s: Session,
  subject: string,
  target: string,
  login: string,
  description: string,
) {
  const branch = 'wiki-edit/' + s.id + '-' + s.tree.slice(0, 12);
  const ref = 'refs/heads/' + branch;
  const pushUrl = repoURL(target) + '.git';
  const base = await defaultHead(dir);
  const sameRepo = target.toLowerCase() === s.repo.toLowerCase();
  if (!sameRepo) {
    const network = async (repo: string) => {
      const meta = JSON.parse(await github(repo, ['api', 'repos/' + repo]));
      return (meta.source?.full_name ?? meta.full_name).toLowerCase();
    };
    const [source, destination] = await Promise.all([network(s.repo), network(target)]);
    if (source !== destination) throw Error('推送仓库必须是团队仓库或同一仓库网络中的 fork。');
  }
  const head = sameRepo ? branch : target.split('/')[0] + ':' + branch;
  const lookup = async () => {
    const rows: {
      url: string;
      headRefName: string;
      isCrossRepository: boolean;
      headRepositoryOwner?: { login: string };
      headRepository?: { name: string };
    }[] = JSON.parse(
      await github(s.repo, [
        'pr',
        'list',
        '--state',
        'all',
        '--head',
        branch,
        '--base',
        base,
        '--json',
        'url,headRefName,isCrossRepository,headRepositoryOwner,headRepository',
      ]),
    );
    return rows.find(
      (p) =>
        p.headRefName === branch &&
        (sameRepo
          ? !p.isCrossRepository
          : (p.headRepositoryOwner?.login + '/' + p.headRepository?.name).toLowerCase() ===
            target.toLowerCase()),
    )?.url;
  };
  let url = await lookup();
  if (!url) {
    const remote = await git(dir, ['ls-remote', '--refs', pushUrl, ref]);
    if (remote) {
      const oid = remote.split('\t')[0];
      if (!sha(oid)) throw Error('无法校验已有远端分支。');
      await git(dir, ['fetch', '--no-write-fetch-head', '--no-tags', pushUrl, ref]);
      if (
        (await git(dir, ['rev-parse', oid + '^{tree}'])) !== s.tree ||
        (await git(dir, ['rev-parse', oid + '^'])) !== s.base
      )
        throw Error('远端分支已变化，请先在 GitHub 查看该分支。');
    } else {
      const email = login + '@users.noreply.github.com';
      const commit = await git(dir, ['-c', 'commit.gpgSign=false', 'commit-tree', s.tree, '-p', s.base], {
        input: subject + '\n',
        env: {
          GIT_AUTHOR_NAME: login,
          GIT_COMMITTER_NAME: login,
          GIT_AUTHOR_EMAIL: email,
          GIT_COMMITTER_EMAIL: email,
        },
      });
      await git(dir, ['push', '--force-with-lease=' + ref + ':', pushUrl, commit + ':' + ref]);
    }
    try {
      url = await github(s.repo, [
        'pr',
        'create',
        '--base',
        base,
        '--head',
        head,
        '--title',
        subject,
        '--body',
        description,
      ]);
    } catch (error) {
      url = await lookup();
      if (!url) throw error;
    }
  }
  const prNumber = /\/pull\/(\d+)$/.exec(url)?.[1];
  if (!prNumber || url.toLowerCase() !== (repoURL(s.repo) + '/pull/' + prNumber).toLowerCase())
    throw Error('未能确认 PR 地址，请重试。');
  return { url, branch, base: s.base, tree: s.tree };
}
