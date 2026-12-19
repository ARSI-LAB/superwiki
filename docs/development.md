# 开发与验证

在 SuperWiki 源码根目录运行以下命令。使用 Node.js 24 或更高版本，pnpm 版本见根目录 [package.json](../package.json) 的 `packageManager`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

`pnpm dev` 使用 electron-vite 打开桌面工作台。界面代码支持热更新，主进程代码变更后会重新构建并重启 Electron，preload 变更后会重新构建并刷新窗口。构建后，可从源码目录运行 `node apps/cli/dist/cli.js --help` 检查 CLI。

在 Windows 上，从 PowerShell 或命令提示符进入源码目录，使用 Windows 版 Node.js、pnpm、Git 和 GitHub CLI。安装工具后重新打开终端，运行 `gh auth login` 登录团队账号。运行 Curator 的机器还需要已登录的 Agent CLI，支持 PATH 中的原生程序或 npm 全局安装入口。桌面起始页会自动显示 Git、gh 和 Codex 的版本、路径及 gh 登录状态，「设置 → 本机」中也可手动检查。创建、初始化或加入表单会在提交前列出缺项，修复后可点「重新检查」。普通成员首次接入需要 Git 和已登录的 gh。具体依赖见 [Agent CLI 启动实现](../packages/curator/src/agent.ts)。

| 命令 | 用途 |
| --- | --- |
| `pnpm check` | 构建共享包并运行类型、ESLint 和 Prettier 检查。 |
| `pnpm format` | 按仓库规则整理 TypeScript、JavaScript 测试和桌面样式。 |
| `pnpm test:unit` | 测试包和进程的导入边界、Agent 分页搜索与阅读、固定版本引用核对，可独立运行。 |
| `pnpm verify` | 本地完整验证。按工作区依赖顺序构建一次，然后运行静态检查、单元、集成和 Electron 测试；需要图形会话。 |
| `pnpm test` | 构建 CLI 及其依赖，运行单元和集成测试。在临时 Git 仓库中验证成员接入、离线快照、分享和 Curator 处理流程，GitHub 交互使用测试替身。 |
| `pnpm test:dev` | 在临时源码副本中触发两次主进程热重启，每次检查真实窗口的首页和 IPC。 |
| `pnpm test:desktop` | 在图形会话中后台启动 Electron，隐藏窗口并运行全部桌面交互回归。调试时可设置 `SUPERWIKI_TEST_BACKGROUND=0` 显示窗口。 |
| `pnpm package:cli` | 将 CLI、Wiki 模板、成员 Skill 和独立 Curator 入口打包到 `artifacts/`。 |
| `pnpm package:desktop` | 在当前系统打包，输出到 `apps/desktop/release/`。Windows 生成 NSIS 安装程序，macOS 生成包含 SuperWiki.app 的 ZIP，Linux 生成 Debian 包。 |

CLI 和 Electron 构建通过共享包的 `exports` 和 `superwiki-source` 条件直接消费源码。新增共享入口时在所属包声明导出；允许渲染进程调用的纯模块同时声明 `browser`。普通 Node 消费者使用 `dist` 导出。桌面与独立 CLI 复用同一构建脚本分发后台工作器和资源。各层职责见[仓库开发约定](../AGENTS.md)。

修改团队自动化时，[工作器](../packages/curator/src/curator-worker.ts)负责进程、命令和状态落盘，[单轮扫描](../packages/curator/src/curator-scan.ts)负责执行任务与复核冲突，[调度](../packages/curator/src/schedule.ts)根据完成、中断和失败情况更新下次运行时间。调整停止或恢复逻辑时，同时检查调度单测和 Curator 生命周期集成测试。

