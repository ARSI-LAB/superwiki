import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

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
              new Error(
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
  if (typeof input !== 'string') throw new Error('请提供 GitHub 知识库地址。');
  const githubPrefix =
    /^(?:https:\/\/github\.com(?::443)?\/|git@github\.com:|ssh:\/\/git@(?:github\.com(?::22)?|ssh\.github\.com:443)\/)/i;
  const value = input
    .trim()
    .replace(githubPrefix, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(value) || /\/\.{1,2}$/.test(value)) {
    throw new Error('请输入 GitHub 仓库完整地址或 owner/repo。');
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

export function memberPrompt(repo: string, guide = process.env.SUPERWIKI_INSTALL_URL) {
  const url = repoURL(repo);
  if (guide && !/^https:\/\/[^\s]+$/.test(guide)) throw new Error('安装指南需要有效的 HTTPS 地址。');
  const install = guide
    ? '按上面的团队安装指南安装或复用 CLI，并运行 superwiki --version。'
    : '读取团队知识库首页「开始使用」中的 CLI 安装步骤，按团队指定的方式安装，并运行 superwiki --version。缺少安装步骤时请告诉我需要向维护者索取安装包。';
  return `请帮我将当前代码项目加入 SuperWiki。\n\n${guide ? '官方安装说明：' + guide + '\n' : ''}团队知识库：${url}\n\n${memberPrerequisites(repo)}\n\n2. ${install}\n\n${memberJoinSteps(url)}`;
}

export function memberPrerequisites(repo: string) {
  return `1. 用 git rev-parse --show-toplevel 确定并记录当前代码项目的根目录。检查 Node.js 24+、npm、Git 和 GitHub CLI。运行 gh auth status --active --hostname github.com 确认登录，再用 gh repo view ${repoSlug(repo)} 确认能访问团队知识库。需要我登录或开通权限时，请指出卡在哪一步。`;
}

export function memberJoinSteps(url: string) {
  return `3. 回到上面记录的代码项目根目录，执行：
superwiki project join ${url} --json
join 需要写入该 Git 检出的本地排除规则、.agents/skills 和 .superwiki。如果报权限错误，或在打开 .git/info 下的锁时出现 unable to open database file，请请求仅对本次 join 的写入授权。会话无法授权时，请给我项目根目录和上面这条完整命令，让我在普通终端运行成功后继续第 4 步。

4. 从 join 返回值核对项目目录、团队知识库、成员个人目录和 skillPath。打开 .agents/skills/superwiki/SKILL.md，按其中的查阅步骤运行 superwiki wiki sync --json，从返回的 root 实际读取 index.md 和 project/index.md。报告提交版本、是否为离线快照，并给我一条索引里的可查内容。若这次会话还没有识别新安装的 Skill，告诉我在同一代码项目开启新会话，再发「用 SuperWiki 帮我查项目约定」。

5. 命令行接入成功后，打开 SuperWiki 桌面客户端，从起始页（或「添加项目」）选「打开本地项目」，选择同一个代码项目根目录。进入「知识库」打开索引，核对团队仓库和内容。如果缺少客户端，请告诉我向团队维护者获取与本机系统和架构匹配的桌面包，在 macOS 解压打开 SuperWiki.app，在 Windows 运行安装程序后从开始菜单打开 SuperWiki，再按上面的步骤打开项目。需要我手动操作时，请把实际项目路径和菜单写清楚。

最后报告哪些步骤已完成、哪些需要我操作，并附上项目路径、成员目录、Skill 路径和 Wiki 提交。接入与查阅期间只做本地配置和读操作。`;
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
