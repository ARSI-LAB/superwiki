import { commitGitTree } from './git-tree.js';
import { checkMemberLogin, currentLogin, defaultHead, git, github, repoSlug, repoURL } from './adapters.js';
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

interface WikiPull {
  url: string;
  branch: string;
  login?: string;
  headOid?: string;
}

interface WikiReceipt extends WikiPull {
  base: string;
  tree: string;
  previousHead?: string;
}

function matchesRevision(actual: string, revision: { tree: string; base: string }, previousHead?: string) {
  const expected = revision.tree + ' ' + revision.base;
  return (
    actual === expected ||
    (!!previousHead &&
      sha(previousHead) &&
      previousHead !== revision.base &&
      actual === expected + ' ' + previousHead)
  );
}

function pullNumber(repo: string, url: string) {
  const number = /\/pull\/(\d+)$/.exec(url)?.[1];
  if (!number || url.toLowerCase() !== (repoURL(repo) + '/pull/' + number).toLowerCase())
    throw Error('未能确认 PR 地址，请重试。');
  return number;
}

export class ClosedWikiPull extends Error {
  constructor(readonly number: string) {
    super('此 PR 已关闭且未合并，请在 GitHub 核对后重试。');
  }
}

// Check the same repository, base and source branch before reading edits,
// advancing a submission or accepting a receipt. Only status polling can
// consume a closed, unmerged PR.
export async function readWikiPull(
  dir: string,
  repo: string,
  pushRepo: string,
  receipt: WikiPull,
  baseBranch?: string,
  includeClosed = false,
) {
  const target = repoSlug(pushRepo);
  const number = pullNumber(repo, receipt.url);
  const base = baseBranch ?? (await defaultHead(dir));
  const pr = JSON.parse(
    await github(repo, [
      'pr',
      'view',
      number,
      '--json',
      'url,state,baseRefName,headRefName,headRefOid,isCrossRepository,headRepositoryOwner,headRepository,author,body',
    ]),
  );
  if (pr.state === 'CLOSED' && !includeClosed) throw new ClosedWikiPull(number);
  const owner = pr.headRepositoryOwner?.login;
  const name = pr.headRepository?.name;
  if (
    !['OPEN', 'MERGED', 'CLOSED'].includes(pr.state) ||
    pr.url?.toLowerCase() !== receipt.url.toLowerCase() ||
    (receipt.login && pr.author?.login?.toLowerCase() !== receipt.login.toLowerCase()) ||
    pr.baseRefName !== base ||
    pr.headRefName !== receipt.branch ||
    pr.isCrossRepository !== (target.toLowerCase() !== repo.toLowerCase()) ||
    !owner ||
    !name ||
    (owner + '/' + name).toLowerCase() !== target.toLowerCase() ||
    !sha(pr.headRefOid) ||
    (receipt.headOid && receipt.headOid !== pr.headRefOid)
  )
    throw Error('无法核对 PR 的仓库、成员、目标分支或提交，请重新预览。');
  return {
    state: pr.state as 'OPEN' | 'MERGED' | 'CLOSED',
    headRefOid: pr.headRefOid as string,
    body: pr.body as string,
    number,
  };
}

export async function verifyWikiReceipt(
  dir: string,
  repo: string,
  pushRepo: string,
  receipt: WikiReceipt,
  baseBranch?: string,
) {
  const pr = await readWikiPull(dir, repo, pushRepo, receipt, baseBranch);

  const ref = 'refs/heads/' + receipt.branch;
  const pushUrl = repoURL(pushRepo) + '.git';
  if (pr.state === 'OPEN') {
    const remote = await git(dir, ['ls-remote', '--refs', pushUrl, ref]);
    if (remote !== pr.headRefOid + '\t' + ref) throw Error('PR 来源分支已变化，请重新预览。');
  }
  // The source branch may have been deleted after merge. Check the original PR head, not the merge tree.
  const version = () => git(dir, ['show', '--no-patch', '--format=%T %P', pr.headRefOid]);
  const actual = await version().catch(async () => {
    const source = pr.state === 'OPEN' ? [pushUrl, ref] : ['origin', 'refs/pull/' + pr.number + '/head'];
    await git(dir, ['fetch', '--no-write-fetch-head', '--no-tags', ...source]);
    return version();
  });
  if (!matchesRevision(actual, receipt, receipt.previousHead))
    throw Error('PR 的文件差异与预览不一致，请重新预览。');
  return { head: pr.headRefOid, merged: pr.state === 'MERGED' };
}