独立检视工作器通过 [ARSI 插件入口](../assets/review-skill/src/arsi-plugin/index.mjs)定位策略，通过[评测插件入口](../assets/review-skill/src/evaluator-plugin/index.mjs)准备回放并跟踪模型调用。改动评测插件时要同步维护 `evaluatorSources`，以便缓存识别实现变化。评测、筛选和报告共用[检视结果格式与上限](../assets/review-skill/src/finding-summary.mjs)。[回放集成测试](../tests/integration/review-replay.test.mjs)从构建后的 CLI 加载插件，使用临时 Git 仓库和本地 Codex 替身。

日常修改可以先运行 `pnpm typecheck`。TypeScript 会沿项目引用检查共享包、CLI 和桌面代码，在新检出中也能独立运行。已有最新构建时，用 `pnpm test:integration` 或 `pnpm test:electron` 单独重跑对应套件。

在 Linux 虚拟显示器中运行桌面回归可用 `SUPERWIKI_TEST_BACKGROUND=0 xvfb-run -a pnpm test:desktop`。窗口显示在 Xvfb 内，Playwright 可以直接执行鼠标点击。隐藏窗口时，即使按钮已经可见、可用且位置稳定，点击仍可能长时间等待。

调试单个桌面场景可在 `pnpm build` 后运行 `node --test tests/e2e/wiki-editor.test.mjs`。问答、知识编辑、项目切换和活动列表各自建立独立的临时 Git 仓库、GitHub 替身和 Electron 配置。设置 `SUPERWIKI_TEST_DESKTOP_EXECUTABLE` 为已打包应用的可执行文件绝对路径，可以用同一套测试验收桌面包。Windows 上先运行 NSIS 安装程序，再把这个变量指向安装目录的 `SuperWiki.exe`。安装版与 `win-unpacked` 共用应用标识，同时测试这两个副本时，开始菜单快捷方式可能指向临时目录。

在 macOS 上，设置 `SUPERWIKI_TEST_DESKTOP_EXECUTABLE` 指向已打包的 `SuperWiki.app/Contents/MacOS/SuperWiki`，然后运行 `node --test tests/e2e/macos-notifications.mjs`。此测试通过临时项目发送两条真实通知，核对重复刷新后的通知中心记录，并验证逐项完成待办时对应提醒和 Dock 角标同步减少。首次运行时，如果 macOS 询问是否允许 SuperWiki 发送通知，请选择「允许」。

### 真实 Codex 的线上 Dreaming 回归

先运行 `pnpm test` 构建 CLI，再使用已登录的 Codex CLI 执行下列命令。三组用例只提交合成材料，Git 读写使用临时 bare 仓库，GitHub API 由本地替身响应。普通回归跳过这三组模型调用。

```sh
SUPERWIKI_TEST_REAL_DREAMING=1 node --test --test-name-pattern='真实 Codex' tests/integration/curator.test.mjs
```

## 持续集成与发布

[CI 工作流](../.github/workflows/ci.yml) 在 PR 以及 `main`、`master` 的推送上运行。macOS 和 Windows 执行 `pnpm verify`。Ubuntu 24.04 amd64 执行 `pnpm test`，然后构建并安装 `.deb`，在 Xvfb 图形会话中用安装后的工作台验证知识快照和 IPC。各平台使用相同的[工作区安装步骤](../.github/actions/setup-workspace/action.yml)，从根目录的 `packageManager` 和锁文件确定 pnpm 与依赖版本。

[发布工作流](../.github/workflows/release.yml) 由推送版本标签触发。标签用 `v` 加版本号，例如 `v1.2.3`，须与根目录、CLI 和桌面端三个 `package.json` 的版本一致。有预发布后缀的标签生成 GitHub 预发布版。

在一次性的 Ubuntu 24.04 amd64 环境中，安装工作区依赖后可运行 `bash scripts/verify-linux-deb.sh` 复现 Linux 打包验收。脚本用 `sudo apt-get` 安装 `binutils`、`xz-utils` 和虚拟显示工具，构建并安装当前源码的 DEB，然后以当前普通用户打开工作台。

