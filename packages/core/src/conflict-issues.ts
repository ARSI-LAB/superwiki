import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { locked, readJson, writeJson } from './local.js';
import { ensureHumanLabel, hasLabel } from './github-items.js';
import { github } from './adapters.js';
import { projectId } from './wiki-format.js';
import type { ExperienceConflict } from './personal-experience.js';

interface IssueRow {
  number: number;
  html_url: string;
  title: string;
  body: string;
  state: string;
  updated_at?: string;
  labels: { name: string }[];
  assignees: { login: string }[];
  user: { login: string };
  pull_request?: unknown;
}

export function conflictIssueTitle(question: string, introduction = '') {
  const placeholder = /^(?:待决问题|待裁决问题|争议问题|裁决问题|知识冲突|争议|冲突|裁决|问题)[：:？?。]?$/;
  let title = question.trim();
  if (placeholder.test(title)) {
    // Older Manager notes put the question between the scope line and the evidence sections.
    const paragraph = introduction.trim().split(/\r?\n\s*\r?\n/)[0] ?? '';
    title = paragraph.replace(/\r?\n/g, ' ').trim();
    if (!/[?？]|是否|应否|如何|哪[个种一]|还是/.test(title)) title = '';
  }
  if (!title || placeholder.test(title) || /[\r\n]/.test(title) || title.length > 230)
    throw Error('请在争议标题中写出对象和需要裁决的具体问题，再重新整理。');
  return title;
}

