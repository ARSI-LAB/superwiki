import type { ExecFileException } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assetsRoot, codexCommand, command, git } from '@superwiki/core';
import { agentFailure } from './agent.js';

export interface TeamTask {
  projectId: string;
  repo: string;
  base: string;
  codeRepositories?: Awaited<
    ReturnType<typeof import('./dream-repositories.js').dreamRepositories>
  >['origins'];
  previousCommit?: string;
  issues?: number[];
  manual?: boolean;
  number?: number;
  receipt?: string;
  reassess?: boolean;
}

export type TeamAgent = (dir: string, task: TeamTask) => Promise<string>;

export class TeamAgentToolError extends Error {}

/** The editable checkout and its index are private to this invocation. No push remote is configured. */
export async function withTeamCheckout<T>(
  mirror: string,
  base: string,
  projectId: string,
  use: (dir: string) => Promise<T>,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'superwiki-team-')));
  const dir = join(root, 'wiki');
  try {
    await mkdir(dir);
    await git(dir, ['init', '--quiet', '--template=', '--separate-git-dir=' + join(root, 'metadata')]);
    await git(dir, ['config', 'core.hooksPath', '/dev/null']);
    await git(dir, ['fetch', '--quiet', '--no-tags', '--', mirror, base]);
    await git(dir, ['sparse-checkout', 'set', '--no-cone', '/' + projectId + '/', '/format.md']);
    await git(dir, ['checkout', '--quiet', '--detach', base]);
    return await use(dir);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function runTask(skill: string, dir: string, task: TeamTask, schema: string) {
  const assets = join(assetsRoot(), 'curator');
  const instructions = await readFile(join(assets, skill, 'SKILL.md'), 'utf8');
  const cli = codexCommand();
  const output = join(dirname(dir), 'result.json');
  await command(
    cli.file,
    [
      ...cli.prefix,
      '--ask-for-approval',
      'never',
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--sandbox',
      'workspace-write',
      // Ignoring user configuration also omits the Windows shell sandbox backend.
      ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : []),
      '--cd',
      dir,
      '--add-dir',
      join(dirname(dir), 'metadata'),
      '-c',
      'sandbox_workspace_write.network_access=true',
      '-c',
      'project_doc_max_bytes=0',
      '-c',
      'allow_login_shell=false',
      '-c',
      'shell_environment_policy.set.PATH=' + JSON.stringify(process.env.PATH ?? ''),
      '--disable',
      'hooks',
      '--disable',
      'plugins',
      '--disable',
      'apps',
      '--enable',
      'skip_host_skill_discovery',
      '-c',
      'shell_environment_policy.ignore_default_excludes=true',
      '-c',
      'shell_environment_policy.include_only=["PATH","HOME","USERPROFILE","LANG","LC_*","TMP*","SYSTEMROOT","WINDIR","COMSPEC","PATHEXT","APPDATA","LOCALAPPDATA","PROGRAMFILES*","HTTP_PROXY","HTTPS_PROXY","ALL_PROXY","NO_PROXY","GH_REPO","GH_CONFIG_DIR","XDG_CONFIG_HOME","XDG_DATA_HOME","DBUS_SESSION_BUS_ADDRESS","GH_TOKEN","GITHUB_TOKEN","GH_PROMPT_DISABLED","GIT_CONFIG_GLOBAL","GIT_CONFIG_NOSYSTEM","GIT_ALLOW_PROTOCOL","GIT_TERMINAL_PROMPT"]',
      '--output-schema',
      join(assets, schema),
      '--output-last-message',
      output,
      '-',
    ],
    {
      cwd: dir,
      input: instructions + '\n\n任务上下文\n' + JSON.stringify(task),
      timeout: 15 * 60_000,
      env: {
        GH_REPO: task.repo,
        ...(cli.prefix.length && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      },
    },
  ).catch((error: Error) => {
    const cause = error.cause as ExecFileException | undefined;
    throw Error('团队 Agent 执行失败，' + agentFailure(cause ?? error, error.message));
  });
  const result = JSON.parse(await readFile(output, 'utf8'));
  const summary = typeof result?.summary === 'string' ? result.summary.trim() : '';
  if (!summary || !['completed', 'tool_error'].includes(result.status))
    throw Error('团队 Agent 返回的任务结果无效。');
  if (result.status === 'tool_error') throw new TeamAgentToolError('团队 Agent 本轮受阻：' + summary);
  return {
    summary,
    answer: result.answer,
    resolved: result.resolved,
    next: result.next,
    owners: result.owners,
  };
}

export async function runTeamAgent(skill: string, dir: string, task: TeamTask) {
  return (await runTask(skill, dir, task, 'task-result.schema.json')).summary;
}

export async function runIssueAgent(dir: string, task: TeamTask) {
  const { summary, answer, resolved, next, owners } = await runTask(
    'superwiki-issue',
    dir,
    task,
    'issue-result.schema.json',
  );
  if (typeof resolved !== 'boolean') throw Error('团队 Agent 未返回问题解决状态。');
  if (typeof answer !== 'string' || Boolean(answer.trim()) !== resolved)
    throw Error('团队 Agent 返回的问题结论无效。');
  if (
    !['none', 'assign', 'team', 'personal'].includes(next) ||
    !Array.isArray(owners) ||
    owners.some((n) => typeof n !== 'string' || !/^[a-z0-9][a-z0-9-]*$/i.test(n)) ||
    owners.length > 10 ||
    (resolved && next !== 'none') ||
    ['personal', 'assign'].includes(next) !== owners.length > 0
  )
    throw Error('团队 Agent 返回的交接无效。');
  return {
    summary,
    answer: answer.trim(),
    resolved,
    next: next as 'none' | 'assign' | 'team' | 'personal',
    owners: owners as string[],
  };
}
