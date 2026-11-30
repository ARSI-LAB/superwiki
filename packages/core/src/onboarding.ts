export function desktopPrompt(cliPrompt: string) {
  return `请使用 SuperWiki 桌面客户端。Windows 和 macOS 可从 https://github.com/FangchengDou/superwiki/releases/latest 下载适合本机的正式版。在 WSL 2 中，请按 SuperWiki 源码仓库 docs/development.md 的 WSL 2 说明通过 WSLg 启动桌面端，并在同一发行版中完成以下步骤。

${cliPrompt}

接入完成后，在客户端选择「打开本地项目」，打开同一项目目录，在「知识库」查看索引。`;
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
