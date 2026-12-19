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

### 可选的代码检视 Skill 评测

仅在使用 ARSI 检视流程的代码仓启用。请先准备 Node.js 24.19 或更高的 24.x 版本、pnpm 和已登录的 GitHub CLI。代码仓默认分支要有 `AGENTS.md`、`.github/review/skill/SKILL.md` 和 `.github/review/context-routes.json`。评测默认从近 60 天选择 3 个不同的已合并 PR，要求有行内审阅和修复证据，并排除已被 Wiki 引用或用于学习的样本。

在已接入的代码目录运行 `superwiki review-skill enable --via-fork on` 可通过自己的 fork 提 PR，请先创建该 fork。主仓有推送权限时可用 `--via-fork off` 直提。省略选项会沿用当前设置。更换方式前请停止本机团队自动处理。用 `superwiki review-skill status --json` 查看运行结果。已通过评测但发布中断时，运行 `superwiki review-skill publish <候选编号>` 重试。

<a name="quick-start"></a>

## 🚀 桌面端快速开始

下面以构建工具项目排查 CI 依赖缓存未命中为例，从连接代码仓库开始，走到团队成员和 Agent 能查阅整理后的经验。截图来自 Linux 桌面端的演示项目。

### 1. 配置项目

打开 SuperWiki，点「填入已有 Wiki 地址」，输入团队 Wiki 的 GitHub 地址。如果团队还没有 Wiki，先点「创建团队知识库」并添加项目。选择 Wiki 中的项目和本地代码仓库，点「连接并同步」，然后安装项目 Skill 并进入项目。

![SuperWiki 连接项目页面，显示已选择的团队知识库和构建工具项目。](docs/img/superwiki-desktop-connect.png)

也可在本地代码仓库中运行 `superwiki project join owner/team-wiki --project-id storefront`，或使用团队 Wiki 首页生成的接入提示词。权限调整后，可在桌面刷新项目或重新运行接入命令。

进入项目后，在首页输入关键词即可搜索团队知识。点「问 Agent 助手」可带入搜索词，已有未发送的消息时可点「追加搜索内容」。点「向团队提问」会把当前内容带入问题草稿，确认后才发布 GitHub Issue。点「快速开始」可以查看操作步骤并复制提示词。

「设置 → 当前项目」管理项目连接、项目 Skill 和成员接入。「设置 → 本机」管理外观、个人经验模型、环境检查和应用更新。

### 2. 从会话提取个人经验

- **手动选一段会话**。打开「待分享 → 整理单个会话」，在「从对话记录整理」中选中排查 CI 依赖缓存的 Codex 会话，点「整理为草稿」。
- **定时整理更新的会话**。打开「我的工作 → 个人自动化」，打开「从 Agent 会话整理经验」右侧的开关即可启动，点任务名可调整时间或间隔。到点后，SuperWiki 会读取这个项目新增或续写的会话，生成的草稿同样出现在「待分享」。

每个排定时间只自动执行一次。整理失败后，可以点「重试」，也可以等到下次计划。失败不会推进扫描进度。已提取但尚未整理的本项目经验会在下一轮一起处理，即使原会话已经移出扫描范围。若要单独暂停整理并保留 Issue 和 PR 跟进，可关闭「自动整理经验」，或运行 `superwiki assistant configure --review-enabled off`。

![SuperWiki 整理单个会话对话框，已选中排查 CI 依赖缓存未命中的会话。](docs/img/superwiki-desktop-session.png)

「自动检测历史对话」会列出已关联到当前项目的 Codex 会话，以及工作目录为项目根目录的未归类会话。滚动到底部可加载更早的记录。也可以点「选择对话文件」打开本项目的 `.jsonl` 或 `.jsonl.zst` 文件，或将提示词复制到原 Agent 会话。整理期间可以关闭对话框，完成后从任务提示打开草稿或冲突项。

批量整理可点「立即整理经验」或执行 `superwiki assistant review`。首次扫描覆盖最近七天更新的项目会话，此后从上次成功扫描处继续。开启「整理后自动提交全部待分享内容」时，请核对目标项目、待分享数量和检查方式。手动操作会变为「整理并提交全部待分享内容」，确认后会尝试提交已有和新增的草稿与 Skill。定时任务不会逐次弹窗。选择「跳过检查，直接提交 PR」需要再次确认。分享前的 Agent 检查在独立临时会话中执行，只接收投稿字段，使用 Codex 默认模型，不继承工作台的模型选择、项目工具或历史记忆。

