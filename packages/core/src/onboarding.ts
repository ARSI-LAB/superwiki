export const officialInstallGuide = 'https://github.com/FangchengDou/superwiki#安装';

export function desktopPrompt(cliPrompt: string) {
  return `${cliPrompt}
接入后，用 SuperWiki 桌面客户端「打开本地项目」查看同一目录；Windows 和 macOS 安装见 ${officialInstallGuide}。WSL 2 请按 SuperWiki 源码仓库 docs/development.md 的说明通过 WSLg 启动桌面端，并在同一发行版中打开项目。`;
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
