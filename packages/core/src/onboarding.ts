const githubPrefix =
  /^(?:https:\/\/github\.com(?::443)?\/|git@github\.com:|ssh:\/\/git@(?:github\.com(?::22)?|ssh\.github\.com:443)\/)/i;

export function wikiFromRemote(url: string) {
  return githubPrefix.test(url) ? parseWikiAddress(url) : null;
}

export function parseWikiAddress(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const value = input
    .trim()
    .replace(githubPrefix, '')
    .replace(/\/$/, '')
    .replace(/\.git$/i, '');
  if (!/^[a-z\d][a-z\d-]*\/[a-z\d_.-]+$/i.test(value) || /\/\.{1,2}$/.test(value)) {
    return null;
  }
  return value;
}

export const officialInstallGuide = 'https://github.com/FangchengDou/superwiki#安装';

export function desktopPrompt(cliPrompt: string) {
  return `${cliPrompt}
Windows 和 macOS 请从上述安装指南取得与团队 Wiki 配套的桌面客户端，接入后在「本地代码目录」选择同一目录。WSL 2 请按 SuperWiki 源码仓库 docs/development.md 的说明通过 WSLg 启动桌面端，并在同一发行版中打开项目。`;
}

export function onboardingOptions(cliPrompt: string) {
  const fenced = (prompt: string) => ['```text', prompt, '```'].join('\n');
  return [
    '### 安装桌面客户端并接入',
    fenced(desktopPrompt(cliPrompt)),
    '### 仅使用 CLI 接入',
    fenced(cliPrompt),
  ].join('\n\n');
}