### 3. 预览草稿并分享

从首页的「待分享」直接点「预览分享」，或在「待分享」页面选中草稿后预览。窗口较窄时，点「草稿列表」切换草稿。分享前请核对目标仓库、投稿路径和文件差异。点「确认分享并提交 PR」后，可在「我的分享」查看进度、最近的审阅意见和变更差异。在 GitHub 完成审阅后切回工作台会刷新列表。合并后，可用「同步并查看知识」阅读对应文章的最新版本，或复制合并时的固定链接。「引用到 Agent 草稿」会追加到现有草稿，发送前仍可编辑。

打开知识库或切回窗口时会核对远端版本。「有更新」表示远端提交与本地快照不同，可点「同步新版本」。离线时仍可阅读已有内容。

![SuperWiki 确认分享草稿对话框，显示 CI 依赖缓存排查经验的投稿路径和文件差异。](docs/img/superwiki-desktop-share.png)

### 4. 将个人经验整理为团队经验

维护者在「团队自动化」中打开单个任务开关后，该任务就会按设定频率运行，关闭最后一项会停止后台。通过「更多操作」关闭团队自动化会保留任务选择，点「开启团队自动化」可一起恢复。后台关闭时单独打开开关只启用该项。运行中可直接修改频率，展开任务也可点「运行一次」。

页首展示最近一次整理的页面变化和引用校验结果。点「查看整理结果」可读摘要并打开关联的求证或裁决。点「运行记录」可查看各任务最近一次运行时间和最近处理的事项。

分享 PR 合入后，个人经验归档到项目 Wiki 的 `members/<成员名>/`。Curator 通过 Dreaming 阅读这些归档，将可复用的内容提炼为团队经验，并保留个人经验的来源链接。

| 团队知识目录 | 本例整理出的内容 |
| --- | --- |
| `rule/` | CI 缓存键规则，明确应纳入操作系统、Node.js 主版本和 pnpm 锁文件哈希。 |
| `workflow/` | 排查缓存未命中的流程，从查看运行日志到重跑验证。 |
| `skill/` | 供 Agent 调用的缓存诊断 Skill，比较两次运行的缓存键并定位差异。 |
| `memory/` | 记录项目选择缓存 pnpm store 的背景，以及仍按锁文件安装依赖的原因。 |

其他成员打开同一项目的「知识库」，点「刷新知识」，即可搜索和查看已有的团队经验。打开搜索结果后会保留检索词，窄窗口下可点「目录与搜索」返回结果列表。项目 Agent 也可以查阅尚未整理进团队流程的成员原文，结合当前代码核对适用条件，并在答复中引用实际采用的版本。

![SuperWiki 知识库的目录树显示成员原文和 rule、workflow、skill、memory 四类团队知识，右侧打开 CI 依赖缓存排查流程并列出来源。](docs/img/superwiki-desktop-knowledge.png)

### 项目 Skill 与 Issue / PR 协作

在已接入的代码目录中，可以手动核对 Agent 能找到哪些经验。先运行 `superwiki wiki sync --json`，再运行 `superwiki wiki search "CI 缓存未命中" --limit 5 --json`。每条结果的 `path` 相对于 `snapshot.root`，`url` 指向对应提交。结果超过上限时，`total` 给出匹配总数。省略 `--limit` 可查看全部结果。

- **知识引用和使用记录。** 项目 Agent 可以从团队 Wiki 的固定快照检索经验并引用具体版本。「设置 → 当前项目 → 项目 Skill」自动更新近 7 天的 Skill 同步触发次数，每次通过 Skill 发起同步计一次，成功、离线和失败均计数；手动同步、桌面助手和直接读 Markdown 不计。已有项目需更新 CLI 和已安装的项目 Skill。
- **自动跟进分派。** 每轮检查分派时都会同步 Wiki 快照，即使没有可自动处理的事项。需要人工处理的事项请查看「我的待办」。开启「自动跟进分派给我的事项」后，个人助手可以检查当前项目分派给自己的开放 Issue 和 PR、核对资料并答复或追问；关闭自动跟进后，手动检查只准备回复草稿。自动续改须另有自动分享授权，仅修改本人同仓投稿已改动的本人目录 Markdown，按配置检查敏感信息，不代签审批。
- **人工交接与结案。** 按 GitHub 的 `assignees` 和 `needs-human` 决定下一步。「团队待办」可认领无人处理的人工事项，「我的待办」显示分派给自己的事项。普通 Issue 回复后可交回自动处理；团队能复用的结论先写入 Wiki，再回帖结案。具体分派、复查和裁决见 [Issue / PR 协作规则](docs/issue-pr-workflow.md)。
- **运行记录。** 「个人自动化」页首展示最近一轮整理的草稿、提交审阅及待核对数量。点「运行记录」可查看触发方式、起止时间和关联的 Issue 或 PR，点击标题可在 GitHub 打开。两类任务各保留最近 100 次运行。任务结果和自动分享 PR 的当前状态分别显示，展开记录或展开期间出现新 PR 时会自动查询，也可点「刷新 PR 状态」。离线时会标注缓存，查不到的 PR 显示「状态未知」。

