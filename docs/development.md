# 开发与验证

在 SuperWiki 源码根目录运行以下命令。使用 Node.js 24 或更高版本，pnpm 版本见根目录 [package.json](../package.json) 的 `packageManager`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 使用 electron-vite 打开桌面工作台。界面代码支持热更新，主进程代码变更后会重新构建并重启 Electron，preload 变更后会重新构建并刷新窗口。构建后，可从源码目录运行 `node apps/cli/dist/cli.js --help` 检查 CLI。

在 Windows 上，从 PowerShell 或命令提示符进入源码目录，使用 Windows 版 Node.js、pnpm、Git 和 GitHub CLI。安装工具后重新打开终端，运行 `gh auth login` 登录团队账号。运行 Curator 的机器还需要已登录的 Agent CLI，支持 PATH 中的原生程序或 npm 全局安装入口。起始页和项目设置中的「检查本机环境」会显示桌面实际找到的 Git、gh、Codex 的版本、路径，以及 gh 的登录状态。具体依赖见 [Agent CLI 启动实现](../packages/curator/src/agent.ts)。

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 构建共享包并运行类型、ESLint 和 Prettier 检查。 |
| `pnpm format` | 按仓库规则整理 TypeScript、JavaScript 测试和桌面样式。 |
| `pnpm test:unit` | 直接测试知识片段排序、引用核对等纯逻辑，可独立运行。 |
| `pnpm verify` | 本地完整验证。按工作区依赖顺序构建一次，然后运行静态检查、单元、集成和 Electron 测试；需要图形会话。 |
| `pnpm test` | 构建 CLI 及其依赖，运行单元和集成测试。在临时 Git 仓库中验证成员接入、离线快照、分享和 Curator 处理流程，GitHub 交互使用测试替身。 |
| `pnpm test:dev` | 在临时源码副本中触发两次主进程热重启，每次检查真实窗口的首页和 IPC。 |
| `pnpm test:desktop` | 在图形会话中后台启动 Electron，隐藏窗口并运行全部桌面交互回归。调试时可设置 `SUPERWIKI_TEST_BACKGROUND=0` 显示窗口。 |
| `pnpm package:cli` | 将 CLI、Wiki 模板、成员 Skill 和独立 Curator 入口打包到 `artifacts/`。 |
| `pnpm package:desktop` | 在当前系统打包，输出到 `apps/desktop/release/`。electron-builder 在 Windows 生成当前用户的 NSIS 安装程序，在 macOS 生成包含 SuperWiki.app 的 zip。 |

日常修改可以先运行 `pnpm typecheck`。TypeScript 会沿项目引用检查共享包、CLI 和桌面代码，在新检出中也能独立运行。已有最新构建时，用 `pnpm test:integration` 或 `pnpm test:electron` 单独重跑对应套件。

调试单个桌面场景可在 `pnpm build` 后运行 `node --test tests/e2e/wiki-editor.test.mjs`。问答、知识编辑、项目切换和活动列表各自建立独立的临时 Git 仓库、GitHub 替身和 Electron 配置。设置 `SUPERWIKI_TEST_DESKTOP_EXECUTABLE` 为已打包应用的可执行文件绝对路径，可以用同一套测试验收桌面包。Windows 上先运行 NSIS 安装程序，再把这个变量指向安装目录的 `SuperWiki.exe`。安装版与 `win-unpacked` 共用应用标识，同时测试这两个副本时，开始菜单快捷方式可能指向临时目录。

在 macOS 上，设置 `SUPERWIKI_TEST_DESKTOP_EXECUTABLE` 指向已打包的 `SuperWiki.app/Contents/MacOS/SuperWiki`，然后运行 `node --test tests/e2e/macos-notifications.mjs`。此测试通过临时项目发送两条真实通知，核对重复刷新后的通知中心记录，并验证逐项完成待办时对应提醒和 Dock 角标同步减少。首次运行时，如果 macOS 询问是否允许 SuperWiki 发送通知，请选择「允许」。

## WSL 2

在 WSL 终端中使用 Linux 版 Node.js 24 或更高版本，以及根目录指定版本的 pnpm。在 Linux 主目录单独检出源码，让 pnpm 安装 Linux 版 Electron、esbuild 等依赖，也让开发服务器能收到源码变更通知。

```sh
mkdir -p ~/src
git clone https://github.com/FangchengDou/superwiki.git ~/src/superwiki
cd ~/src/superwiki
node -p "process.platform"  # 应输出 linux
pnpm install --frozen-lockfile
pnpm --filter superwiki... run build
pnpm superwiki --help
```

