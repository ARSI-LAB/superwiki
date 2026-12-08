import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { git, type ExperienceConflict, type TreeEdit } from '@superwiki/core';
import { redactExperienceText } from '@superwiki/collector';
import { evidenceAt } from './dream-evidence.js';
import { markdownLinks } from './dream-edits.js';
import { actionPath, formalPath } from './dream-paths.js';
import { digest } from './state.js';
import type { Host } from './github.js';

export interface DreamQuestion {
  id: string;
  title: string;
  body: string;
}
export interface DreamActions {
  questions: DreamQuestion[];
  cases: ExperienceConflict[];
}

export function checkTeamCase(project: string, value: ExperienceConflict, id: string) {
  const list = (v: unknown, n: number) =>
    Array.isArray(v) &&
    v.length >= n &&
    v.length <= 64 &&
    v.every((x) => typeof x === 'string' && x.trim() && x.length <= 16000);
  if (
    !value ||
    !/^tc-[a-f0-9]{24}$/.test(id) ||
    value.id !== id ||
    value.login !== 'team' ||
    value.scope !== 'team' ||
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    value.question.length > 4000 ||
    !list(value.sources, 2) ||
    !list(value.observations, 2) ||
    !list(value.options, 2) ||
    !list(value.targets, 1) ||
    value.targets.some((p) => !formalPath(project, p) || !p.endsWith('.md'))
  )
    throw Error('团队裁决需要双方来源、观察、方案和本项目的正式页面。');
  return value;
}
export function teamCasePath(project: string, id: string) {
  return project + '/curator/conflicts/team/' + id + '.json';
}
function items(body: string, heading: string) {
  const section = body
    .replace(/\r/g, '')
    .split(/^##\s+/m)
    .find(
      (s) =>
        s
          .split('\n')[0]
          ?.replace(/[*：:]/g, '')
          .trim() === heading,
    );
  if (!section) throw Error('待办缺少二级标题「' + heading + '」。');
  const lines = section
    .split('\n')
    .slice(1)
    .filter((s) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(s))
    .map((s) => s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim());
  if (!lines.length) throw Error('「' + heading + '」需要逐行 Markdown 列表。');
  return lines;
}
export async function parseDreamAction(
  path: string,
  body: string,
  project: string,
  isSource: (url: string) => Promise<boolean>,
): Promise<DreamQuestion | ExperienceConflict> {
  const title = /^# ([^\n]+)/.exec(body)?.[1]?.trim();
  if (!title || title.length > 230 || body !== redactExperienceText(body))
    throw Error('待办缺少标题或含敏感信息。');
  if (path.startsWith('questions/')) {
    let supported = false;
    for (const url of markdownLinks(body)) if (await isSource(url)) supported = true;
    if (!supported) throw Error('求证问题缺少可核对的观察来源。');
    return { id: digest([project, path]).slice(0, 24), title, body };
  } else {
    const id = 'tc-' + digest([project, path]).slice(0, 24);
    const targets = items(body, '受影响页面').map((line) => {
      const href = [...markdownLinks(line)][0];
      return (href ?? /\x60([^\x60]+)\x60/.exec(line)?.[1] ?? line).trim();
    });
    if (targets.some((p) => !formalPath(project, p) || !p.endsWith('.md')))
      throw Error('受影响页面须填写 ' + project + '/ 开头的正式 Markdown 文件完整路径，每项只写路径。');
    const dispute = checkTeamCase(
      project,
      {
        id,
        login: 'team',
        scope: 'team',
        question: title,
        observations: items(body, '双方观察'),
        sources: items(body, '来源'),
        options: items(body, '选项'),
        targets,
      },
      id,
    );
    const links = new Set<string>();
    for (const item of dispute.sources) {
      const urls = markdownLinks(item);
      if (!urls.size) throw Error('裁决双方各需可查的来源链接。');
      for (const url of urls) {
        if (!(await isSource(url))) throw Error('裁决来源无效：' + url);
        links.add(url);
      }
    }
    if (links.size < 2) throw Error('裁决需要能区分双方观察的来源。');
    return dispute;
  }
}

export async function readDreamActions(
  dir: string,
  project: string,
  repo: string,
  base: string,
  discussionLinks: ReadonlySet<string>,
): Promise<DreamActions> {
  const questions: DreamQuestion[] = [],
    cases: ExperienceConflict[] = [];
  const active = evidenceAt(dir, repo, project, base);
  for (const kind of ['questions', 'conflicts']) {
    const entries = await readdir(join(dir, kind), { withFileTypes: true }).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
        return [];
      },
    );
    for (const file of entries) {
      if (!file.isFile() || !actionPath(kind + '/' + file.name))
        throw Error('待办需要稳定主题的 Markdown 文件。');
      const body = (await readFile(join(dir, kind, file.name), 'utf8')).replace(/\r\n/g, '\n').trim();
      const action = await parseDreamAction(
        kind + '/' + file.name,
        body,
        project,
        async (link) => discussionLinks.has(link) || (await active(link)),
      );
      if ('targets' in action) cases.push(action);
      else questions.push(action);
    }
  }
  return { questions, cases };
}

export async function retainTeamCases(
  dir: string,
  project: string,
  base: string,
  tree: string,
  cases: ExperienceConflict[],
) {
  const edits: TreeEdit[] = [];
  for (const item of cases) {
    if (await git(dir, ['diff', '--name-only', base, tree, '--', ...item.targets]))
      throw Error('本轮需裁决的页面不能直接发布。');
    let path = teamCasePath(project, item.id);
    const existing = await git(dir, ['ls-tree', base, '--', path]);
    if (existing) {
      const old = checkTeamCase(project, JSON.parse(await git(dir, ['show', base + ':' + path])), item.id);
      if (await git(dir, ['ls-tree', base, '--', project + '/curator/decisions/team/' + item.id + '.md'])) {
        // A new challenge to a merged decision gets its own review and immutable record.
        if (digest(old.sources) === digest(item.sources)) continue;
        item.id = 'tc-' + digest([item.id, item.sources]).slice(0, 24);
        path = teamCasePath(project, item.id);
      } else if (digest(old) === digest(item)) continue;
    }
    edits.push({ path, mode: '100644', body: JSON.stringify(item, null, 2) + '\n' });
  }
  return edits;
}

export async function deliverQuestions(
  host: Pick<Host, 'teamIssues' | 'createQuestion'>,
  project: string,
  questions: DreamQuestion[],
) {
  if (!questions.length) return [];
  const existing = await host.teamIssues();
  const receipts: string[] = [];
  for (const q of questions) {
    const marker = '<!-- superwiki:dream-question ' + project + ' ' + q.id + ' -->';
    const found = existing.find((i) => i.body?.includes(marker) || i.title === q.title);
    const issue = found ?? (await host.createQuestion(q.title, q.body + '\n\n' + marker));
    if (!found) existing.push(issue);
    receipts.push(issue.html_url);
  }
  return receipts;
}
