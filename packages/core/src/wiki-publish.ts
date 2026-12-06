import { commitGitTree } from './git-tree.js';
import { currentLogin, defaultHead, git, github, repoSlug, repoURL } from './adapters.js';
import { sha } from './local.js';
import { readWikiTree } from './wiki-tree.js';

export interface WikiRevision {
  projectId: string;
  repo: string;
  id: string;
  base: string;
  tree: string;
}

export async function publishWikiRevision(
  dir: string,
  revision: WikiRevision,
  options: {
    title: string;
    target: string;
    description: string;
    login?: string;
    submission?: boolean;
  },
) {
  const target = repoSlug(options.target);
  const subject = options.title.trim();
  if (!subject || /[\r\n]/.test(subject)) throw Error('请输入单行 PR 标题。');
  await readWikiTree(dir, revision.tree, revision.projectId);
  const login = options.login ?? (await currentLogin());
  const prefix = options.submission ? 'submissions/' + login + '/' : 'wiki-edit/';
  const branch = prefix + revision.projectId + '/' + revision.id + '-' + revision.tree.slice(0, 12);
  const ref = 'refs/heads/' + branch;
  const pushUrl = repoURL(target) + '.git';
  const base = await defaultHead(dir);
  const sameRepo = target.toLowerCase() === revision.repo.toLowerCase();
  if (!sameRepo) {
    const network = async (repo: string) => {
      const meta = JSON.parse(await github(repo, ['api', 'repos/' + repo]));
      return (meta.source?.full_name ?? meta.full_name).toLowerCase();
    };
    const [source, destination] = await Promise.all([network(revision.repo), network(target)]);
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
      await github(revision.repo, [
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
        (await git(dir, ['rev-parse', oid + '^{tree}'])) !== revision.tree ||
        (await git(dir, ['rev-parse', oid + '^'])) !== revision.base
      )
        throw Error('远端分支已变化，请先在 GitHub 查看该分支。');
    } else {
      const commit = await commitGitTree(dir, {
        tree: revision.tree,
        parent: revision.base,
        title: subject,
        login,
      });
      await git(dir, ['push', '--force-with-lease=' + ref + ':', pushUrl, commit + ':' + ref]);
    }
    try {
      url = await github(revision.repo, [
        'pr',
        'create',
        '--base',
        base,
        '--head',
        head,
        '--title',
        subject,
        '--body',
        options.description,
        ...(options.submission
          ? ['--label', 'superwiki-submission', '--label', 'project:' + revision.projectId]
          : []),
      ]);
    } catch (error) {
      url = await lookup();
      if (!url) throw error;
    }
  }
  const prNumber = /\/pull\/(\d+)$/.exec(url)?.[1];
  if (!prNumber || url.toLowerCase() !== (repoURL(revision.repo) + '/pull/' + prNumber).toLowerCase())
    throw Error('未能确认 PR 地址，请重试。');
  return { url, branch, base: revision.base, tree: revision.tree };
}
