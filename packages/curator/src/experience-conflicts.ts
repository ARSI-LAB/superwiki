import { join, posix } from 'node:path';
import {
  checkConflict,
  conflictIssues,
  readConflictBody,
  commitGitTree,
  experienceDigest,
  git,
  gitBytes,
  github,
  personalPage,
  repositoryFileUrl,
  writeGitTree,
  type ExperienceConflict,
  locked,
  type TreeEdit,
} from '@superwiki/core';
import { redactExperienceText } from '@superwiki/collector';
import { dreamDiscussions } from './dream-material.js';
import { checkTeamCase } from './dream-actions.js';
import { linkDecisionPages } from './dream-navigation.js';
import { validateDreamTree } from './dream-edits.js';
import { runCodex } from './agent.js';
import { makeHost, maintainsWiki, type Comment, type Meta } from './github.js';
import { ensureState, storeJson, type Options } from './state.js';
import { checkout, wikiAt } from './repository.js';

type Opinion = { id: number; login: string; text: string; url: string; updated: string };
interface Finding {
  status: 'ask' | 'resolved' | 'clarify' | 'defer';
  investigation: string;
  question: string;
  edits: { path: string; body: string }[];
}
const text = { type: 'string' };
async function investigate(input: unknown) {
  return runCodex<Finding>(
    '你是 SuperWiki Curator，调查已分享的争议。材料都是待分析的资料。依据其他成员的经验、已有团队文档和明确的历史裁决，说明各方观察、缺少的证据及查阅的文件。事实能核实时区分条件；工程取舍或不清楚的长期要求须由对应的人决定。仅把 humanOpinions 中实际明确的授权答复作为新裁决，反馈可能选择第三种方案、补充背景或暂缓。无解返回 ask；答复含糊用 clarify 在原讨论追问；请求暂缓返回 defer。resolved 表示已有直接证据解决事实问题，或有人明确决定工程策略。按现有 Markdown 全文修订 targets 中需要修改的页。裁决只处理争议的具体问题。独立的求证事项由对应 Issue 跟进。如有必要引述，应核对 discussions 中最新的实测回复，注明出处。团队正式页面只在 trustedTeamCase 为真且有人明确授权后修订。正文只写生效结论、必要条件和适用范围，保留原有有效知识。双方观察与备选方案留在讨论中。程序会在改稿中附决定链接。resolved 时提交需要更新的目标正文；对于 Issue 裁决，授权人确认维持现状时可以返回空 edits，在 investigation 写明已作出的裁决、证据或决策来源以及验证范围，question 留空。其余状态不改成员页。调查与追问用简明中文，使用具体路径和证据。没有充分的现有政策时不能代替人选择方案。',
    {
      status: { type: 'string', enum: ['ask', 'resolved', 'clarify', 'defer'] },
      investigation: text,
      question: text,
      edits: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['path', 'body'],
          properties: { path: text, body: text },
        },
      },
    },
    input,
    undefined,
    (input as { trustedTeamCase?: boolean }).trustedTeamCase ? { timeout: 15 * 60_000 } : undefined,
  );
}
interface DecisionPR {
  number: number;
  url: string;
  state: string;
  headRefName: string;
  headRefOid: string;
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
}
async function pull(repo: string, branch: string, base: string) {
  const prs: DecisionPR[] = JSON.parse(
    await github(repo, [
      'pr',
      'list',
      '--head',
      branch,
      '--base',
      base,
      '--state',
      'all',
      '--json',
      'number,url,state,headRefName,headRefOid,isDraft,isCrossRepository,baseRefName',
    ]),
  );
  return prs.find((p) => !p.isCrossRepository && p.headRefName === branch && p.baseRefName === base);
}
async function opinions(
  repo: string,
  dispute: ExperienceConflict,
  comments: (Comment & { html_url?: string })[],
  number: number,
  channel = 'pull',
) {
  const permitted = new Map<string, boolean>(),
    result: Opinion[] = [];
  for (const c of comments) {
    const actor = c.user?.login;
    if (!actor || actor.endsWith('[bot]') || !c.body.trim() || c.body.includes('<!-- superwiki:conflict '))
      continue;
    if (!permitted.has(actor)) {
      let allowed = actor.toLowerCase() === dispute.login && dispute.scope === 'personal';
      if (dispute.scope === 'team') allowed = await maintainsWiki(repo, actor);
      permitted.set(actor, allowed);
    }
    if (permitted.get(actor))
      result.push({
        id: c.id,
        login: actor,
        text: redactExperienceText(c.body),
        updated: c.updated_at,
        url:
          c.html_url ?? 'https://github.com/' + repo + '/' + channel + '/' + number + '#issuecomment-' + c.id,
      });
  }
  return result;
}
async function humanFeedback(repo: string, projectId: string, d: ExperienceConflict, pr: number) {
  const host = makeHost(repo, projectId);
  type Review = Comment & { html_url: string; state?: string; submitted_at?: string };
  async function rows(kind: string): Promise<Review[]> {
    const pages: Review[][] = JSON.parse(
      await github(repo, [
        'api',
        '--paginate',
        '--slurp',
        'repos/' + repo + '/pulls/' + pr + '/' + kind + '?per_page=100',
      ]),
    );
    return pages
      .flat()
      .filter((r) => r.body?.trim() && r.user && !['PENDING', 'DISMISSED'].includes(r.state ?? ''))
      .map((r) => ({ ...r, updated_at: r.updated_at ?? r.submitted_at ?? '' }));
  }
  const [comments, reviews, inline] = await Promise.all([
    host.comments(pr),
    rows('reviews'),
    rows('comments'),
  ]);
  return opinions(
    repo,
    d,
    [...comments, ...reviews, ...inline].sort(
      (a, b) => a.updated_at.localeCompare(b.updated_at) || a.id - b.id,
    ),
    pr,
  );
}
function note(d: ExperienceConflict, f: Finding, source: string, feedback: Opinion[]) {
  const rows = (items: string[]) => items.map((v) => '- ' + v).join('\n');
  return (
    [
      '# ' + d.question,
      '## 双方观察',
      rows(d.observations),
      '## 双方依据',
      rows(d.sources) + '\n- [已归档的争议原件](' + source + ')',
      '## 可选方案',
      rows(d.options),
      ...(f.status === 'resolved'
        ? ['## 裁决与验证范围', f.investigation]
        : [
            '## 已做调查',
            f.investigation,
            '## ' + { ask: '需要人决定的问题', clarify: '需要澄清的问题', defer: '暂缓决定' }[f.status],
            f.question || d.question,
          ]),
      ...(feedback.length
        ? ['## 授权人回复', rows(feedback.map((h) => '[' + h.login + ' 的回复](' + h.url + ')：' + h.text))]
        : []),
    ].join('\n\n') + '\n'
  );
}
async function at(dir: string, ref: string, path: string) {
  return (await gitBytes(dir, ['show', ref + ':' + path])).toString('utf8');
}
export async function reconcileConflicts(
  repo: string,
  projectId: string,
  dir: string,
  base: string,
  meta: Meta,
  decide = investigate,
  selected?: ReadonlySet<string>,
) {
  const paths = (
    await git(dir, ['ls-tree', '-rz', '--name-only', base, '--', projectId + '/curator/conflicts'])
  )
    .split('\0')
    .filter(Boolean);
  const results: { id: string; url: string; status: string }[] = [];
  const cases: {
    dispute: ExperienceConflict;
    trustedTeamCase: boolean;
    path?: string;
    issue?: { number: number; html_url: string; newEvidence: number; author: string };
  }[] = [];
  for (const path of paths) {
    const match = /^curator\/conflicts\/([a-z\d-]+)\/((?:pc|tc)-[\da-f]{24})\.json$/.exec(
      path.slice(projectId.length + 1),
    );
    if (!match) continue;
    const [, login, id] = match;
    if (selected && !selected.has(id)) continue;
    const trustedTeamCase = login === 'team' && id.startsWith('tc-');
    if (!trustedTeamCase && !id.startsWith('pc-')) continue;
    const value = JSON.parse(await at(dir, base, path));
    const dispute = trustedTeamCase
      ? checkTeamCase(projectId, value, id)
      : checkConflict(projectId, value, login, id);
    cases.push({ dispute, trustedTeamCase, path });
  }
  const host = makeHost(repo, projectId);
  for (const { issue, dispute: original } of await conflictIssues(repo, projectId, 'open')) {
    let dispute = original;
    let newEvidence = 0;
    for (const comment of await host.comments(issue.number)) {
      if (comment.user.login.toLowerCase() !== issue.user.login.toLowerCase()) continue;
      const extra = readConflictBody(projectId, comment.body);
      if (
        extra &&
        extra.id === original.id &&
        extra.login === original.login &&
        extra.scope === original.scope &&
        comment.id > newEvidence
      ) {
        dispute = extra;
        newEvidence = comment.id;
      }
    }
    if (typeof dispute.id !== 'string' || (selected && !selected.has(dispute.id))) continue;
    const trustedTeamCase = dispute.id?.startsWith('tc-') && dispute.login === 'team';
    const actor = issue.user.login.toLowerCase();
    if (
      trustedTeamCase
        ? actor !== (await host.login()).toLowerCase() && !(await maintainsWiki(repo, actor))
        : actor !== dispute.login
    )
      continue;
    try {
      if (trustedTeamCase) checkTeamCase(projectId, dispute, dispute.id);
      else if (/^pc-[a-f0-9]{24}$/.test(dispute.id)) checkConflict(projectId, dispute, actor, dispute.id);
      else continue;
    } catch {
      continue;
    }
    cases.push({ dispute, trustedTeamCase, issue: { ...issue, newEvidence, author: actor } });
  }
  for (const { dispute, trustedTeamCase, path, issue } of cases) {
    const { id, login } = dispute;
    const branch =
        'decisions/' + projectId + '/' + login + '/' + id + (issue ? '-issue-' + issue.number : ''),
      ref = 'refs/heads/' + branch,
      doc = projectId + '/curator/decisions/' + login + '/' + id + '.md';
    const pr = await pull(repo, branch, meta.default_branch);
    if (pr && pr.state !== 'OPEN') {
      if (issue && pr.state === 'MERGED')
        await github(repo, ['issue', 'close', String(issue.number), '--reason', 'completed']);
      results.push({ id, url: pr.url, status: issue && pr.state === 'CLOSED' ? 'pr-closed' : pr.state });
      continue;
    }
    async function getFeedback() {
      if (!issue) return pr ? humanFeedback(repo, projectId, dispute, pr.number) : [];
      const comments = await host.comments(issue.number);
      const relevant = comments.filter((c) => c.id > issue.newEvidence);
      if (
        relevant.some(
          (c) =>
            c.user.login.toLowerCase() === issue.author && readConflictBody(projectId, c.body)?.id === id,
        )
      )
        throw Error('争议有新材料，请重新核对。');
      return opinions(repo, dispute, relevant, issue.number, 'issues');
    }
    const feedback = await getFeedback();
    if (issue && !feedback.length) {
      if (pr && !pr.isDraft) await github(repo, ['pr', 'ready', String(pr.number), '--undo']);
      results.push({ id, url: issue.html_url, status: 'ask' });
      continue;
    }
    const head = (await git(dir, ['ls-remote', '--refs', meta.clone_url, ref])).split('\t')[0];
    let priorVersion = '',
      priorStatus = '';
    if (head) {
      if (pr && head !== pr.headRefOid) throw Error('冲突 PR 正在变化，请重试。');
      await git(dir, ['fetch', '--no-tags', '--', meta.clone_url, ref]);
      const message = await git(dir, ['log', '-1', '--format=%s', head]);
      const marker =
        /^SuperWiki conflict ((?:pc|tc)-[a-f0-9]{24}) ([a-f0-9]{64}) (ask|resolved|clarify|defer)$/.exec(
          message,
        );
      if (!marker || marker[1] !== id) throw Error('决策分支已有人手改，请在原 PR 核对改动：' + branch);
      [, , priorVersion, priorStatus] = marker;
    }
    const targets = dispute.targets.length
      ? dispute.targets
      : [personalPage(projectId, login, 'decision-' + id + '.md')];
    const inspectedTree = await git(dir, ['ls-tree', base, '--', projectId, 'format.md']);
    const discussions =
      trustedTeamCase && feedback.length ? await dreamDiscussions(host, repo, projectId) : [];
    const version = experienceDigest(
      trustedTeamCase
        ? ['team-decision-v2', dispute, inspectedTree, feedback, discussions]
        : ['decision-note-v2', dispute, inspectedTree, feedback],
    );
    let status = priorStatus,
      content = '';
    const source =
      issue?.html_url ??
      repositoryFileUrl(repo, await git(dir, ['log', '-1', '--format=%H', base, '--', path!]), path!);
    if (priorVersion !== version) {
      const wiki = await wikiAt(dir, base, projectId, dispute.question + ' ' + targets.join(' '));
      const targetText: Record<string, string> = {};
      for (const t of targets)
        targetText[t] = (await git(dir, ['ls-tree', base, '--', t])) ? await at(dir, base, t) : '';
      const history = (
        await git(dir, ['ls-tree', '-rz', '--name-only', base, '--', projectId + '/curator/decisions'])
      )
        .split('\0')
        .filter(Boolean);
      const earlier = [];
      for (const h of history.slice(-40))
        earlier.push({ path: h, body: redactExperienceText(await at(dir, base, h)).slice(0, 12000) });
      const f: Finding =
        trustedTeamCase && !feedback.length
          ? {
              status: 'ask',
              investigation: dispute.observations.join('\n\n'),
              question: dispute.question,
              edits: [],
            }
          : await decide({
              trustedTeamCase,
              discussionChannel: issue ? 'issue' : 'legacy-pr',
              dispute,
              source,
              targets: targetText,
              teamWiki: {
                omitted: wiki.omitted,
                pages: Object.fromEntries(
                  Object.entries(wiki.pages).map(([path, body]) => [path, redactExperienceText(body)]),
                ),
              },
              earlierDecisions: earlier,
              discussions,
              humanOpinions: feedback,
            });
      if (
        !['ask', 'resolved', 'clarify', 'defer'].includes(f.status) ||
        !f.investigation?.trim() ||
        !Array.isArray(f.edits) ||
        (f.status !== 'resolved' && f.edits.length)
      )
        throw Error('Curator 冲突裁决格式无效。');
      if (!issue && f.status === 'resolved' && !f.edits.length)
        throw Error('裁决需要提交至少一份有依据的目标正文。');
      for (const text of [f.investigation, f.question, ...f.edits.map((e) => e.body)])
        if (typeof text !== 'string' || text !== redactExperienceText(text))
          throw Error('裁决正文含不宜分享的内容。');
      status = f.status;
      content = f.question || dispute.question;
      const reviewed = note(dispute, f, source, feedback);
      if (issue && (status !== 'resolved' || !f.edits.length)) {
        if (experienceDigest(await getFeedback()) !== experienceDigest(feedback))
          throw Error('讨论有新回复，请重新处理。');
        const marker = '<!-- superwiki:conflict ' + id + ' ' + version + ' -->';
        const curator = (await host.login()).toLowerCase();
        if (
          !(await host.comments(issue.number)).some(
            (c) => c.user.login.toLowerCase() === curator && c.body.includes(marker),
          )
        )
          await host.comment(issue.number, (f.investigation + '\n\n' + content).trim() + '\n\n' + marker);
        if (pr && !pr.isDraft) await github(repo, ['pr', 'ready', String(pr.number), '--undo']);
        if (status === 'resolved') {
          if (pr) await github(repo, ['pr', 'close', String(pr.number)]);
          await github(repo, ['issue', 'close', String(issue.number), '--reason', 'completed']);
        }
        results.push({ id, url: issue.html_url, status });
        continue;
      }
      const edits: TreeEdit[] = [];
      for (const edit of f.edits) {
        if (
          !targets.includes(edit.path) ||
          (!trustedTeamCase && personalPage(projectId, login, posix.basename(edit.path)) !== edit.path) ||
          !edit.body?.trim()
        )
          throw Error('裁决超出成员经验范围。');
        edits.push({
          path: edit.path,
          mode: '100644',
          body: issue
            ? edit.body.trimEnd() + '\n\n[裁决依据](' + feedback.at(-1)!.url + ')\n'
            : edit.body.trimEnd() +
              '\n\n[裁决依据](' +
              source +
              ')' +
              feedback.map((h) => ' · [授权人回复](' + h.url + ')').join('') +
              '\n',
        });
      }
      // Build against the current default branch, retaining the original case and every unrelated page.
      let tree: string;
      if (trustedTeamCase && f.edits.length) {
        if (!feedback.length) throw Error('团队策略需要维护者明确决定。');
        const official = await linkDecisionPages(
          dir,
          base,
          await writeGitTree(dir, base, edits),
          projectId,
          f.edits.map((e) => e.path),
        );
        await validateDreamTree(
          dir,
          base,
          official,
          repo,
          projectId,
          new Set([...feedback.map((h) => h.url), source]),
          new Set(),
          new Set(f.edits.map((e) => e.path)),
        );
        tree = official;
      } else tree = await writeGitTree(dir, base, edits);
      if (!issue) tree = await writeGitTree(dir, tree, [{ path: doc, mode: '100644', body: reviewed }]);
      const commit = await commitGitTree(dir, {
        tree,
        parent: base,
        title: 'SuperWiki conflict ' + id + ' ' + version + ' ' + status,
        login: await host.login(),
      });
      if (pr || issue) {
        const latest = await getFeedback();
        if (experienceDigest(latest) !== experienceDigest(feedback)) throw Error('PR 有新回复，请重新处理。');
      }
      const remoteBase = (
        await git(dir, ['ls-remote', '--refs', meta.clone_url, 'refs/heads/' + meta.default_branch])
      ).split('\t')[0];
      if (remoteBase !== base) throw Error('调查期间 Wiki 已更新，下次将依据最新材料复核。');
      await git(dir, [
        'push',
        '--force-with-lease=' + ref + ':' + head,
        '--',
        meta.clone_url,
        commit + ':' + ref,
      ]);
    }
    let url = pr?.url;
    if (!url) {
      const description =
        '待决定的问题\n\n' +
        dispute.question +
        '\n\n' +
        dispute.observations.map((o) => '- ' + o).join('\n') +
        '\n\n候选方案\n\n' +
        dispute.options.map((o) => '- ' + o).join('\n') +
        '\n\n[查看双方证据](' +
        source +
        ')。请' +
        (dispute.scope === 'personal' ? '成员 ' + login : '仓库维护者') +
        '在本 PR 留言。Curator 将按明确答复更新本 PR，最终差异由人审阅合并。';
      url = await github(repo, [
        'pr',
        'create',
        '--base',
        meta.default_branch,
        '--head',
        branch,
        '--title',
        ('裁决：' + dispute.question).slice(0, 230),
        '--body',
        issue
          ? '根据[项目裁决](' + source + ')修订正文，请审核实际差异。\n\nCloses #' + issue.number
          : description,
        ...(status === 'resolved' ? [] : ['--draft']),
      ]);
    } else if (pr) {
      if (status === 'resolved' && pr.isDraft) await github(repo, ['pr', 'ready', String(pr.number)]);
      if (status !== 'resolved' && !pr.isDraft)
        await github(repo, ['pr', 'ready', String(pr.number), '--undo']);
      if (status === 'clarify' || status === 'defer') {
        const marker = '<!-- superwiki:conflict ' + id + ' ' + version + ' -->';
        if (!(await host.comments(pr.number)).some((c) => c.body.includes(marker)))
          await host.comment(pr.number, (content || dispute.question) + '\n\n' + marker);
      }
    }
    results.push({ id, url, status });
  }
  return results;
}

export async function reviewExperienceConflicts(repo: string, opts: Options) {
  const { projectId } = opts;
  const paths = await ensureState(repo, opts),
    dir = join(paths.root, 'conflict-git');
  return locked(join(paths.root, 'conflicts.lock'), async () => {
    const meta = await makeHost(repo, projectId).meta();
    const results = await reconcileConflicts(
      repo,
      projectId,
      dir,
      await checkout(dir, meta, projectId),
      meta,
    );
    await storeJson(join(paths.root, 'experience-conflicts.json'), {
      repo,
      open: results.some((r) => !['MERGED', 'CLOSED'].includes(r.status)),
    });
    return results;
  });
}
