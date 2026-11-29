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
  const result: ToolDiagnostic = { tool };
  try {
    const { file, prefix } = tool === 'codex' ? codexCommand() : { file: tool, prefix: [] };
    const program = await executable(file);
    if (!program) return { tool, detail: '未找到可执行文件' };
    result.path = prefix[0] ?? program;
    const version = await command(program, [...prefix, '--version'], {
      timeout: 5000,
      env: prefix.length ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    });
    result.version = version.toString().trim().split(/\r?\n/)[0];
  } catch {
    return { ...result, detail: result.path ? '版本检查失败' : '未找到可执行文件' };
  }
  if (tool === 'gh') {
    try {
      result.login = await currentLogin(AbortSignal.timeout(5000));
    } catch {
      result.detail = '无法确认 GitHub 登录，请检查网络或运行 gh auth login';
    }
  }
  return result;
}
export function environmentDiagnostics() {
  return Promise.all((['git', 'gh', 'codex'] as const).map(inspectTool));
}
