# SuperWiki

SuperWiki 让团队成员的 Codex 在独立任务中复用彼此验证过的经验。成员在自己的代码检出中工作，正式知识来自独立 GitHub Wiki 仓库默认分支的 Markdown 快照。草稿在成员确认分享后进入投稿 PR。Curator 在同一 PR 整理并留下来源。

团队知识库的目录、个人投稿区和 Skill 收录方式见[团队 Wiki 目录与收录规范](docs/wiki-format.md)。

## 安装

需要 Node.js 24 或更高版本、Git、已登录的 GitHub CLI 和 Codex CLI。开发与构建使用 pnpm 11。管理员和参与真实实验的成员可以共用一个测试账号，也可以使用各自有权限的账号。确认当前登录身份可执行 `gh api user --jq .login`。

从本仓库根目录构建 CLI 安装包与 macOS 桌面应用。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm package:cli
npm install -g ./artifacts/superwiki-0.2.0.tgz
superwiki --help
pnpm package:desktop
```

CLI 安装包包含运行代码、Wiki 模板、成员 Skill 和独立 Curator 入口。也可以直接运行 `node apps/cli/dist/cli.js`。如果团队使用未公开的构建，可用 `SUPERWIKI_INSTALL_URL` 指向该版本的安装说明，初始化时会写入 Wiki 首页的接入提示词。

## 开始使用

桌面工作台只绑定一个本地代码项目和一个团队知识库。首次打开时创建或加入知识库，之后直接进入这个项目。

首次加入后，知识库首页会给出一条可复制的提示词。在当前项目的 Agent 会话里描述你要做的任务，再粘贴提示词，让 Agent 查找适用的团队经验并给出来源。

管理员打开桌面应用，选择「创建团队知识库」，填写仓库名并确认可见性。随后在「项目设置」复制成员接入说明，在指定的维护机器上点侧栏「管理员模式」，打开「Curator」并启动进程。已创建空仓库的管理员也可直接使用终端。

```sh
superwiki init owner/team-wiki
superwiki curator run --repo owner/team-wiki
superwiki curator status --repo owner/team-wiki
```

Curator 在独立进程中轮询。管理员可以关闭桌面窗口，再用 `superwiki curator status --repo owner/team-wiki --json` 查看最近轮询时间、处理记录、错误和日志位置。一个知识库选定一台维护机器即可。

接入 GitHub Webhook 时，在 Curator 启动环境中设置 `SUPERWIKI_WEBHOOK_PORT` 与 `SUPERWIKI_WEBHOOK_SECRET`。服务监听本机 `127.0.0.1` 的 `/github`，通过管理员配置的 HTTPS 接收地址转发 GitHub 的 PR、Issue 和 Issue 评论事件。轮询和签名通过的事件共用同一套处理逻辑。

将团队 Wiki 首页「开始使用」里的提示词粘贴到目标代码项目的 Codex 会话。首页已填好实际仓库地址。管理员也可复制下面的模板，把两处 `<团队知识库地址>` 换成自己的 GitHub 仓库。不同机器、独立检出可以绑定同一个 Wiki。

```text
请在当前代码项目里帮我安装并配置 SuperWiki。

官方安装说明：https://github.com/leeif/superwiki#安装
团队知识库：<团队知识库地址>

先确认当前代码项目目录，按官方说明安装或复用 SuperWiki CLI，检查 GitHub 登录。然后执行 superwiki join <团队知识库地址>，绑定知识库、安装成员 Skill 并完成首次同步。

