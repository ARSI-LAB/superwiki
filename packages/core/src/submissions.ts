import { checkMemberLogin, currentLogin, parseDefaultHead, git, github, repoURL } from './adapters.js';
import { commitGitTree, writeGitTree } from './git-tree.js';
import {
  checkDraftIdentity,
  draftPath,
  readSelection,
  submissionDescription,
  type Preview,
} from './drafts.js';
import {
  binding,
  locked,
  readJson,
  sameRepository,
  sameWikiProject,
  scratch,
  sha,
  writeJson,
} from './local.js';

import { findPull, type Pull, submissionStateFile, type Submission } from './submission-state.js';
import { readWikiTree } from './wiki-tree.js';

interface Blob {
  suffix: string;
  mode: string;
  oid: string;
}

async function verifyOriginal(dir: string, path: string, blobs: Blob[], head: string) {
  const changes = (
    await git(dir, ['diff-tree', '--no-renames', '--no-commit-id', '--name-status', '-r', '-z', head])
  ).split('\0');
  changes.pop();
  const expected = new Map(blobs.map((b) => [path + b.suffix, b.mode + ' blob ' + b.oid]));
  const onlyAdditions =
    changes.length === expected.size * 2 &&
    changes.every((value, i) => (i % 2 === 0 ? value === 'A' : expected.has(value)));
  if (onlyAdditions) {
    const tree = (await git(dir, ['ls-tree', '-rz', head, '--', path])).split('\0').filter(Boolean);
    if (
      tree.length === expected.size &&
      tree.every((entry) => {
        const tab = entry.indexOf('\t');
        return expected.get(entry.slice(tab + 1)) === entry.slice(0, tab);
      })
    )
      return;
  }
  throw new Error('已有分享与当前草稿不一致，请核对原稿或使用新标识。');
}

type Progress = (message: string) => void;
async function recoverOrCreate(
  selection: Awaited<ReturnType<typeof readSelection>>,
  branch: string,
  login: string,
  intentFile: string,
  progress?: Progress,
): Promise<Pull> {
  const v = selection.preview;
  const markPending = () => writeJson(intentFile, { repo: v.repo, login, branch });
  const { path, title, body } = submissionDescription(v, login);
  const remoteRef = 'refs/heads/' + branch;
  return scratch(async (dir) => {
    await git(dir, ['init', '--quiet']);
    await git(dir, ['remote', 'add', 'origin', repoURL(v.repo) + '.git']);
    const blobs: Blob[] = [];
    for (const file of selection.files) {
      const oid = await git(dir, ['hash-object', '-w', '--stdin'], { input: file.bytes });
      blobs.push({ suffix: file.path ? '/' + file.path : '', mode: file.mode, oid });
    }
    progress?.('正在查询分享 PR 和分支');
    const [existing, refs] = await Promise.all([
      findPull(v.repo, branch),
      git(dir, ['ls-remote', '--symref', 'origin', 'HEAD', remoteRef]),
    ]);
    const base = parseDefaultHead(refs);
    const target = 'refs/heads/' + base;
    async function proposedTree(parent: string) {
      if (!(await git(dir, ['ls-tree', parent, '--', v.projectId + '/PROJECT.md'])))
        throw Error('目标项目已删除。');
      if (await git(dir, ['ls-tree', parent, '--', path])) throw new Error('默认分支已使用该草稿标识。');
      const tree = await writeGitTree(
        dir,
        parent,
        blobs.map((blob) => ({ path: path + blob.suffix, mode: blob.mode, oid: blob.oid })),
      );
      await readWikiTree(dir, tree, v.projectId);
      return tree;
    }

    async function verifyRemote(pr?: Pull) {
      progress?.('正在核对已有分享');
      if (pr) {
        if (pr.baseRefName !== base || !['OPEN', 'MERGED'].includes(pr.state))
          throw Error('已有投稿已关闭或目标不是默认分支，请先在 GitHub 核对。');
        // Later edits on an existing PR are allowed. Verify the original submission.
        const ref = await github(v.repo, [
          'api',
          'repos/' + v.repo + '/pulls/' + pr.number + '/commits?per_page=1',
          '--jq',
          '.[0].sha',
        ]);
        if (!sha(ref)) throw new Error('无法核对分享 PR 的首个提交。');
        await git(dir, ['fetch', '--depth=2', '--no-tags', 'origin', ref]);
        await verifyOriginal(dir, path, blobs, 'FETCH_HEAD');
        return pr;
      }
      // Before creating a PR, the whole pending branch must be the one commit we previewed.
      const shallow = (await git(dir, ['rev-parse', '--is-shallow-repository'])) === 'true';
      await git(dir, [
        'fetch',
        '--no-tags',
        ...(shallow ? ['--unshallow'] : []),
        'origin',
        target + ':refs/heads/current',
        remoteRef + ':refs/heads/pending',
      ]);
      const parents = (await git(dir, ['show', '-s', '--format=%P', 'pending'])).split(' ');
      if (
        parents.length !== 1 ||
        !sha(parents[0]) ||
        (await git(dir, ['merge-base', 'pending', 'current'])) !== parents[0]
      )
        throw Error('待续办分支含有未预览的提交，请先核对远端分支。');
      await verifyOriginal(dir, path, blobs, 'pending');
      await proposedTree('current');
    }
    const remote = refs.split('\n').some((line) => line.endsWith('\t' + remoteRef));
    if (existing || remote) {
      await markPending();
      const pr = await verifyRemote(existing);
      if (pr) return pr;
    } else {
      progress?.('正在读取知识库');
      await git(dir, ['fetch', '--depth=1', '--no-tags', 'origin', target]);
      const tree = await proposedTree('FETCH_HEAD');
      const commit = await commitGitTree(dir, {
        tree,
        parent: 'FETCH_HEAD',
        title: '提交知识草稿：' + v.title,
        login,
      });
      progress?.('正在推送草稿');
      // Preflight failures must not make a purely local draft depend on network access.
      await markPending();
      try {
        await git(dir, ['push', '--force-with-lease=' + remoteRef + ':', 'origin', commit + ':' + remoteRef]);
      } catch (e) {
        if (!(await git(dir, ['ls-remote', '--refs', 'origin', remoteRef]))) throw e;
        const pr = await verifyRemote(await findPull(v.repo, branch));
        if (pr) return pr;
      }
    }
    progress?.('正在创建分享 PR');
    try {
      const url = (
        await github(v.repo, [
          'pr',
          'create',
          '--base',
          base,
          '--head',
          branch,
          '--label',
          'project:' + v.projectId,
          '--title',
          title,
          '--body',
          body,
        ])
      ).trim();
      const number = Number(/\/pull\/(\d+)\/?$/.exec(url)?.[1]);
      if (Number.isSafeInteger(number) && number > 0)
        return {
          number,
          url,
          headRefName: branch,
          isCrossRepository: false,
          baseRefName: base,
          state: 'OPEN',
        };
    } catch (e) {
      const pr = await findPull(v.repo, branch);
      if (!pr) throw e;
      await verifyRemote(pr);
      return pr;
    }
    const pr = await findPull(v.repo, branch);
    if (!pr) throw new Error('无法确认分享 PR。再次发布同一草稿可恢复。');
    await verifyRemote(pr);
    return pr;
  });
}

