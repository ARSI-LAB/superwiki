import { cp, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git, memberJoinSteps, memberPrerequisites, repoSlug, repoURL } from './adapters.js';
import { atomicWrite, scratch } from './local.js';

export const installerFile = 'superwiki-cli.tgz';

export function installerPrompt(repo: string, version: string, blob: string) {
  if (!/^\d+\.\d+\.\d+([+-][\w.-]+)?$/.test(version) || !/^[a-f0-9]{40,64}$/.test(blob))
    throw new Error('CLI 安装包的版本或 Git 对象标识无效。');
  const url = repoURL(repo);
  return `请帮我将当前代码项目加入 SuperWiki。

团队知识库：${url}
CLI 版本：${version}
安装包 Git blob：${blob}

${memberPrerequisites(repo)}

2. 在新的临时目录下载并安装团队固定的构建，即使本机已有同版本。Windows 请用命令提示符（cmd.exe）执行安装和接入命令，以原样保存二进制安装包。
gh api -H "Accept: application/vnd.github.raw+json" repos/${repoSlug(repo)}/git/blobs/${blob} > ${installerFile}
git hash-object --no-filters ${installerFile}
只有下载成功且校验结果与上面的 Git blob 完全一致时，才执行：
npm install --global --offline --ignore-scripts ./${installerFile}
运行 superwiki --version，确认当前命令来自刚安装的位置，版本为 ${version}。如果命令找不到或命中了旧安装，先检查 npm prefix --global 和 PATH，再继续。

${memberJoinSteps(url)}`;
}

// Build the dependency-free npm archive from the running distribution. A member
// installed from this archive can in turn initialize another independent Wiki.
export async function writeInstaller(dir: string, repo: string) {
  const cli = process.env.SUPERWIKI_CLI_ROOT ?? fileURLToPath(new URL('../../../apps/cli/', import.meta.url));
  const { name, version, type, bin, engines } = JSON.parse(await readFile(join(cli, 'package.json'), 'utf8'));
  const output = join(dir, installerFile);
  await scratch(async (stage) => {
    await mkdir(join(stage, 'dist'));
    await atomicWrite(join(stage, 'package.json'), JSON.stringify({ name, version, type, bin, engines }));
    for (const file of [
      'cli.js',
      'curator.js',
      'assets/curator',
      'assets/skills/superwiki',
      'assets/wiki-template',
    ])
      await cp(join(cli, 'dist', file), join(stage, 'dist', file), { recursive: true });
    await git(stage, ['init', '--quiet']);
    await git(stage, ['-c', 'core.autocrlf=false', 'add', '--force', '--', 'package.json', 'dist']);
    await git(stage, ['update-index', '--chmod=+x', 'dist/cli.js']);
    const tree = await git(stage, ['write-tree']);
    // Archiving a bare tree uses the current time. A fixed commit makes the same
    // build produce the same blob when maintainers refresh the team installer.
    const date = '2000-01-01T00:00:00Z';
    const identity = {
      GIT_AUTHOR_NAME: 'SuperWiki',
      GIT_AUTHOR_EMAIL: 'cli@localhost',
      GIT_COMMITTER_NAME: 'SuperWiki',
      GIT_COMMITTER_EMAIL: 'cli@localhost',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    };
    const commit = await git(stage, ['-c', 'commit.gpgSign=false', 'commit-tree', tree, '-m', 'CLI'], {
      env: identity,
    });
    await git(stage, [
      '-c',
      'core.autocrlf=false',
      'archive',
      '--format=tar.gz',
      '--prefix=package/',
      '--output=' + output,
      commit,
    ]);
  });
  return installerPrompt(repo, version, await git(dir, ['hash-object', '--no-filters', output]));
}