验证 Skill 已安装且能读取同步后的 Wiki 索引。告诉我项目目录、本地个人目录、绑定的知识库和同步到的 Git 版本。需要登录或授权时说明具体步骤。本次只配置成员接入。
```

终端接入使用仓库地址或 `owner/repo`。

```sh
superwiki join owner/team-wiki
superwiki sync --json
```

`init` 创建四个团队 Wiki 索引和英文成员模板 `templates/member/`。`join` 在代码项目中生成 `.superwiki/members/<login>/index.md` 和 `inbox/`，已有成员沿用已收录资料，重复加入保留本地编辑。需要分享个人首页时，执行 `superwiki share-profile` 创建 PR。普通经验或完整 Skill 可以放进个人 `inbox/`，然后逐项投稿。

`join` 安装 `.agents/skills/superwiki/SKILL.md`，在 Git 本地排除文件中忽略 `.superwiki/`，并返回 Wiki 版本和索引位置。成员继续照常交代任务。Codex 遇到相关问题时通过成员 Skill 查询正式知识，收工时把可复用的观察写入 `.superwiki/drafts/`。成员也可以在桌面「待分享」点「让 Agent 整理本次经验」，把提示词粘贴到刚完成任务的 Agent 会话。等 Agent 给出标题，回到「待分享」点「刷新」，选择这条经验，预览后确认分享。终端也可显式发布指定的 Markdown 或整个 Skill 目录。

```sh
superwiki preview .superwiki/drafts/example.md
superwiki publish .superwiki/drafts/example.md
superwiki preview .superwiki/drafts/resume-run
superwiki publish .superwiki/drafts/resume-run
superwiki activity
```

在桌面知识库点「编辑此页」，或从侧栏打开「编辑知识库」，可直接修改团队 Wiki 仓库的文本文件、新建、移动或删除文件。在「查看改动」核对 Git 差异、填写标题，然后点「推送并创建 PR」。推送目标默认为团队仓库，也可选择自己已有的 fork。普通 PR 由成员在 GitHub 审阅合并，合并后点「刷新知识」读取新版。

投稿 PR 的第一个提交将原文或完整 Skill 放入 `wiki/members/<login>/inbox/`。正式快照排除所有成员投稿区。Curator 在该 PR 整理、更新索引并写回结果。具备验证依据的常规领域新增可自动合并，项目规则、既有条目变更、成员职责及冲突结论交维护者审阅。投稿合并后，其他成员同步即可读到带来源的正式条目。网络中断且已有缓存时，`sync --json` 返回上一次同步的目录、版本和 `stale: true`。

找不到团队答案时，成员可从「团队问答」或知识库的无搜索结果页点「向团队提问」，在工作台填写问题、已查阅的知识和需要的验证依据，确认后由本机已登录的 GitHub CLI 在团队 Wiki 仓库创建带有 `bounty` 标签的 Issue。Curator 通过轮询处理和分派，在原 Issue 接收补充证据，由提问方验证并关闭。「我的待办」显示需要本人回复、验证或修改的事项，「我的投稿」跟踪 PR 和正式条目。每位成员都可以在侧栏开启「管理员模式」，继续使用成员功能，也可以启动本机 Curator，或从「待审阅」进入 GitHub 核对改动并合并 PR。工作台在本机记住开关状态。GitHub 根据当前账号的仓库权限和分支规则决定是否允许合并。

## 验证和开发

本地打开工作台运行 `pnpm dev`（`pnpm desktop`、`pnpm dev:desktop` 等价）。electron-vite 会启动本机开发服务并打开 Electron。界面采用 React、React Router 和 Tailwind CSS。修改组件或样式后，Vite 会更新当前窗口，兼容的组件修改可通过 React Fast Refresh 保留输入和界面状态。修改主进程、preload 或 core 后，关闭窗口并重新运行 `pnpm dev`。正式构建从安装包内加载静态资源。

`pnpm test` 构建各包并运行集成测试。测试在临时 Git 仓库中执行，不需要真实 GitHub 账号。`pnpm test:desktop` 在图形会话中运行真实 Electron 交互回归。

使用 `python3 tests/e2e/prepare-demo.py <新目录>` 创建同一项目的两份检出、两个实际中断的任务和各自的校准作业。在两个检出中加入同一个专用测试 Wiki 后，运行下面的 A 会话。在桌面预览并分享 A 的草稿，等 Curator 在原 PR 合并后，再运行 B 会话。脚本分别保留业务提示、工具轨迹、最终答复和实验核对结果。

```sh
python3 tests/e2e/member-session.py A <测试根目录> --out <新的A记录目录>
# A 的投稿合并后
python3 tests/e2e/member-session.py B <测试根目录> --out <新的B记录目录>
```

| 路径 | 职责 |
| --- | --- |
| `apps/cli` | 终端命令、JSON 输出和离线安装包 |
| `apps/desktop` | Electron 主进程、受限的 preload 接口和工作台 |
| `packages/core` | 项目接入、知识快照、草稿确认、GitHub 投稿及活动 |
| `packages/curator` | 独立整理进程、投稿审阅与 Bounty 分流 |
| `assets` | 团队 Wiki 模板、成员 Skill 和 Curator 指令 |