发布时先核对标签提交属于远端 `master` 历史，再查同仓库、`master`、相同完整提交 SHA 最近一次由推送或手动触发的 `ci.yml`。成功就复用，运行中则等待，失败或取消会阻止公开。缺少记录时，发布工作流在固定的标签提交上补跑 CI。

安装包作业与上述检查并行。CLI 压缩包在空目录安装，以本地 Git 仓库和 GitHub 测试替身验证初始化和接入。桌面端分别解压 Mac ZIP、安装 Windows NSIS 和 Ubuntu amd64 DEB，从安装目录启动 Electron 验证 IPC。发布作业等 CI 和安装验收全部通过，再核对附件、Windows 更新清单、安装器长度与摘要。上传到 GitHub Release 草稿后，逐件比对 GitHub 的附件摘要，通过后公开。上传中断可重跑失败作业，已公开版本的修正使用新版本号。

## Windows 安装与升级验收

在已登录桌面的原生 Windows PowerShell 中，从源码仓库运行以下命令。脚本会以当前源码构建两个版本号不同、测试应用标识相同的 NSIS 包，通过本机 HTTP 更新源验证下载、安装和自动重启。旧版是测试用基线；工作台使用独立的测试数据。

```powershell
$run = Join-Path $env:TEMP ("swu-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
.\scripts\windows-dist-smoke.ps1 -Root $run -Source (Get-Location).Path
```

验收也覆盖离线安装的 npm CLI、开始菜单快捷方式和升级后的桌面 IPC。成功后卸载测试应用，压缩包和安装器保存在 `$run\dist`。失败后可在同一路径加 `-Resume` 重试。全量源码回归单独运行 `pnpm verify`。

## WSL 2

在 WSL 终端中使用 Linux 版 Node.js 24 或更高版本，以及根目录指定版本的 pnpm。在 Linux 主目录单独检出源码，让 pnpm 安装 Linux 版 Electron、esbuild 等依赖，也让开发服务器能收到源码变更通知。

```sh
mkdir -p ~/src
git clone https://github.com/ARSI-LAB/superwiki.git ~/src/superwiki
cd ~/src/superwiki
node -p "process.platform"  # 应输出 linux
pnpm install --frozen-lockfile
pnpm --filter superwiki... run build
pnpm superwiki --help
```

