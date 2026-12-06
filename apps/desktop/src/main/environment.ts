import { command, currentLogin } from '@superwiki/core';
import { codexCommand } from '@superwiki/curator';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ToolDiagnostic } from '../shared.js';

async function executable(name: string) {
  if (path.isAbsolute(name)) return name;
  for (const item of (process.env.PATH ?? '').split(path.delimiter)) {
    const dir = item.replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    try {
      await access(file, constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch {
      /* Try the next PATH entry. */
    }
  }
}

export async function ensureGitPath() {
  if (process.platform === 'darwin' && !(await executable('git'))) await ensureToolPath();
}

let pendingPath: Promise<void> | undefined;
export function ensureToolPath() {
  if (process.platform !== 'darwin') return;
  return (pendingPath ??= recoverFinderPath());
}
async function recoverFinderPath() {
  const inherited = process.env.PATH ?? '';
  if ((await Promise.all(['git', 'gh', 'codex'].map(executable))).every(Boolean)) return;
  const shellPath = await command(process.env.SHELL || '/bin/zsh', ['-ilc', 'printenv PATH'], {
    timeout: 4000,
  })
    .then((out) => out.toString().trim().split('\n').at(-1) || '')
    .catch(() => '');
  process.env.PATH = [
    ...new Set(
      [
        ...inherited.split(':'),
        ...shellPath.split(':'),
        '/opt/homebrew/bin',
        '/usr/local/bin',
        path.join(homedir(), '.local/bin'),
      ].filter(Boolean),
    ),
  ].join(':');
}

async function inspectTool(tool: ToolDiagnostic['tool']): Promise<ToolDiagnostic> {
  const name = { git: 'Git', gh: 'GitHub CLI（gh）', codex: 'Codex CLI' }[tool];
  const missing = `请安装 ${name} 或将其加入 PATH，然后重新打开 SuperWiki 并检查。`;
  const result: ToolDiagnostic = { tool };
  try {
    const { file, prefix } = tool === 'codex' ? codexCommand() : { file: tool, prefix: [] };
    const program = await executable(file);
    if (!program) return { tool, detail: missing };
    result.path = prefix[0] ?? program;
    const version = await command(program, [...prefix, '--version'], {
      timeout: 5000,
      env: prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    });
    result.version = version.toString().trim().split(/\r?\n/)[0];
  } catch {
    return { ...result, detail: result.path ? `请在终端确认 ${tool} --version 可以运行。` : missing };
  }
  if (tool === 'gh') {
    try {
      result.login = await currentLogin(AbortSignal.timeout(5000));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/rate limit exceeded|exceeded a secondary rate limit|HTTP 429\b/i.test(message)) {
        result.detail = 'GitHub API 请求已达限额，请稍后重新检查。';
      } else if (/HTTP 401\b|bad credentials|gh auth login/i.test(message)) {
        result.detail = 'GitHub 凭据缺失或已失效，请在终端运行 gh auth login 后重新检查。';
      } else {
        result.detail = '无法确认 GitHub 登录，请在终端运行 gh api user --jq .login 查看原因。';
      }
    }
  }
  return result;
}
export function environmentDiagnostics() {
  return Promise.all((['git', 'gh', 'codex'] as const).map(inspectTool));
}
