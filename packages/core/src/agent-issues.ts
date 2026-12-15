import { createHash } from 'node:crypto';
import { createBounty, readBounty } from './activity.js';
import { checkMemberLogin, currentLogin, github } from './adapters.js';

interface GitHubEntry {
  body: string | null;
  html_url: string;
  user: { login: string } | null;
}

export function agentIssues(dir: string, repo: string, projectId: string, turnId: string) {
  const uncertain = new Set<string>();
  const posted = new Map<string, string>();
  async function forUpdate(number: number) {
    const { item, project } = await readBounty(dir, number);
    if (project.repo.toLowerCase() !== repo.toLowerCase() || project.projectId !== projectId)
      throw Error('项目绑定已变更，请重新打开。');
    const actor = await currentLogin();
    checkMemberLogin(project.memberLogin, actor);
    return { item, actor };
  }
  async function comment(number: number, body: string) {
    if (!body.trim()) throw Error('回复不能为空。');
    const { actor } = await forUpdate(number);
    const hash = createHash('sha256')
      .update(JSON.stringify([projectId, turnId, 'comment', String(number), body]))
      .digest('hex');
    const marker = '<!-- superwiki:chat ' + hash + ' -->';
    const known = posted.get(marker);
    if (known) return known;
    async function recover() {
      const pages: GitHubEntry[][] = JSON.parse(
        await github(repo, [
          'api',
          '--paginate',
          '--slurp',
          'repos/' + repo + '/issues/' + number + '/comments?per_page=100',
        ]),
      );
      return pages
        .flat()
        .find(
          (row) =>
            row.user?.login.toLowerCase() === actor.toLowerCase() && row.body?.trimEnd().endsWith(marker),
        )?.html_url;
    }
    if (uncertain.has(marker)) {
      const url = await recover();
      if (url) return url;
    }
    uncertain.add(marker);
    try {
      const url = await github(repo, ['issue', 'comment', String(number), '--body-file', '-'], {
        input: body.trimEnd() + '\n\n' + marker,
      });
      posted.set(marker, url);
      uncertain.delete(marker);
      return url;
    } catch (error) {
      const existing = await recover().catch(() => undefined);
      if (existing) return existing;
      throw error;
    }
  }
  return {
    create(title: string, body: string) {
      if (!title.trim() || !body.trim()) throw Error('请提供问题标题与正文。');
      return createBounty(dir, { title, body }, turnId);
    },
    comment,
    async setState(number: number, state: 'open' | 'closed') {
      const { item } = await forUpdate(number);
      if ((item.state === 'closed') !== (state === 'closed'))
        await github(repo, ['issue', state === 'closed' ? 'close' : 'reopen', String(number)]);
      return { url: item.url, state };
    },
  };
}