export async function publishWikiRevision(
  dir: string,
  revision: WikiRevision,
  options: {
    title: string;
    target: string;
    description: string;
    login?: string;
    memberLogin?: string;
    submission?: boolean;
    inbox?: { previousHead?: string; branch?: string; url?: string };
  },
) {
  const target = repoSlug(options.target);
  const subject = options.title.trim();
  if (!subject || /[\r\n]/.test(subject)) throw Error('请输入单行 PR 标题。');
  await readWikiTree(dir, revision.tree, revision.projectId);
  const login = options.login ?? (await currentLogin());
  checkMemberLogin(options.memberLogin, login);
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
        // A retargeted Wiki PR must be checked before attempting to create another one.
        '--json',
        'url,headRefName,isCrossRepository,headRepositoryOwner,headRepository',
      ]),
    );
    const match = rows.find(
      (p) =>
        p.headRefName === branch &&
        (sameRepo
          ? !p.isCrossRepository
          : (p.headRepositoryOwner?.login + '/' + p.headRepository?.name).toLowerCase() ===
            target.toLowerCase()),
    );
    if (rows.length && !match?.url) throw Error('无法核对同名 PR 的来源仓库，请在 GitHub 核对后重试。');
    if (
      options.inbox &&
      (rows.length > 1 ||
        (options.inbox.url && match?.url?.toLowerCase() !== options.inbox.url.toLowerCase()))
    )
      throw Error('无法核对原投稿对应的 PR，请在 GitHub 核对后重试。');
    return match?.url;
  };
  async function updateInbox(previous: string) {
    if (previous !== options.inbox?.previousHead) throw Error('投稿分支已被修改，请重新预览。');
    const commit = await commitGitTree(dir, {
      tree: revision.tree,
      parent: revision.base,
      previous,
      title: subject,
      login,
    });
    await git(dir, ['push', '--force-with-lease=' + ref + ':' + previous, pushUrl, commit + ':' + ref]);
    return commit;
  }
  let url = await lookup();
  let expectedHead: string | undefined;
  if (url && options.inbox) {
    const pr = await readWikiPull(dir, revision.repo, target, { url, branch, login }, base);
    expectedHead = pr.headRefOid;
    if (pr.state === 'OPEN') await git(dir, ['fetch', '--no-tags', pushUrl, ref]);
    const headTree = await git(dir, ['rev-parse', pr.headRefOid + '^{tree}']);
    if (headTree !== revision.tree) {
      if (pr.state !== 'OPEN') throw Error('投稿分支已被修改，请重新预览。');
      expectedHead = await updateInbox(pr.headRefOid);
    }
  }
  if (!url) {
    const remote = await git(dir, ['ls-remote', '--refs', pushUrl, ref]);
    if (remote) {
      const oid = remote.split('\t')[0];
      if (!sha(oid)) throw Error('无法校验已有远端分支。');
      expectedHead = oid;
      await git(dir, ['fetch', '--no-write-fetch-head', '--no-tags', pushUrl, ref]);
      const version = await git(dir, ['show', '--no-patch', '--format=%T %P', oid]);
      if (!matchesRevision(version, revision, options.inbox?.previousHead)) {
        if (!options.inbox) throw Error('远端分支已变化，请先在 GitHub 查看该分支。');
        expectedHead = await updateInbox(oid);
      }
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
  const result = { url, branch, base: revision.base, tree: revision.tree, headOid: expectedHead };
  if (options.inbox) {
    if (!expectedHead) throw Error('投稿回执与确认的文件差异不一致，请重新预览。');
    const receipt = await readWikiPull(
      dir,
      revision.repo,
      target,
      { url, branch, login, headOid: expectedHead },
      base,
    );
    if (receipt.state === 'OPEN' && receipt.body !== options.description)
      await github(
        revision.repo,
        [
          'api',
          '--method',
          'PATCH',
          'repos/' + revision.repo + '/pulls/' + receipt.number,
          '--input',
          '-',
          '--silent',
        ],
        {
          input: Buffer.from(JSON.stringify({ body: options.description })),
        },
      );
  } else {
    result.headOid = (await verifyWikiReceipt(dir, revision.repo, target, result, base)).head;
  }
  return result;
}
