import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsRoot, git, gitBytes, repositoryFileUrl, readConflictBody } from '@superwiki/core';
import { redactExperienceText } from '@superwiki/collector';
import { formalPath } from './dream-paths.js';
import { digest } from './state.js';
import { maintainsWiki, type Host } from './github.js';

export async function dreamingInstructions() {
  return readFile(join(assetsRoot(), 'curator', 'superwiki-dreaming', 'SKILL.md'), 'utf8');
}

export async function dreamDiscussions(
  host: Pick<Host, 'teamIssues' | 'comments' | 'login'>,
  repo: string,
  project: string,
  held = new Set<string>(),
) {
  const discussions = [];
  for (const issue of await host.teamIssues()) {
    const dispute = readConflictBody(project, issue.body ?? '');
    if (dispute) {
      // An unresolved decision is discussed in its Issue. Only the reviewed knowledge enters Dreaming.
      if (
        issue.state.toLowerCase() === 'open' &&
        dispute.id.startsWith('tc-') &&
        dispute.login === 'team' &&
        issue.user &&
        (issue.user.login.toLowerCase() === (await host.login()).toLowerCase() ||
          (await maintainsWiki(repo, issue.user.login)))
      ) {
        for (const path of dispute.targets) if (formalPath(project, path)) held.add(path);
        for (const comment of await host.comments(issue.number)) {
          if (comment.user.login.toLowerCase() !== issue.user.login.toLowerCase()) continue;
          const extra = readConflictBody(project, comment.body);
          if (extra?.id === dispute.id && extra.login === 'team')
            for (const path of extra.targets) if (formalPath(project, path)) held.add(path);
        }
      }
      continue;
    }
    const replies = await host.comments(issue.number);
    discussions.push({
      number: issue.number,
      title: redactExperienceText(issue.title),
      state: issue.state,
      url: issue.html_url,
      body: redactExperienceText(issue.body ?? ''),
      updated: issue.updated_at,
      count: issue.comments,
      replies: replies.map((c) => ({
        id: c.id,
        author: c.user.login,
        updated: c.updated_at,
        url: issue.html_url + '#issuecomment-' + c.id,
        body: redactExperienceText(c.body),
      })),
    });
  }
  return discussions.sort((a, b) => a.number - b.number);
}
export type Discussions = Awaited<ReturnType<typeof dreamDiscussions>>;

export async function strategyVersion(dir: string, base: string, project: string, instructions: string) {
  return digest([
    'team-dreaming-v1',
    instructions,
    await git(dir, [
      'ls-tree',
      '-r',
      base,
      '--',
      'format.md',
      project + '/format.md',
      project + '/curator/memory.md',
    ]),
  ]);
}

export function visibleSource(project: string, name: string) {
  return (
    name === 'format.md' ||
    (name.startsWith(project + '/') &&
      (!name.startsWith(project + '/curator/') ||
        name === project + '/curator/memory.md' ||
        name.startsWith(project + '/curator/decisions/')))
  );
}

async function smallPatch(dir: string, prior: string, base: string, paths: string[]) {
  // Stop reading once the patch exceeds the prompt budget, even for a single very long line.
  const child = spawn(
    'git',
    [
      '--literal-pathspecs',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '-M',
      prior,
      base,
      '--',
      ...paths,
    ],
    {
      cwd: dir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  );
  return new Promise<string | undefined>((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 32000) child.kill();
      else parts.push(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (size > 32000) resolve(undefined);
      else if (code === 0) resolve(Buffer.concat(parts).toString());
      else reject(Error('读取本轮 Git 差异失败。'));
    });
  });
}

export async function materialDiff(
  dir: string,
  repo: string,
  project: string,
  base: string,
  prior: string | undefined,
  discussions: Discussions,
  changedIssues: number[],
  manual: boolean,
) {
  const args = prior
    ? ['diff', '--name-status', '-M', '-z', prior, base]
    : ['ls-tree', '-r', '-z', '--name-only', base];
  const rows = (await gitBytes(dir, [...args, '--', 'format.md', project]))
    .toString()
    .split('\0')
    .filter(Boolean);
  const changes: { status: string; paths: string[] }[] = [];
  for (let i = 0; i < rows.length;) {
    const status = prior ? rows[i++]! : 'A';
    const paths = rows.slice(i, i + (status.startsWith('R') ? 2 : 1));
    i += paths.length;
    if (paths.some((p) => visibleSource(project, p))) changes.push({ status, paths });
  }
  const intro = [
    '# 本轮团队整理材料',
    '',
    '项目 ' + project,
    '当前提交 ' + base,
    '上次基线 ' + (prior ?? '全量复核'),
    manual ? '成员主动复核。' : '按变化整理。',
    '',
    '## 文件清单',
    '',
  ];
  for (const { status, paths } of changes) {
    const line = paths.map((p, i) => {
      const ref = status === 'D' || (paths.length === 2 && i === 0) ? prior! : base;
      return p + ' (' + repositoryFileUrl(repo, ref, p) + ')';
    });
    intro.push('- ' + status + ' ' + line.join(' → '));
  }
  intro.push(
    '',
    '## 讨论变化',
    ...changedIssues.map((n) => '- discussions/' + n + '.md'),
    '',
    '## 文件差异',
    '大段正文可分页读取，修订和撤回可对照前后提交。',
  );
  if (prior && changes.length) {
    const names = [...new Set(changes.flatMap((c) => c.paths))];
    if (names.length <= 80 && names.join(' ').length < 16000) {
      const patch = await smallPatch(dir, prior, base, names);
      if (patch) intro.push('', redactExperienceText(patch));
    }
  }
  const materials = new Map<string, string>([['team_experience_diff.md', intro.join('\n') + '\n']]);
  for (const d of discussions)
    materials.set(
      'discussions/' + d.number + '.md',
      [
        '# ' + d.title,
        d.url,
        d.state,
        d.body,
        ...d.replies.flatMap((r) => ['## ' + r.author, r.url, r.body]),
      ].join('\n\n'),
    );
  const cases = (
    await git(dir, ['ls-tree', '-rz', '--name-only', base, '--', project + '/curator/conflicts/team'])
  )
    .split('\0')
    .filter(Boolean);
  for (const path of cases) {
    const name = path.split('/').pop()!;
    if (!/^tc-[a-f0-9]{24}\.json$/.test(name)) continue;
    const data = await git(dir, ['show', base + ':' + path]);
    materials.set('team-cases/' + name.replace(/\.json$/, '.md'), redactExperienceText(data));
  }
  return { materials, changes };
}