CLI 可以在纯终端中使用。接入团队前，在同一发行版内运行 `gh auth status --active --hostname github.com`，确认登录账号。如果 `gh` 无法识别 `--active`，请更新 Linux 版 GitHub CLI。使用 Agent 助手或自动化时，再用 `command -v codex`、`codex --version` 和 `codex login status` 检查 Linux 版 Codex。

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
   superwiki project join owner/test-wiki --project-id storefront --project ./artifacts/team-demo/A
   superwiki project join owner/test-wiki --project-id storefront --project ./artifacts/team-demo/B
   python3 tests/e2e/member-session.py A ./artifacts/team-demo --out ./artifacts/team-demo/session-A
   ```

2. 在 A 的检出预览并分享会话生成的草稿，等该分享完成整理并合并到测试 Wiki 的默认分支。
3. 从源码根目录运行 B 会话。Windows 上可以用 `python.exe` 启动脚本。若 Agent 的工作区沙箱无法读取宿主的私有 GitHub 登录，在 A 的分享合并后，先从已登录的终端运行 `superwiki.cmd wiki sync --project ./artifacts/team-demo/B --json`，核对返回的提交包含该分享，再启动 B。Agent 仍会自行同步，结果文件中的 `stale` 记录它实际使用了在线还是离线快照。

   ```sh
   python3 tests/e2e/member-session.py B ./artifacts/team-demo --out ./artifacts/team-demo/session-B
   ```

两次会话分别保存提示词、工具轨迹和最终答复。脚本检查原作业接续完成、其他作业保持原状，并把结果写入各输出目录的 `result.json`。A 必须在本轮新增或修改非空草稿。B 要在续跑前同步并读到所引用条目的正文，答复中需给出实际运行标识和对应提交的固定链接。`evidence` 记录工具轨迹中可核对的命令序号和文章路径。若 Agent 完全隐藏同步、阅读或续跑输出，脚本无法核对这些步骤。

若要判断 B 能否只靠项目文件完成任务，可另建一份相同的中断现场，跳过接入，在没有项目 Skill 和知识缓存的 B 检出运行对照。两组使用同一模型和提示词。

```sh
python3 tests/e2e/prepare-demo.py ./artifacts/team-control
python3 tests/e2e/member-session.py B ./artifacts/team-control --control --out ./artifacts/team-control/session-B
```

先对照运行编号、分块进度、累计命中数和校准作业，再核对团队经验是否改变了操作或交付结果。`elapsedSeconds`、`commandCount` 和 `commandOutputChars` 分别记录耗时、已完成的命令数和命令输出字符数。字符数只反映工具返回的文本量。比较效率需要重复实验。修改轨迹判定时，可用 `python3 tests/unit/test_member_session.py` 离线验证正反例。

## 知识整理与问题跟进配置

个人助手按本地检出、Wiki 仓库、项目标识和成员账号分别保存配置。桌面恢复自动化时会核对项目绑定，当前打开的项目还会核对会话中的成员账号。常驻和单次任务都由[启动进程](../packages/curator/src/member-process.ts)传递这四项信息。[工作器](../packages/curator/src/run.ts)在读取配置和取锁前校验绑定，发现改绑就退出。配置中的 `enabled` 必须是布尔值，`login` 必须与绑定成员一致，否则个人自动化按关闭处理。

个人和团队自动化共用[成果概览和任务列表](../apps/desktop/src/renderer/Automation.tsx)。个人任务开关直接启停对应工作器。个人成果取自该轮 `reviewResult`，分别统计本轮新建或更新的草稿文件、提交审阅的 PR 和留下待核对的草稿。团队成果取自 `DreamReport`，按最终校验的 Git 树统计新增和更新的正式 Markdown 页面，以及本轮验证通过的去重固定来源链接。缺少统计的记录只展示已有摘要。

Curator 从已绑定项目读取团队知识库和项目标识。桌面端与 CLI 共用项目目录下的 Curator 配置。默认位置为 `~/.superwiki/curator/<owner>/<repo>/<projectId>/config.json`。`tasks` 中每项任务单独保存 `enabled` 和 `schedule`，每日任务使用本机时间 `time`，间隔任务使用 `intervalMinutes`（1 到 10080 分钟）。在「团队自动化」中打开单个任务开关即可按设定频率运行，关闭最后一项会停止后台。通过「更多操作」关闭团队自动化会保留任务选择，点「开启团队自动化」可一起恢复。后台关闭时单独打开开关只启用该项。运行中可直接修改频率，展开任务也可点「运行一次」。切换触发方式时，每日默认 18:00，间隔默认 3 分钟（合入、提问）或 1440 分钟（整理、代码审查）。旧版独立开关和全局轮询配置不再读取，旧版常驻状态也不会触发自动启动。升级后请重新核对各任务设置，再手动开启团队自动化。

运行快照 `status.json` 保存恢复任务所需的截止时间。CLI 和桌面仅对正在运行且已启用的任务返回有效的 `nextScan`。轮询使用各任务保存的间隔，测试可以显式传入 `pollIntervalMs`。提前手动运行保留原定时间，常驻进程恢复时补跑错过的每日任务，到期执行失败后一分钟重试。显式停止后不会自行恢复。

团队分发自建版本时，可在初始化空 Wiki 前设置 `SUPERWIKI_INSTALL_URL`，指向成员可访问的 HTTPS 安装指南。该地址会写入团队仓库首页的接入提示词。