export function conflictIssueBody(project: string, d: ExperienceConflict) {
  const rows = (items: string[]) => items.map((s) => '- ' + s.trim().replace(/\r?\n/g, '\n  ')).join('\n');
  return [
    '## 待决问题',
    d.question.trim().replace(/\r?\n/g, '\n  '),
    '## 双方观察',
    rows(d.observations),
    '## 来源依据',
    rows(d.sources),
    '## 可选方案',
    rows(d.options),
    '## 受影响的正文',
    rows(d.targets) || '由成员决定是否新增经验。',
    '请在此 Issue 回复。需要修改正文时，Curator 将提交 PR 供审核。',
    '<!-- superwiki:decision ' + [projectId(project), d.id, d.login, d.scope].join(' ') + ' -->',
  ].join('\n\n');
}
export function readConflictBody(project: string, body: string) {
  const block = body.replace(/\r\n/g, '\n').trimEnd();
  const sections = block.split(/^## (?:待决问题|双方观察|来源依据|可选方案|受影响的正文)\n\n/gm);
  if (sections.length !== 6 || sections[0] !== '') return;
  const tail = sections[5]!.split('\n\n请在此 Issue 回复。');
  const marker =
    /^<!-- superwiki:decision ([a-z\d_-]+) ((?:tc|pc)-[a-f\d]{24}) ([a-z\d-]+) (team|personal) -->$/.exec(
      block.split('\n').at(-1)!,
    );
  if (!marker || marker[1] !== projectId(project) || tail.length !== 2) return;
  const rows = (s: string) =>
    s
      .trimEnd()
      .split(/^- /m)
      .slice(1)
      .map((v) => v.trimEnd().replace(/\n  /g, '\n'));
  const result: ExperienceConflict = {
    id: marker[2]!,
    login: marker[3]!,
    scope: marker[4] as ExperienceConflict['scope'],
    question: sections[1]!.trimEnd().replace(/\n  /g, '\n'),
    observations: rows(sections[2]!),
    sources: rows(sections[3]!),
    options: rows(sections[4]!),
    targets: rows(tail[0]!),
  };
  if (conflictIssueBody(project, result) === block) return result;
}
export async function conflictIssues(repo: string, project: string, state: 'open' | 'all', creator?: string) {
  const endpoint =
    'repos/' +
    repo +
    '/issues?per_page=100&state=' +
    state +
    (creator ? '&creator=' + encodeURIComponent(creator) : '');
  const pages: IssueRow[][] = JSON.parse(await github(repo, ['api', '--paginate', '--slurp', endpoint]));
  const found = [];
  for (const issue of pages.flat()) {
    if (issue.pull_request || !issue.body || !issue.user?.login) continue;
    const dispute = readConflictBody(project, issue.body);
    if (dispute) found.push({ issue, dispute });
  }
  return found;
}
export async function shareConflictIssue(
  repo: string,
  project: string,
  dispute: ExperienceConflict,
  login: string,
  stateDir: string,
) {
  // The Issues list can lag behind a successful POST. Keep only the number,
  // then read the canonical item before reusing it, even across worker restarts.
  const key = createHash('sha256')
    .update(JSON.stringify([repo.toLowerCase(), project, login.toLowerCase(), dispute.id]))
    .digest('hex');
  const file = join(stateDir, 'decision-' + key + '.json');
  return locked(file + '.lock', async () => {
    const number = await readJson<number>(file);
    let existing: IssueRow | undefined;
    if (number !== null) {
      if (!Number.isSafeInteger(number) || number < 1) throw Error('裁决回执无效。');
      const item: IssueRow = JSON.parse(await github(repo, ['api', 'repos/' + repo + '/issues/' + number]));
      if (
        item.number !== number ||
        item.pull_request ||
        item.user.login.toLowerCase() !== login.toLowerCase() ||
        readConflictBody(project, item.body ?? '')?.id !== dispute.id
      )
        throw Error('原裁决 Issue 已变化，请核对。');
      if (item.state === 'open' || item.body === conflictIssueBody(project, dispute)) existing = item;
    }
    if (!existing) {
      const matches = (await conflictIssues(repo, project, 'all')).filter(
        (r) => r.dispute.id === dispute.id && r.issue.user.login.toLowerCase() === login.toLowerCase(),
      );
      existing = (
        matches.find((r) => r.issue.state === 'open') ??
        matches.find((r) => conflictIssueBody(project, r.dispute) === conflictIssueBody(project, dispute))
      )?.issue;
    }
    const issue = await publishConflict(repo, project, dispute, login, existing);
    if (issue.number !== number) await writeJson(file, issue.number);
    return issue;
  });
}

async function publishConflict(
  repo: string,
  project: string,
  dispute: ExperienceConflict,
  login: string,
  existing?: IssueRow,
) {
  if (existing && existing.body.replace(/\r\n/g, '\n').trimEnd() === conflictIssueBody(project, dispute))
    return existing;
  const body = conflictIssueBody(project, dispute);
  if (body.length > 65536) throw Error('争议内容超过 GitHub Issue 长度限制，请缩短后重试。');
  if (existing) {
    const endpoint = 'repos/' + repo + '/issues/' + existing.number + '/comments';
    const pages: { body: string; user: { login: string } }[][] = JSON.parse(
      await github(repo, ['api', '--paginate', '--slurp', endpoint + '?per_page=100']),
    );
    if (!pages.flat().some((c) => c.user.login.toLowerCase() === login.toLowerCase() && c.body === body))
      await github(repo, ['api', '--method', 'POST', endpoint, '--input', '-'], {
        input: JSON.stringify({ body }),
      });
    return existing;
  }
  await ensureHumanLabel(repo);
  const issue: IssueRow = JSON.parse(
    await github(repo, ['api', '--method', 'POST', 'repos/' + repo + '/issues', '--input', '-'], {
      input: JSON.stringify({
        title: conflictIssueTitle(dispute.question),
        body,
        labels: ['project:' + project, 'needs-human'],
        assignees: dispute.scope === 'personal' ? [dispute.login] : [],
      }),
    }),
  );
  const owners = issue.assignees.map((a) => a.login.toLowerCase());
  if (
    !hasLabel(issue, 'project:' + project) ||
    !hasLabel(issue, 'needs-human') ||
    (dispute.scope === 'personal'
      ? owners.length !== 1 || owners[0] !== dispute.login.toLowerCase()
      : owners.length !== 0)
  )
    throw Error('GitHub 已创建裁决 Issue，但未确认人工分派，请核对 ' + issue.html_url);
  return issue;
}
