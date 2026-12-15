import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  checkConflict,
  conflictIssueTitle,
  experienceDigest,
  git,
  personalPage,
  writeJson,
  type ExperienceConflict,
} from '@superwiki/core';
import { editInbox } from './personal-manager.js';
import { redactExperienceText } from './privacy.js';
import { sessionSourceLine } from './source-date.js';
import { sourceName, type Candidate, type Page } from './personal-types.js';

export interface Material {
  candidate: Candidate;
  integrated?: string | null;
  integratedVersion?: string;
  withdrawn?: boolean;
}
const references = /(?:codex:\/\/threads\/|Codex 会话\s*`|，线程\s*`)([a-z\d_-]+)/gi;
export function checkWithdrawn(body: string, withdrawnIds: ReadonlySet<string>) {
  for (const hit of body.matchAll(references))
    if (withdrawnIds.has(hit[1])) throw Error('经验仍引用已撤回的会话。');
}
export function sourceMarkdown(c: Candidate, body = c.markdown, version = c.version) {
  return (
    '<!-- superwiki-source thread=' +
    c.thread +
    ' session=' +
    c.session +
    ' version=' +
    version +
    ' -->\n' +
    body
  );
}
async function directory(
  root: string,
  projectId: string,
  login: string,
  completeSources?: (name: string, body: string) => string,
) {
  if (!(await lstat(root)).isDirectory()) throw Error('工作区目录被替换。');
  const files = new Map<string, string>(),
    names = new Set<string>();
  for (const name of await readdir(root)) {
    if (redactExperienceText(name) !== name) throw Error('工作区经验文件名包含凭据。');
    personalPage(projectId, login, name);
    const path = join(root, name),
      stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 240000 || names.has(name.toLowerCase()))
      throw Error('工作区含有无效经验文件：' + name);
    const original = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path));
    const safe = redactExperienceText(original);
    const body = completeSources ? completeSources(name, safe) : safe;
    if (!body.trim()) throw Error('工作区经验为空：' + name);
    if (body !== original) await writeFile(path, body);
    files.set(name, body);
    names.add(name.toLowerCase());
  }
  return files;
}
function conflictNote(body: string, projectId: string, login: string, key: string) {
  const heading = body.match(/^# (.+)$/m)?.[1];
  const scopeLine = /^范围：[ \t]*(个人|团队)[ \t]*\r?$/m.exec(body);
  if (!scopeLine || !heading) throw Error('待决问题缺少范围或标题。');
  const introduction = body.slice(scopeLine.index + scopeLine[0].length).split(/^## /m, 1)[0];
  const title = conflictIssueTitle(heading, introduction);
  const sections = new Map<string, string[]>();
  let section = '';
  for (const line of body.split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      section = line.slice(3).trim();
      sections.set(section, []);
    } else if (/^[-*] /.test(line)) sections.get(section)?.push(line.slice(2).trim());
  }
  const id = 'pc-' + experienceDigest([projectId, key, title]).slice(0, 24);
  return checkConflict(
    projectId,
    {
      id,
      login,
      scope: scopeLine[1] === '个人' ? 'personal' : 'team',
      question: title,
      observations: sections.get('双方观察') ?? [],
      sources: sections.get('依据') ?? [],
      options: sections.get('可选方案') ?? [],
      targets: (sections.get('相关文件') ?? []).map((n) =>
        personalPage(projectId, login, n.replace(/^`|`$/g, '')),
      ),
    },
    login,
    id,
  );
}
// The ledger lock serializes runs for this member. Retain a small diagnostic
// history, never the unbounded per-attempt copies of every source.
async function createRun(root: string) {
  const runs = join(root, 'runs');
  await mkdir(runs, { recursive: true });
  if (!(await lstat(root)).isDirectory() || !(await lstat(runs)).isDirectory())
    throw Error('个人经验运行目录无效。');
  const history = [];
  for (const dir of await readdir(runs, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^run-[A-Za-z0-9]{6}$/.test(dir.name)) continue;
    const path = join(runs, dir.name);
    history.push({ path, time: (await lstat(path)).mtimeMs });
  }
  for (const { path } of history.sort((a, b) => b.time - a.time).slice(2)) {
    const entries = await readdir(path);
    if (
      entries.includes('baseline.git') &&
      entries.includes('workspace') &&
      entries.every((entry) => ['workspace', 'baseline.git', 'result.json', 'inbox.diff'].includes(entry))
    )
      await rm(path, { recursive: true, force: true, maxRetries: 3 });
  }
  return mkdtemp(join(runs, 'run-'));
}
export async function integrateWorkspace(
  root: string,
  projectId: string,
  login: string,
  scope: string,
  materials: Material[],
  pages: Map<string, Page>,
  context: string,
  signal?: AbortSignal,
) {
  const run = await createRun(root),
    work = join(run, 'workspace');
  for (const dir of ['raw-experiences', 'inbox', 'conflicts'])
    await mkdir(join(work, dir), { recursive: true });
  const gitWork = (...args: string[]) =>
    git(
      work,
      [
        '--git-dir=../baseline.git',
        '--work-tree=.',
        '-c',
        'core.autocrlf=false',
        '-c',
        'core.safecrlf=false',
        '-c',
        'core.quotepath=false',
        ...args,
      ],
      { signal },
    );
  await git(run, ['init', '--quiet', '--bare', 'baseline.git'], { signal });
  for (const p of pages.values()) await writeFile(join(work, 'inbox', p.name), redactExperienceText(p.body));
  for (const m of materials)
    if (m.integrated)
      await writeFile(
        join(work, 'raw-experiences', sourceName(m.candidate)),
        sourceMarkdown(m.candidate, m.integrated, m.integratedVersion),
      );
  await gitWork('add', '-f', '--', '.');
  await gitWork(
    '-c',
    'user.name=SuperWiki',
    '-c',
    'user.email=local@superwiki.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--quiet',
    '--allow-empty',
    '-m',
    '上次已整合的来源与本轮 Inbox',
  );
  for (const m of materials) {
    const path = join(work, 'raw-experiences', sourceName(m.candidate));
    if (m.withdrawn) await rm(path, { force: true });
    else await writeFile(path, sourceMarkdown(m.candidate));
  }
  await gitWork('add', '-f', '-A', '--', '.');
  const diff = await gitWork('diff', '--cached', '--no-ext-diff', '--no-textconv', '--', 'raw-experiences');
  const inputDiff =
    redactExperienceText(context) + '\n\n' + (diff || '来源正文没有变化。本次按要求重新核对。') + '\n';
  await writeFile(join(work, 'experience_diff.md'), inputDiff);
  const { summary, operations } = await editInbox(work, signal);
  const roots = await readdir(work);
  if (
    roots.length !== 4 ||
    !roots.every((n) => ['raw-experiences', 'inbox', 'conflicts', 'experience_diff.md'].includes(n)) ||
    !(await lstat(join(work, 'experience_diff.md'))).isFile() ||
    (await readFile(join(work, 'experience_diff.md'), 'utf8')) !== inputDiff
  )
    throw Error('整合工作区的只读输入发生变化。');
  const datedSources = new Map<string, Set<string>>();
  for (const { candidate, withdrawn } of materials) {
    if (withdrawn) continue;
    const citation = [...candidate.markdown.matchAll(sessionSourceLine)].at(-1);
    if (!citation?.[1] || !citation[2]) continue;
    const entries = datedSources.get(citation[1]) ?? new Set<string>();
    entries.add(citation[0]);
    datedSources.set(citation[1], entries);
  }
  const outputs = await directory(join(work, 'inbox'), projectId, login, (name, body) => {
      const before = pages.get(name)?.body;
      return body.replace(sessionSourceLine, (line, source: string) => {
        if (before?.includes(line)) return line;
        const entries = datedSources.get(source);
        return entries?.size === 1 ? (entries.values().next().value ?? line) : line;
      });
    }),
    notes = await directory(join(work, 'conflicts'), projectId, login);
  const expected = new Set(materials.filter((m) => !m.withdrawn).map((m) => sourceName(m.candidate)));
  const raw = join(work, 'raw-experiences');
  if (!(await lstat(raw)).isDirectory() || (await readdir(raw)).some((n) => !expected.has(n)))
    throw Error('只读来源材料发生变化。');
  for (const m of materials.filter((m) => !m.withdrawn)) {
    const path = join(raw, sourceName(m.candidate));
    if (!(await lstat(path)).isFile() || (await readFile(path, 'utf8')) !== sourceMarkdown(m.candidate))
      throw Error('只读来源材料发生变化。');
  }
  const ids = (withdrawn: boolean) =>
    new Set(
      materials
        .filter((m) => !!m.withdrawn === withdrawn)
        .flatMap((m) => [m.candidate.thread, m.candidate.session]),
    );
  const allowedIds = ids(false);
  const withdrawnIds = ids(true);
  const existing = Array.from(pages.values(), (p) => p.body).join('\n');
  function checkSources(body: string) {
    if (/<!--\s*superwiki-source\b|\]\((?:\.\/|\.\.\/)*raw-experiences\//i.test(body))
      throw Error('分享正文含本地来源路径，请使用真实会话标识。');
    checkWithdrawn(body, withdrawnIds);
    for (const hit of body.matchAll(references)) {
      if (!allowedIds.has(hit[1]) && !existing.includes(hit[0]))
        throw Error('经验引用了本项目材料中不存在的会话：' + hit[1]);
    }
  }
  const edits = [];
  for (const name of new Set([...pages.keys(), ...outputs.keys()])) {
    const page = pages.get(name),
      after = outputs.get(name) ?? null;
    if ((page ? redactExperienceText(page.body) : null) === after) continue;
    if (page && page.body !== redactExperienceText(page.body))
      throw Error('原稿含敏感信息，请先在本机编辑：' + name);
    if (after) {
      checkSources(after);
      if (
        !page &&
        !Array.from(after.matchAll(/[a-z\d_-]+/gi), (m) => m[0]).some((id) => allowedIds.has(id)) &&
        ![...pages.values()].some((p) => p.body === after)
      )
        throw Error('新增经验缺少可追溯的会话来源：' + name);
    }
    edits.push({
      name,
      before: page?.remote ?? null,
      localBefore: page && page.body !== page.remote ? page.body : undefined,
      after,
      reason: summary,
    });
  }
  const conflicts: ExperienceConflict[] = [];
  for (const body of notes.values()) {
    checkSources(body);
    conflicts.push(conflictNote(body, projectId, login, scope));
  }
  await gitWork('add', '-f', '-A', '--', '.');
  const patch = await gitWork(
    'diff',
    '--cached',
    '--find-renames',
    '--no-ext-diff',
    '--no-textconv',
    'HEAD',
    '--',
    'inbox',
    'conflicts',
  );
  await writeFile(join(run, 'inbox.diff'), patch + '\n');
  await writeJson(join(run, 'result.json'), {
    summary,
    operations,
    files: edits.map((c) => c.name),
    conflicts: conflicts.map((c) => c.id),
  });
  return { edits, conflicts, summary };
}