<details>
<summary>个人助手的授权、存储位置与手动回复</summary>

同一团队、同一账号在一台机器上选择一个检出自动跟进分派，其他检出可以独立开启定时整理。配置和待回复内容保存在本机用户目录 `~/.superwiki/assistants/`；待分享的 Markdown 位于该项目的 `.superwiki/projects/<owner>/<wiki>/<projectId>/drafts/`。自动化任务沿用当前用户的 Agent 记忆设置。Agent 可读取项目代码、修改本地经验草稿，并使用该成员开启的 GitHub 发布能力。

助手结合已授权的本地记忆、项目资料、讨论和 PR 差异答复或追问，只公开可共享的结论。收到修改请求并开启自动分享后，助手才可按审阅意见续改本人投稿。

用 `superwiki assistant status --json` 预览待回复条目的 `kind`、`number`、`version` 和 `body`。把确认的正文保存为文件，再执行 `superwiki assistant reply --issue <编号> --revision <version> --body-file <回复文件>`。

</details>

<details>
<summary>如何认领、转交和完成 Issue 或 PR</summary>

「团队待办」和「我的待办」都可按 Issue 或 PR 筛选。评论、作者和 Reviewers 不决定待办归属。认领后到原帖处理，审批和裁决在 GitHub 完成。

`superwiki task list --json` 返回 `mine` 和 `team`。用 `superwiki task claim 12` 认领，`superwiki task transfer 12 --to alice` 转交，`superwiki task release 12` 退出。只有从团队待办认领的事项可以转交或退出。普通 Issue 在本轮人工分派后用本人账号回复原帖，再用 `superwiki task finish 12` 完成本人部分，最后一人完成后恢复自动处理。多人同时处理时保留其他负责人。个人裁决只能由本人完成，团队裁决需要维护者或管理员。

成员投稿收到修改请求后交给作者助手处理。需要人工复审的 PR 在修订后回到团队待办，任一有资格的其他成员可以认领复审。作者不能批准自己的 PR。裁决进入关联 PR 后只保留 PR 审阅待办，PR 未合并就关闭时恢复原 Issue。

</details>

<details>
<summary>团队提问如何求证和结案</summary>

在「团队问答」提交问题，附上查过的资料和所需证据。Curator 查阅 Wiki、组织多人求证并汇总回复。缺少新材料时，分派满 24 小时后在下一轮复查。只有整体阻塞时才转人工。

```mermaid
flowchart TD
    I["开放的项目提问"] --> A["团队 Curator 读取原帖、回复和 Wiki"]
    A --> B{"Agent 判断证据是否覆盖原问题"}
    B -->|缺信息| Q["在原帖追问，或追加合适的负责人"]
    B -->|暂无新进展| H["保持开放，等待新证据"]
    Q --> M["个人助手根据项目经验和本地记忆答复"]
    M --> A
    H -->|新证据或满 24 小时| A
    B -->|整体阻塞| T{"必须由特定成员本人完成吗"}
    T -->|是| P["仅交给该成员本人"]
    T -->|否| G["清空自动分派，由团队认领"]
    P -->|完成后| A
    G -->|完成后| A
    B -->|已解决| C{"是否有值得复用的新结论"}
    C -->|有| W["Agent 编辑正式 Wiki，工作器校验并发布"]
    C -->|已有条目或仅限本次| R["工作器复核讨论与分派"]
    W --> R
    R -->|出现新进展| A
    R -->|仍有效| Z["在原帖留下结论，关闭 Issue"]
```

</details>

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