export async function publish(
  input: Preview | string,
  file?: string,
  progress?: Progress,
): Promise<Submission> {
  const expected = typeof input === 'string' ? null : input;
  const project = await binding(typeof input === 'string' ? input : input.projectDir);
  const selected = typeof input === 'string' ? file : input.file;
  if (!selected) throw new Error('请选择草稿文件。');
  const path = await draftPath(project, selected);
  return locked(await submissionStateFile(project, path, 'lock'), async () => {
    const receipt = expected
      ? expected
      : await readJson<Pick<Preview, 'repo' | 'file' | 'hash' | 'pr'>>(
          await submissionStateFile(project, path, 'preview'),
        );
    const selection = await readSelection(project, path.file).catch((cause) => {
      if (!receipt) throw cause;
      throw new Error('无法读取已预览的内容，请重新预览并确认。' + (cause as Error).message, { cause });
    });
    const v = selection.preview;
    if (
      expected &&
      (!sameWikiProject(expected, v) ||
        expected.hash !== v.hash ||
        expected.id !== v.id ||
        expected.projectDir !== v.projectDir ||
        expected.body !== v.body)
    ) {
      throw new Error('草稿或目标仓库已发生变化，请重新预览并确认。');
    }
    const recordFile = await submissionStateFile(project, path, 'receipt');
    const saved = await readJson<Submission>(recordFile);
    if (saved && sameRepository(saved.repo, v.repo)) {
      const login = await currentLogin();
      checkMemberLogin(project.memberLogin, login);
      if (saved.login.toLowerCase() !== login.toLowerCase())
        throw Error('这份草稿已由其他账号分享。请切回原账号，或用新的草稿标识投稿。');
      if (saved.hash !== v.hash) throw new Error('这份草稿已分享。请用新的草稿标识提交更正，并引用原分享。');
      return saved;
    }
    if (!receipt) throw new Error('请先运行 superwiki draft preview 预览待分享的内容，再执行 publish。');
    if (!sameRepository(receipt.repo, v.repo) || receipt.file !== v.file || receipt.hash !== v.hash)
      throw new Error('草稿、Skill 或目标仓库已发生变化，请重新预览并确认。');
    const intentFile = await submissionStateFile(project, path, 'intent');
    const intent = await readJson<{ branch: string; login: string; repo: string }>(intentFile);
    progress?.('正在确认 GitHub 账号');
    const login = await currentLogin();
    if (!receipt.pr) throw new Error('预览时没有确认分享账号，请重新预览分享目录。');
    if (receipt.pr.login.toLowerCase() !== login.toLowerCase())
      throw new Error('当前 GitHub 账号与预览目录不符，请重新预览。');
    if (path.draftLogin && login.toLowerCase() !== path.draftLogin)
      throw new Error('请使用此个人目录对应的 GitHub 账号分享。');
    if (
      intent &&
      (!sameRepository(intent.repo, project.repo) || intent.login.toLowerCase() !== login.toLowerCase())
    )
      throw new Error('请使用最初发布草稿的 GitHub 账号续办。');
    await checkDraftIdentity(project, v, login);
    const branch = intent?.branch ?? 'submissions/' + login + '/' + v.projectId + '/' + v.id;
    const pr = await recoverOrCreate(selection, branch, login, intentFile, progress);
    const result = {
      login,
      repo: v.repo,
      id: v.id,
      hash: v.hash,
      title: v.title,
      branch,
      number: pr.number,
      url: pr.url,
    };
    await writeJson(recordFile, result);
    return result;
  });
}
