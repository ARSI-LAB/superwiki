import { createHash } from 'node:crypto';
import { createBounty, readBounty } from './activity.js';
import { checkMemberLogin, currentLogin, github } from './adapters.js';
import { local, locked, readJson, sameWikiProject, writeJson } from './local.js';

interface GitHubEntry {
  body: string | null;
  html_url: string;
  user: { login: string } | null;
}

export function agentIssues(dir: string, repo: string, projectId: string, turnId: string) {
  const turn = { repo, projectId, turnId };
  async function forUpdate(number: number) {
    const { item, project } = await readBounty(dir, number);
    if (!sameWikiProject(project, turn)) throw Error('项目绑定已变更，请重新打开。');
    const actor = await currentLogin();
    checkMemberLogin(project.memberLogin, actor);
    return { item, project, actor };
  }
  async function comment(number: number, input: string) {
    const body = input.trimEnd();
    if (!body.trim()) throw Error('回复不能为空。');
    const { project, actor } = await forUpdate(number);
    const hash = createHash('sha256')
      .update(JSON.stringify([actor.toLowerCase(), projectId, turnId, 'comment', number, body]))
      .digest('hex');
    const marker = '<!-- superwiki:chat ' + hash + ' -->';
    const file = await local(project, 'state', 'comment-' + hash + '.json');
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
    return locked(file + '.lock', async () => {
      const last = await readJson<{ url?: string }>(file);
      if (last?.url) return last.url;
      let url = last ? await recover() : undefined;
      if (!url) {
        if (!last) await writeJson(file, {});
        url = await github(repo, ['issue', 'comment', String(number), '--body-file', '-'], {
          input: body + '\n\n' + marker,
        }).catch(async (error) => {
          const existing = await recover().catch(() => undefined);
          if (existing) return existing;
          throw error;
        });
      }
      await writeJson(file, { url });
      return url;
    });
  }
  return {
    create(title: string, body: string) {
      if (!title.trim() || !body.trim()) throw Error('请提供问题标题与正文。');
      return createBounty(dir, { title, body }, turn);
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
