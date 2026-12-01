import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { officialInstallGuide } from './onboarding.js';
import { SuperWikiError } from './errors.js';

export interface CommandOptions {
  cwd?: string;
  input?: string | Buffer;
  timeout?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

export function command(file: string, args: string[], opts: CommandOptions = {}): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const proc = execFile(
      file,
      args,
      {
        cwd: opts.cwd,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', ...opts.env },
        signal: opts.signal,
        encoding: 'buffer',
        timeout: opts.timeout ?? 45_000,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const reason = stderr.toString().trim() || error.message;
          if (
            (file === 'gh' && error.code === 'ENOENT') ||
            (file === 'git' && /gh auth git-credential[^\n]*\bgh: (?:command )?not found\b/i.test(reason))
          ) {
            fail(
              new SuperWikiError(
                'DEPENDENCY_MISSING',
                '无法启动 GitHub CLI（gh）。请安装 GitHub CLI 或将 gh 加入 PATH，确认 gh --version 能正常运行后再试。',
                { cause: error },
              ),
            );
            return;
          }
          fail(new Error(`${file}: ${reason}`, { cause: error }));
        } else ok(stdout);
      },
    );
    proc.stdin?.on('error', () => {
      /* process errors are surfaced by execFile */
    });
    proc.stdin?.end(opts.input);
  });
}

export function repoSlug(input: string): string {
  if (typeof input !== 'string') throw new SuperWikiError('INVALID_ARGUMENT', '请提供 GitHub 知识库地址。');
  const githubPrefix =
    /^(?:https:\/\/github\.com(?::443)?\/|git@github\.com:|ssh:\/\/git@(?:github\.com(?::22)?|ssh\.github\.com:443)\/)/i;
  const value = input
    .trim()
    .replace(githubPrefix, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(value) || /\/\.{1,2}$/.test(value)) {
    throw new SuperWikiError('INVALID_ARGUMENT', '请输入 GitHub 仓库完整地址或 owner/repo。');
  }
  return value;
}

export function repoURL(repo: string) {
  return 'https://github.com/' + repoSlug(repo);
}

const gitOptions = [
  ...(process.platform === 'win32' ? ['-c', 'core.longpaths=true'] : []),
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'credential.https://github.com.helper=',
  '-c',
  'credential.https://github.com.helper=!gh auth git-credential',
];

export function gitBytes(cwd: string, args: string[], opts: CommandOptions = {}) {
  return command('git', [...gitOptions, ...args], { ...opts, cwd });
}

export async function git(cwd: string, args: string[], opts: CommandOptions = {}) {
  return (await gitBytes(cwd, args, opts)).toString().replace(/[\r\n]+$/, '');
}

export async function github(repo: string, args: string[], opts: CommandOptions = {}) {
  const slug = repoSlug(repo);
  const argv = [...args];
  if (
    ['pr', 'issue', 'label', 'release'].includes(argv[0] ?? '') &&
    !argv.includes('--repo') &&
    !argv.includes('-R')
  )
    argv.push('--repo', slug);
  return (await command('gh', argv, { ...opts, env: { ...opts.env, GH_REPO: slug } }))
    .toString()
    .replace(/[\r\n]+$/, '');
}

export async function currentLogin(signal?: AbortSignal) {
  const login = (await command('gh', ['api', 'user', '--jq', '.login'], { signal })).toString().trim();
  if (!/^[a-z\d][a-z\d-]*$/i.test(login)) throw new Error('请用 gh auth login 登录 GitHub。');
  return login;
}

export function assetsRoot() {
  return resolve(
    process.env.SUPERWIKI_ASSETS_DIR || fileURLToPath(new URL('../../../assets/', import.meta.url)),
  );
}

export function memberPrompt(repo: string, guide = officialInstallGuide) {
  if (!/^https:\/\/[^\s]+$/.test(guide)) throw new Error('安装指南需要有效的 HTTPS 地址。');
  return `请在当前代码项目中运行以下命令，接入团队 Wiki：
superwiki project join ${repoURL(repo)} --json
若本机缺少支持 project join 的 CLI，请先按此指南安装：${guide}
完成后，用成员 Skill 打开团队知识首页，把本地索引路径发给我。`;
}

export async function defaultHead(cwd: string, remote = 'origin') {
  return parseDefaultHead(await git(cwd, ['ls-remote', '--symref', remote, 'HEAD']));
}

export function parseDefaultHead(lines: string) {
  const branch = /^ref: refs\/heads\/([^\t\r\n]+)\tHEAD$/m.exec(lines)?.[1];
  if (!branch) throw new Error('无法识别 Wiki 默认分支，请先初始化空知识库。');
  return branch;
}

export async function commitIdentity(cwd: string, login: string) {
  await git(cwd, ['config', '--local', 'user.name', login]);
  await git(cwd, ['config', '--local', 'user.email', login + '@users.noreply.github.com']);
  await git(cwd, ['config', '--local', 'commit.gpgSign', 'false']);
}
