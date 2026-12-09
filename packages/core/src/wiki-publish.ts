import { commitGitTree } from './git-tree.js';
import { currentLogin, defaultHead, git, github, repoSlug, repoURL } from './adapters.js';
import { ensureHumanLabel } from './github-items.js';
import { memberDirectory } from './wiki-format.js';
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
    inbox?: { previousHead?: string; branch?: string };
  },
) {
  const target = repoSlug(options.target);
  const subject = options.title.trim();
  if (!subject || /[\r\n]/.test(subject)) throw Error('请输入单行 PR 标题。');
  await readWikiTree(dir, revision.tree, revision.projectId);
  const login = options.login ?? (await currentLogin());
  const prefix = options.submission ? 'submissions/' + login + '/' : 'wiki-edit/';
  const expectedPrefix = prefix + revision.projectId + '/' + revision.id + '-';
  const branch =
    options.inbox?.branch ?? expectedPrefix + (options.inbox ? 'inbox' : revision.tree.slice(0, 12));
  if (
    !branch.startsWith(expectedPrefix) ||
    !/^(?:inbox|[a-f0-9]{12})$/.test(branch.slice(expectedPrefix.length))
  )
    throw Error('投稿分支与变更组不匹配。');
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
  let expectedHead: string | undefined;
  if (url && options.inbox) {
    const pr = JSON.parse(
      await github(revision.repo, ['pr', 'view', url, '--json', 'state,headRefOid,headRefName']),
    );
    if (!['OPEN', 'MERGED'].includes(pr.state) || pr.headRefName !== branch || !sha(pr.headRefOid))
      throw Error('投稿已关闭或合并，请重新同步。');
    expectedHead = pr.headRefOid;
    if (pr.state === 'OPEN') await git(dir, ['fetch', '--no-tags', pushUrl, ref]);
    const headTree = await git(dir, ['rev-parse', pr.headRefOid + '^{tree}']);
    if (headTree !== revision.tree) {
      if (pr.state !== 'OPEN' || pr.headRefOid !== options.inbox.previousHead)
        throw Error('投稿分支已被修改，请重新预览。');
      const commit = await commitGitTree(dir, {
        tree: revision.tree,
        parent: revision.base,
        previous: pr.headRefOid,
        title: subject,
        login,
      });
      expectedHead = commit;
      await git(dir, [
        'push',
        '--force-with-lease=' + ref + ':' + pr.headRefOid,
        pushUrl,
        commit + ':' + ref,
      ]);
    }
  }
  if (!url) {
    const remote = await git(dir, ['ls-remote', '--refs', pushUrl, ref]);
    if (remote) {
      const oid = remote.split('\t')[0];
      if (!sha(oid)) throw Error('无法校验已有远端分支。');
      expectedHead = oid;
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
      expectedHead = commit;
      await git(dir, ['push', '--force-with-lease=' + ref + ':', pushUrl, commit + ':' + ref]);
    }
    const paths = (
      await git(dir, ['diff', '--no-renames', '--name-only', '-z', revision.base, revision.tree, '--'])
    )
      .split('\0')
      .filter(Boolean);
    const human =
      !sameRepo || paths.some((path) => !path.startsWith(memberDirectory(revision.projectId, login) + '/'));
    // Fork contributors can open a PR even when only a maintainer can apply metadata.
    const canLabel =
      human &&
      (sameRepo ||
        ['ADMIN', 'MAINTAIN', 'WRITE', 'TRIAGE'].includes(
          (
            JSON.parse(
              await github(revision.repo, ['repo', 'view', revision.repo, '--json', 'viewerPermission']),
            ) as { viewerPermission: string }
          ).viewerPermission,
        ));
    if (canLabel) await ensureHumanLabel(revision.repo);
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
        options.description + (human ? '\n\n请维护者认领并审阅此知识变更。' : ''),
        ...(canLabel ? ['--label', 'needs-human'] : []),
        ...(sameRepo || canLabel ? ['--label', 'project:' + revision.projectId] : []),
      ]);
    } catch (error) {
      url = await lookup();
      if (!url) throw error;
    }
  }
  const prNumber = /\/pull\/(\d+)$/.exec(url)?.[1];
  if (!prNumber || url.toLowerCase() !== (repoURL(revision.repo) + '/pull/' + prNumber).toLowerCase())
    throw Error('未能确认 PR 地址，请重试。');
  const headOid = options.inbox ? expectedHead : undefined;
  if (options.inbox) {
    const receipt = JSON.parse(
      await github(revision.repo, ['pr', 'view', prNumber, '--json', 'state,headRefOid,headRefName,body']),
    );
    if (
      !headOid ||
      receipt.headRefName !== branch ||
      receipt.headRefOid !== headOid ||
      !['OPEN', 'MERGED'].includes(receipt.state)
    )
      throw Error('投稿回执与确认的文件差异不一致，请重新预览。');
    if (receipt.state === 'OPEN' && receipt.body !== options.description)
      await github(
        revision.repo,
        [
          'api',
          '--method',
          'PATCH',
          'repos/' + revision.repo + '/pulls/' + prNumber,
          '--input',
          '-',
          '--silent',
        ],
        {
          input: Buffer.from(JSON.stringify({ body: options.description })),
        },
      );
  }
  return { url, branch, base: revision.base, tree: revision.tree, headOid };
}
