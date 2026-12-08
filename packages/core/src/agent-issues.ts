import { createHash } from 'node:crypto';
import { createBounty, getBounty } from './activity.js';
import { currentLogin, github } from './adapters.js';

interface GitHubEntry {
  body: string | null;
  html_url: string;
  user: { login: string } | null;
}

export function agentIssues(dir: string, repo: string, projectId: string, turnId: string) {
  const uncertain = new Set<string>();
  const posted = new Map<string, string>();
  async function comment(number: number, body: string) {
    if (!body.trim()) throw Error('回复不能为空。');
    await getBounty(dir, number);
    const hash = createHash('sha256')
      .update(JSON.stringify([projectId, turnId, 'comment', String(number), body]))
      .digest('hex');
    const marker = '<!-- superwiki:chat ' + hash + ' -->';
    const known = posted.get(marker);
    if (known) return known;
    const actor = await currentLogin();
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
  };
}
