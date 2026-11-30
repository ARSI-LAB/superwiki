export function desktopPrompt(cliPrompt: string) {
  return `请使用 SuperWiki 桌面客户端。若尚未安装，从 https://github.com/FangchengDou/superwiki/releases/latest 下载适合本机系统和架构的正式版。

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
