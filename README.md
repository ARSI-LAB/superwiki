<p align="center">
  <img src="apps/desktop/src/main/superwiki-dock.png" width="112" height="112" alt="">
</p>

<h1 align="center">SuperWiki</h1>

<p align="center">
  <strong>从团队成员与 Agent 的日常协作中提取经验，让其他成员的 Agent 也能在后续任务中用上。</strong>
</p>

<p align="center">
  <a href="#quick-start">桌面端快速开始</a> ·
  <a href="#installation">安装部署</a> ·
  <a href="#docs">使用文档</a> ·
  <a href="https://github.com/ARSI-LAB/superwiki/issues">问题反馈</a>
</p>

## ℹ️ 简介

成员用 Agent 开发、排障或梳理需求时，会话里会留下对后续任务有用的项目规则、工作流程、业务知识和决策背景。SuperWiki 将这些经验整理成可分享的草稿，经成员确认后归档到按项目管理的团队 Wiki。队友的 Agent 遇到类似任务时，可以从团队经验中获取关键背景和适用条件，更快找到合适的处理流程。过去会话中整理出的失败尝试和原因，也能帮助它避开已知错误，减少重复试错。

![SuperWiki 架构图，展示成员使用 Agent 产生经验、个人经验归档、团队知识整理，以及知识反馈给成员的过程。](docs/img/superwiki-architecture.png)

Collector 从会话中提取经验，Personal Experience Manager 对照已有记录整理草稿，Curator 通过 Dreaming 把值得复用的成员经验整理成团队知识。团队 Wiki 以 GitHub 仓库保存，每个项目有独立的知识和成员目录。

<a name="installation"></a>

## 📦 安装部署

### 桌面端