CLI 可以在纯终端中使用。接入团队前，在同一发行版内运行 `gh auth status --active --hostname github.com`，确认登录账号。如果 `gh` 无法识别 `--active`，请更新 Linux 版 GitHub CLI。使用知识库问答或助手时，再用 `command -v codex`、`codex --version` 和 `codex login status` 检查 Linux 版 Codex。

桌面工作台需要 WSLg。在有图形会话的 WSL 终端运行 `pnpm dev`，即可在 Windows 桌面看到工作台。打开项目时选择 Linux 路径，例如 `/home/<用户名>/src/my-project`。如果 Electron 提示缺少共享库，可在仓库根目录运行 `ldd apps/desktop/node_modules/electron/dist/electron | grep 'not found'` 查看缺项。本次验证使用的 Ubuntu 26.04 已有 GTK 3，通过以下命令补齐了 NSS、音频库和中文字体：

```sh
sudo apt install libnss3 libasound2t64 fonts-noto-cjk
```

运行 `pnpm test` 可验证 CLI、成员和 Curator 的本地流程。在 WSLg 中运行 `pnpm verify` 还会验证桌面交互和开发窗口热重启。

## 双成员复用实验

成员 A 恢复中断的采样作业后，分享自己验证过的方法。实验检验成员 B 能否在另一个代码检出读取这条经验，恢复自己的作业，并引用实际使用的 Wiki 版本。需要 Python 3、可运行任务的 Agent CLI、已安装的 SuperWiki CLI，以及允许成员分享内容的专用 GitHub Wiki 仓库和正在运行的 Curator。

1. 从源码根目录运行以下命令，使用新的实验目录。把示例仓库名换成测试 Wiki。脚本会准备同一代码项目的 A、B 两份检出，每份都有中断的采样任务和独立的校准作业。

   ```sh
   python3 tests/e2e/prepare-demo.py ./artifacts/team-demo
   superwiki project join owner/test-wiki --project ./artifacts/team-demo/A
   superwiki project join owner/test-wiki --project ./artifacts/team-demo/B
   python3 tests/e2e/member-session.py A ./artifacts/team-demo --out ./artifacts/team-demo/session-A
   ```

2. 在 A 的检出预览并分享会话生成的草稿，等该分享完成整理并合并到测试 Wiki 的默认分支。
3. 从源码根目录运行 B 会话。Windows 上可以用 `python.exe` 启动脚本。若 Agent 的工作区沙箱无法读取宿主的私有 GitHub 登录，在 A 的分享合并后，先从已登录的终端运行 `superwiki.cmd wiki sync --project ./artifacts/team-demo/B --json`，核对返回的提交包含该分享，再启动 B。Agent 仍会自行同步，结果文件中的 `stale` 记录它实际使用了在线还是离线快照。

   ```sh
   python3 tests/e2e/member-session.py B ./artifacts/team-demo --out ./artifacts/team-demo/session-B
   ```

两次会话分别保存提示词、工具轨迹和最终答复。脚本检查原作业接续完成、其他作业保持原状，并把结果写入各输出目录的 `result.json`。B 的检查还要求答复带有实际运行标识和同步到的提交版本。

## 知识整理与问题跟进配置

Curator 默认轮询。桌面「团队知识 → 团队助手」按仓库在本机保存触发方式、回调地址、端口与签名密钥，CLI 启动时也会读取。未保存配置时，CLI 仍可通过环境变量 `SUPERWIKI_WEBHOOK_PORT` 和 `SUPERWIKI_WEBHOOK_SECRET` 启用 Webhook。

配置公网 HTTPS 入口，将请求转发到 `http://127.0.0.1:<端口>/github`。在仓库 Webhook 设置中填写公网回调地址，选择 `application/json`、相同密钥及 Pull requests、Pull request reviews、Pull request review comments、Issues 和 Issue comments 事件。启动 Curator 后，创建或重投 Webhook 即可在桌面确认本次运行收到的签名投递（含 `ping`）。Webhook 模式启动时补扫一次，随后只响应事件与手动补扫。

发布正式版时，将 `pnpm package:cli` 生成的 `superwiki-<版本>.tgz` 与桌面安装包一起上传到产品仓库的 GitHub Release。先在新的代码检出安装该附件，运行 `superwiki project join` 并打开返回的知识首页，再迁移已有团队 Wiki。

团队分发自建版本时，可在初始化空 Wiki 前设置 `SUPERWIKI_INSTALL_URL`，指向成员可访问的 HTTPS 安装指南。该地址会写入团队仓库首页的接入提示词。
