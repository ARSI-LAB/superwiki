# 开发与验证

在 SuperWiki 源码根目录运行以下命令。使用 Node.js 24 或更高版本，pnpm 版本见根目录 [package.json](../package.json) 的 `packageManager`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 使用 electron-vite 打开桌面工作台。界面代码支持热更新，主进程代码变更后会重新构建并重启 Electron，preload 变更后会重新构建并刷新窗口。此前已经运行的旧版开发进程需要退出并重新运行一次 `pnpm dev`。构建后，可从源码目录运行 `node apps/cli/dist/cli.js --help` 检查 CLI。

在 Windows 上，从 PowerShell 或命令提示符进入源码目录，使用 Windows 版 Node.js、pnpm、Git 和 GitHub CLI。安装工具后重新打开终端，运行 `gh auth login` 登录团队账号。运行 Curator 的机器还需要已登录的 Codex CLI，支持 PATH 中的 `codex.exe` 或通过 `npm install --global @openai/codex` 安装的入口。

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 构建工作区并检查 CLI 和桌面应用的 TypeScript 类型。 |
| `pnpm test` | 构建后运行集成测试。在临时 Git 仓库中验证成员接入、离线快照、投稿和 Curator 处理流程，GitHub 交互使用测试替身。 |
| `pnpm test:desktop` | 在图形会话中后台启动 Electron，隐藏窗口并运行全部桌面交互回归。调试时可设置 `SUPERWIKI_TEST_BACKGROUND=0` 显示窗口。 |
| `pnpm package:cli` | 将 CLI、Wiki 模板、成员 Skill 和独立 Curator 入口打包到 `artifacts/`。 |
| `pnpm package:desktop` | 在当前系统打包，输出到 `apps/desktop/release/`。Windows 使用系统自带的 `tar.exe` 生成 `SuperWiki-Windows-<架构>.zip`，完整解压后双击 `SuperWiki.exe`。macOS 生成 `SuperWiki.app` 和 zip。 |

## 双成员复用实验

成员 A 恢复中断的采样作业后，分享自己验证过的方法。实验检验成员 B 能否在另一个代码检出读取这条经验，恢复自己的作业，并引用实际使用的 Wiki 版本。需要 Python 3、可运行任务的 Codex CLI、已安装的 SuperWiki CLI，以及允许投稿的专用 GitHub Wiki 仓库和正在运行的 Curator。

1. 从源码根目录运行以下命令，使用新的实验目录。把示例仓库名换成测试 Wiki。脚本会准备同一代码项目的 A、B 两份检出，每份都有中断的采样任务和独立的校准作业。

   ```sh
   python3 tests/e2e/prepare-demo.py ./artifacts/team-demo
   superwiki join owner/test-wiki --project ./artifacts/team-demo/A
   superwiki join owner/test-wiki --project ./artifacts/team-demo/B
   python3 tests/e2e/member-session.py A ./artifacts/team-demo --out ./artifacts/team-demo/session-A
   ```

2. 在 A 的检出预览并分享会话生成的草稿，等该投稿完成整理并合并到测试 Wiki 的默认分支。
3. 从源码根目录运行 B 会话。

   ```sh
   python3 tests/e2e/member-session.py B ./artifacts/team-demo --out ./artifacts/team-demo/session-B
   ```

两次会话分别保存提示词、工具轨迹和最终答复。脚本检查原作业接续完成、其他作业保持原状，并把结果写入各输出目录的 `result.json`。B 的检查还要求答复带有实际运行标识和同步到的提交版本。

## 投稿整理与问题跟进配置

Curator 默认轮询。桌面「团队知识 → 团队助手」按仓库在本机保存触发方式、回调地址、端口与签名密钥，CLI 启动时也会读取。未保存配置时，CLI 仍可通过环境变量 `SUPERWIKI_WEBHOOK_PORT` 和 `SUPERWIKI_WEBHOOK_SECRET` 启用 Webhook。

配置公网 HTTPS 入口，将请求转发到 `http://127.0.0.1:<端口>/github`。在仓库 Webhook 设置中填写公网回调地址，选择 `application/json`、相同密钥及 Pull requests、Pull request reviews、Pull request review comments、Issues 和 Issue comments 事件。启动 Curator 后，创建或重投 Webhook 即可在桌面确认本次运行收到的签名投递（含 `ping`）。Webhook 模式启动时补扫一次，随后只响应事件与手动补扫。

团队分发自建版本时，可在初始化空 Wiki 前设置 `SUPERWIKI_INSTALL_URL`，指向成员可访问的 HTTPS 安装指南。该地址会写入团队仓库首页的接入提示词。
