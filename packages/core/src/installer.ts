import { cp, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, repoSlug, repoURL } from './adapters.js';
import { atomicWrite, scratch } from './local.js';

export const installerFile = 'superwiki-cli.tgz';

export function installerPrompt(repo: string, version: string, blob: string) {
  if (!/^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(version) || !/^[a-f0-9]{40,64}$/.test(blob))
    throw new Error('CLI 安装包的版本或 Git 对象标识无效。');
  const url = repoURL(repo);
  return `请在当前代码项目里帮我安装并配置 SuperWiki。

团队知识库：${url}
CLI 版本：${version}
安装包 Git blob：${blob}

确认 Node.js 24+、Git、npm 以及 gh 的登录状态。请安装此 Wiki 固定的构建，即使本机已有同版本。记下当前代码项目目录，在新建的临时目录用终端执行下列步骤。下载命令输出二进制数据。Windows 请在命令提示符（cmd.exe）中执行下载命令，以原样保存安装包。
gh api -H "Accept: application/vnd.github.raw+json" repos/${repoSlug(repo)}/git/blobs/${blob} > ${installerFile}
git hash-object --no-filters ${installerFile}
核对输出等于上面的 Git blob 后执行：
npm install --global --offline --ignore-scripts ./${installerFile}

回到原代码项目，确认当前使用的是刚安装的 superwiki，运行 superwiki --version 核对为 ${version}，然后执行：
superwiki join ${url}
如果 Codex 提示权限不足，申请仅对这条 join 命令放行。它需要写入项目的 .git/info、.agents/skills 和 .superwiki。验证成员 Skill 和同步后的 Wiki 索引，报告项目目录、本地个人目录和 Wiki 提交。本次只配置成员接入。`;
}

// Build the dependency-free npm archive from the running distribution. A member
// installed from this archive can in turn initialize another independent Wiki.
export async function writeInstaller(dir: string, repo: string) {
  const cli = process.env.SUPERWIKI_CLI_ROOT ?? fileURLToPath(new URL('../../../apps/cli/', import.meta.url));
  const { name, version, type, bin, engines } = JSON.parse(await readFile(join(cli, 'package.json'), 'utf8'));
  const output = join(dir, installerFile);
  await scratch(async stage => {
    await mkdir(join(stage, 'dist'));
    await atomicWrite(join(stage, 'package.json'), JSON.stringify({ name, version, type, bin, engines }));
    for (const file of ['cli.js', 'curator.js', 'assets/curator', 'assets/skills/superwiki', 'assets/wiki-template'])
      await cp(join(cli, 'dist', file), join(stage, 'dist', file), { recursive: true });
    await git(stage, ['init', '--quiet']);
    await git(stage, ['-c', 'core.autocrlf=false', 'add', '--force', '--', 'package.json', 'dist']);
    await git(stage, ['update-index', '--chmod=+x', 'dist/cli.js']);
    const tree = await git(stage, ['write-tree']);
    // Archiving a bare tree uses the current time. A fixed commit makes the same
    // build produce the same blob when maintainers refresh the team installer.
    const date = '2000-01-01T00:00:00Z';
    const identity = { GIT_AUTHOR_NAME: 'SuperWiki', GIT_AUTHOR_EMAIL: 'cli@localhost',
      GIT_COMMITTER_NAME: 'SuperWiki', GIT_COMMITTER_EMAIL: 'cli@localhost',
      GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
    const commit = await git(stage, ['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-m', 'CLI'], { env: identity });
    await git(stage, ['-c', 'core.autocrlf=false', 'archive', '--format=tar.gz', '--prefix=package/', '--output=' + output, commit]);
  });
  return installerPrompt(repo, version, await git(dir, ['hash-object', '--no-filters', output]));
}