从 [SuperWiki Releases](https://github.com/ARSI-LAB/superwiki/releases/latest) 下载对应附件。

| 平台 | 下载文件 | 安装方式 |
| --- | --- | --- |
| Windows x64 桌面端 | `SuperWiki-Setup-<版本>-x64.exe` | 运行安装程序。 |
| macOS Apple 芯片桌面端 | `SuperWiki-<版本>-arm64-mac.zip` | 解压后，将 SuperWiki.app 拖入「应用程序」。 |
| Ubuntu / Debian amd64 桌面端 | `SuperWiki-<版本>-amd64.deb` | 在下载目录运行 `sudo apt install ./SuperWiki-<版本>-amd64.deb`，安装后运行 `superwiki-desktop`。 |

将安装命令中的 `<版本>` 换成下载文件的实际版本号。接入团队前，请准备 Git 和已登录的 GitHub CLI（`gh auth login`），并确认账号对目标团队知识库有 **Write** 或更高权限。使用桌面 Agent 助手或默认的 Codex 会话采集配置时，请安装 Codex CLI 并运行 `codex login`。

### 独立 CLI

安装 Node.js 24 或更新版本，下载同一 Release 的 `superwiki-<版本>.tgz`。以 0.8.0 为例，在下载目录安装并验证。

```sh
npm install --global ./superwiki-0.8.0.tgz
superwiki --help
```

源码启动与打包步骤见[开发与验证](docs/development.md)。

<a name="quick-start"></a>

## 🚀 桌面端快速开始

下面以构建工具项目排查 CI 依赖缓存未命中为例，从连接代码仓库开始，走到团队成员和 Agent 能查阅整理后的经验。截图来自 Windows 桌面端的演示项目。

### 1. 配置项目

打开 SuperWiki，点「选择知识库」，输入团队 Wiki 的 GitHub 地址。如果团队还没有 Wiki，先点「创建团队知识库」并添加项目。选择 Wiki 中的项目和本地代码仓库，点「连接并同步」，然后安装项目 Skill 并进入项目。

![SuperWiki 连接项目页面，显示已选择的团队知识库和构建工具项目。](docs/img/superwiki-desktop-connect.png)

也可在本地代码仓库中运行 `superwiki project join owner/team-wiki --project-id storefront`，或使用团队 Wiki 首页生成的接入提示词。权限调整后，可在桌面刷新项目或重新运行接入命令。

### 2. 从会话提取个人经验

- **手动选一段会话**。打开「待分享 → 整理单个会话」，在「从对话记录整理」中选中排查 CI 依赖缓存的 Codex 会话，点「整理为草稿」。
- **定时整理更新的会话**。打开「我的工作 → 个人自动化」，在「从 Agent 会话整理经验」中开启「自动整理经验」并设置时间或间隔。到点后，SuperWiki 会读取这个项目新增或续写的会话，生成的草稿同样出现在「待分享」。

![SuperWiki 整理单个会话对话框，已选中排查 CI 依赖缓存未命中的会话。](docs/img/superwiki-desktop-session.png)

「自动检测历史对话」支持向下滚动加载更早的本项目会话；也可选择属于本项目的 `.jsonl` / `.jsonl.zst` 文件，或把提示词发给原 Agent 整理。可用 `superwiki assistant review` 手动触发批量整理。首次自动扫描覆盖最近七天，此后从上次成功扫描处继续。

### 3. 预览草稿并分享

在「待分享」选中生成的经验，点「预览分享」，核对目标仓库、投稿路径和文件差异。点「确认分享并提交 PR」后，可在「我的分享」查看进度。

![SuperWiki 确认分享草稿对话框，显示 CI 依赖缓存排查经验的投稿路径和文件差异。](docs/img/superwiki-desktop-share.png)

### 4. 将个人经验整理为团队经验

分享 PR 合入后，个人经验归档到项目 Wiki 的 `members/<成员名>/`。Curator 通过 Dreaming 阅读这些归档，将可复用的内容提炼为团队经验，并保留个人经验的来源链接。

| 团队知识目录 | 本例整理出的内容 |
| --- | --- |
| `rule/` | CI 缓存键规则，明确应纳入操作系统、Node.js 主版本和 pnpm 锁文件哈希。 |
| `workflow/` | 排查缓存未命中的流程，从查看运行日志到重跑验证。 |
| `skill/` | 供 Agent 调用的缓存诊断 Skill，比较两次运行的缓存键并定位差异。 |
| `memory/` | 记录项目选择缓存 pnpm store 的背景，以及仍按锁文件安装依赖的原因。 |

其他成员打开同一项目的「知识库」，点「刷新知识」，即可搜索和查看已有的团队经验。安装了项目 Skill 的 Agent 也可以在相关任务中查阅这些条目。

![SuperWiki 知识库的目录树显示成员原文和 rule、workflow、skill、memory 四类团队知识，右侧打开 CI 依赖缓存排查流程并列出来源。](docs/img/superwiki-desktop-knowledge.png)

### 项目 Skill 与 Issue / PR 协作

- **知识引用和使用记录。** 项目 Agent 可以从团队 Wiki 的固定快照检索经验并引用具体版本。「项目设置 → 项目 Skill」显示近 7 天的 Skill 同步触发次数，成功、离线和失败均计数；手动同步、桌面助手和直接读 Markdown 不计。已有项目需更新 CLI 和已安装的项目 Skill。
- **自动跟进分派。** 开启「自动跟进分派给我的事项」后，个人助手可以检查当前项目分派给自己的开放 Issue 和 PR、核对资料并答复或追问；关闭自动跟进后，手动检查只准备回复草稿。自动续改须另有自动分享授权，仅修改本人同仓投稿已改动的本人目录 Markdown，按配置检查敏感信息，不代签审批。
- **人工交接与结案。** 按 GitHub 的 `assignees` 和 `needs-human` 决定下一步。「团队待办」可认领无人处理的人工事项，「我的待办」显示分派给自己的事项。普通 Issue 回复后可交回自动处理；团队能复用的结论先写入 Wiki，再回帖结案。具体分派、复查和裁决见 [Issue / PR 协作规则](docs/issue-pr-workflow.md)。
- **运行记录。** 个人自动化页面可查看每次运行的结果、相关 Issue 或 PR，以及自动分享 PR 的当前状态；离线时标注缓存。由 CLI 查看待办可用 `superwiki task list --json`；`superwiki task claim`、`release`、`transfer`、`finish` 用于交接。待确认回复可通过 `superwiki assistant status --json` 查阅，再用 `superwiki assistant reply --issue <编号> --revision <version> --body-file <回复文件>` 提交。

<a name="docs"></a>

## 📖 使用文档

| 文档 | 涵盖内容 |
| --- | --- |
| [团队 Wiki 格式](docs/wiki-format.md) | 多项目目录、规则和流程的收录方式、成员经验的归档位置。 |
| [Dreaming 工作流程](docs/team-dreaming.md) | 从成员经验整理团队知识的收录条件和发布方式。 |
| [Issue / PR 协作规则](docs/issue-pr-workflow.md) | 自动化分派、人工待办、交接与结案。 |
| [协作术语](GLOSSARY.md) | 团队知识和项目协作的用词。 |
| [团队自动化配置](docs/development.md#知识整理与问题跟进配置) | 轮询方式、运行配置和使用的 Agent 环境。 |
| [开发与验证](docs/development.md) | 从源码启动、打包、安装验证和测试。 |

## 🛠️ 开发与反馈

桌面端和 CLI 位于 `apps/`，项目接入、经验采集和团队整理的共享实现位于 `packages/`。提交代码前请参考 [仓库开发约定](AGENTS.md)，按改动范围选择检查。报告问题时，可在 Issue 中附上 SuperWiki 版本、运行平台和复现步骤。[提交 Issue](https://github.com/ARSI-LAB/superwiki/issues) · [查看 PR](https://github.com/ARSI-LAB/superwiki/pulls)
