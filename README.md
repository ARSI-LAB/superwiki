# SuperWiki

SuperWiki 让同一项目的成员在各自的代码检出里复用团队经验。一个团队 Wiki 仓库可容纳多个项目，成员选择项目后同步该项目的 Markdown 和 Skill。Agent 执行任务时可以查阅这些资料，并在答复中引用条目和 Git 提交。成员在本地验证出新做法后，可以预览草稿、提交 PR，让下一位同事用上。

## 安装

独立安装 CLI 需要 Node.js 24 或更高版本。首次以成员身份接入团队 Wiki 需要 Git 和已登录的 GitHub CLI（`gh`）。桌面起始页会自动检查本机工具，接入表单会在提交前提示缺项。在 Agent 中使用成员 Skill 或运行知识整理与问题跟进服务（Curator）的机器还需要能执行任务的 Agent CLI。

在团队 Wiki 首页复制接入提示词，粘贴到要接入的代码项目的 Agent 会话。团队分发自建版时，CLI 和桌面客户端均按邀请中的团队安装指南获取。

**安装 CLI**。从[最新正式版](https://github.com/FangchengDou/superwiki/releases/latest)下载名为 `superwiki-<版本>.tgz` 的附件，运行 `npm install --global <下载的文件路径>`。如果还没有正式版或该版没有 CLI 附件，可在单独目录检出 [SuperWiki 源码](https://github.com/FangchengDou/superwiki)，使用根目录 `package.json` 指定的 pnpm 版本运行：

```sh
pnpm install --frozen-lockfile
pnpm package:cli
```

用 `npm install --global <打包输出的 .tgz 路径>` 安装，然后在成员自己的代码项目中运行接入命令。需要登录 GitHub 时可运行 `gh auth login`。

**安装桌面客户端**。在同一正式版的附件中按系统选择：

| 系统 | 安装与升级 |
| --- | --- |
| Windows x64 | 运行 `.exe` 安装程序。后续可在应用内检查更新、安装并重启。 |
| Apple Silicon Mac | 解压 `arm64-mac.zip`，将 SuperWiki.app 拖入「应用程序」。后续可在应用内下载并校验 ZIP，再手动替换。 |
| Ubuntu x86-64（含 WSL 2 + WSLg） | 下载 `SuperWiki-<版本>-amd64.deb`，在下载目录运行 `sudo apt install ./SuperWiki-<版本>-amd64.deb`，将 `<版本>` 换成实际版本号。运行 `superwiki-desktop` 打开工作台。升级时对新版文件执行同一安装命令。 |

旧版 Release 可能没有 Linux 附件。也可以安装独立 CLI，或从源码运行 `pnpm dev`。打包步骤见[开发与验证](docs/development.md)。

在 Windows 和 macOS 上，点窗口关闭按钮会收起工作台。单击 Windows 右下角的 SuperWiki 托盘图标（可能在隐藏图标中），或单击 Mac 屏幕顶部的 SuperWiki 菜单栏图标，即可回到原窗口。右键点图标可选择「退出」。工作台收起后仍会检查当前项目的待办。

在 WSL 2 中，可以从 Linux 检出运行 CLI，也可以通过 WSLg 打开桌面工作台。环境准备与启动命令见 [WSL 2 开发说明](docs/development.md#wsl-2)。

## CLI 命令体系

CLI 0.3.0 起统一使用 `superwiki <命令组> <动作>`。升级已有脚本时，将 `superwiki sync` 改为 `superwiki wiki sync`，其余命令按下表更新。`superwiki --help` 显示首次接入步骤和命令组，`superwiki draft --help` 查看一组动作，`superwiki assistant configure --help` 查看具体参数。成员及 Curator 命令默认使用当前检出的绑定，可用 `--project <目录>` 切换；脚本可加 `--json` 读取结果。

使用 `--json` 时，成功结果写入 stdout，退出码为 0。命令组和帮助返回 `commands`、`globalFlags`，有必填选项的命令还会在 `requiredFlags` 中列出它们，版本返回 `version`。失败时退出码为 1，stderr 输出一个 JSON 对象：`error` 是给人看的说明，脚本可以按 `code` 选择后续动作。

| 错误码 | 调用者可以做什么 |
| --- | --- |
| `INVALID_ARGUMENT` | 检查命令、选项或错误消息指出的参数。 |
| `PROJECT_NOT_JOINED` | 核对 `--project` 指向的检出，或先执行 `project join`。 |
| `DEPENDENCY_MISSING` | 根据提示安装缺少的命令行工具，并检查 PATH。 |
| `COMMAND_FAILED` | 查看 `error` 中的执行失败原因。 |

| 命令组 | 动作 | 用途 |
| --- | --- | --- |
| `project` | `join`、`status` | 接入团队，核对本地绑定和快照 |
| `wiki` | `init`、`projects`、`add-project`、`sync`、`search` | 初始化团队库，同步和检索正式知识 |
| `draft` | `list`、`preview`、`publish` | 从本地草稿到分享 PR |
| `member` | `activity`、`share-profile` | 跟踪个人活动，分享成员首页 |
| `question` | `list`、`show`、`create` | 查阅团队问题，发起求证 |
| `assistant` | `status`、`enable`、`disable`、`configure`、`review`、`scan`、`reply`、`consolidate`、`source` | 管理当前成员的个人自动化 |
| `curator` | `run`、`status`、`scan`、`stop`、`dream`、`conflicts` | 管理团队自动化，手动整理默认分支上的知识 |
| `review-skill` | `enable`、`disable`、`sources`、`generate`、`status`、`publish` | 从 Wiki 和项目 PR 历史生成、评测和发布检视 Skill |

单文件采集命令 `superwiki collect <Codex会话文件>` 从会话本身定位项目，固定输出 JSON。

例如，用 `superwiki question list` 找到相关问题，再用 `superwiki question show 12` 查阅。需要新提问时，先把标题和正文写入 UTF-8 文件 `question.json`。确认内容和项目后，运行 `superwiki question create question.json`，命令会立即在绑定仓库创建 Issue 并返回链接。

```json
{
  "title": "中断的采样如何续跑？",
  "body": "恢复后应如何判断哪些块已经完成？有断点续跑的例子吗？"
}
```

## 加入团队

打开**团队知识库的 GitHub 首页**，在「开始使用」选择「安装桌面客户端并接入」或「仅使用 CLI 接入」，将对应提示词粘贴到**要接入的本地代码项目**的 Agent 会话。Agent 会复用或安装 CLI，绑定当前项目，并用成员 Skill 打开知识首页。选择桌面方式时，还会用客户端打开同一项目。也可以在桌面「连接项目」中依次选择团队知识库、库中的项目和本地项目仓库，点击「连接并同步」。随后可以安装项目 Skill，或直接进入项目，稍后在「项目设置」补装。使用 CLI 时，在代码项目的 Git 检出中运行：

```sh
superwiki wiki projects owner/team-wiki
superwiki project join owner/team-wiki --project-id storefront
```

把 `owner/team-wiki` 换成团队仓库名或完整 GitHub 地址。`join` 安装 `.agents/skills/superwiki/SKILL.md`、创建本地个人目录并完成首次同步。输出中可以看到项目目录、个人目录、知识版本和索引路径。一个项目涉及多个仓库时，可在核心检出接入一次，从其他目录用 `--project <核心检出>` 操作同一份 Wiki。从主仓启动的 Codex 会话可在其可访问的相关仓库中使用同一 Skill。单独从平级仓库启动时，需让会话访问主仓并指明 Skill 路径。

在桌面端选择已有知识库时，可以输入 GitHub 仓库地址，也可以从「本机已使用」列表中选择。工作台在成功连接本地目录并确认成员身份后打开。中途退出接入流程，下次打开时需要重新选择。

桌面工作台可管理多个项目。点击左下角的当前项目名称展开项目列表，按团队 Wiki 和本地目录切换。从菜单进入「添加项目」后，点击「返回当前项目」会回到进入前的页面。通过「添加项目 → 选择本地仓库」可以识别已绑定的代码目录。切换前会保存当前草稿和 Wiki 编辑，重启会打开上次使用的项目。在「项目设置」选择「从工作台移除」，核对目录后确认。工作台会移除该项目的桌面记录并关闭该项目的个人自动化。本地绑定和草稿会保留，之后可重新打开该目录。

**第一次查阅**可以在当前项目中给 Agent 一个实际任务，再告诉它「用 SuperWiki 帮我查团队经验，说明哪条经验适用于这次任务，并给出路径和提交版本」。也可以打开桌面「知识库」搜索标题、正文或路径。终端可运行 `superwiki wiki search "关键词"` 搜索当前快照，结果附固定版本链接。加 `--json` 可取得快照信息和匹配条目的相对路径。需要最新知识时先运行 `superwiki wiki sync --json`，再搜索。也可以从返回的快照目录 `root` 打开 `PROJECT.md`，按索引阅读。断网且已有可用缓存时，`stale: true` 表示读取的是上次成功同步的版本。

## 在 Agent 会话里怎么用

在已经加入 Wiki 的项目里打开 Agent。想查经验、分享做法或问同事，打开桌面「首页」，在「快速开始」里选择「查团队经验」「分享我的做法」或「向同事提问」，可在同一面板切换步骤和 Agent 提示词，默认显示「查团队经验」。每个场景都有一个桌面操作入口和一条可复制的提示词。使用 Agent 时，把提示词贴到处理这件事的项目对话里，它就能结合已有上下文查经验、整理草稿或起草问题。

首页发出的消息会接到当前对话，并打开「Agent 助手」。在同一项目里切换页面后，从侧栏返回助手即可继续阅读或补写未发送的消息。Agent 会在离开页面后继续回答。首页与助手共用未发送的输入；点「新对话」会清空对话上下文并保留输入文字。对话保留在当前窗口，切换项目或重启后会开始新的会话。

Agent 可在当前项目 Wiki 的固定快照中反复搜索、翻页阅读、查阅 Issue，并附上实际读过的原文链接。资料不足时，点回复下方的「向团队提问」，Agent 会用原问题和已查资料起草团队问题。使用前请确认终端可运行 `codex`，并已完成登录。

在「Agent 助手」里可以直接说「预览页没有刷出新版本，我清了缓存再重试，确认页面显示了新构建。帮我把这条经验提交到知识库」。Agent 根据当前对话整理草稿，缺少关键事实时会追问。明确要求提交时，它可以直接提交分享 PR 并返回链接。若想先审阅，把请求写成「先帮我起草」。

也可以说「帮我修改知识库格式规范，要求故障处理条目写明回滚条件」。Agent 可以准备格式差异供预览，也可以直接编辑 Wiki 工作区的文件。要求发布时可提交 PR。需要同事核实时，可以说「查一下已有讨论，已有相同问题就回复，否则直接创建 Issue」，在一轮对话中完成。输入框下的场景按钮提供可修改的提示词。

| 什么时候 | 可以直接对 Agent 说 |
| --- | --- |
| 开始一项任务 | “昨晚的采样实验中断了。用 SuperWiki 帮我查团队 Wiki 里的恢复步骤，核对这次的工作单和断点，再帮我续跑。告诉我补了哪些块，附上采用条目的固定版本链接。” |
| 刚刚验证成功 | “把刚才有效的做法写成 SuperWiki 本地草稿，写清适用条件、步骤和实测结果，把路径给我预览。” |
| 查完仍缺证据 | “用 SuperWiki 帮我拟一条团队提问，把已查过的条目和还缺的证据写进去，我确认后再发。” |
| 收到同事回复 | 在桌面打开对应问题，点「复制问题给 Agent」并粘贴到当前项目的 Agent 会话。提示词带有原讨论和成员回复，可以接着说“在我这个检出上实际跑一遍，给我一段可以回到原问题的验收结果”。 |

## 个人自动化

在桌面工作台打开已加入团队 Wiki 的本地项目，进入「我的工作 → 个人自动化」。每位成员都可以开启自己的个人自动化。设置按本地检出和成员账号保存，默认关闭。「个人自动化」旁的绿色圆点表示本机正在运行个人自动化，红色表示本机未运行或暂时无法读取状态。悬停可查看具体状态。先确认页面顶部的项目目录，并确保本机的 Agent CLI 能执行任务、`gh` 已登录接入该 Wiki 的成员账号。

1. **本地 Dreaming**。在这里或「待分享」点「总结单个会话」，可复制提示词到原 Codex 会话，也可点「选择历史会话」，从当前项目最近更新的 50 条未归档主会话中选一条，或加载更早的会话，再点「开始总结」。运行中可以关闭窗口继续工作，完成后从任务提示直接打开草稿或冲突项。总结会依据所选会话中已验证的经验创建或更新项目草稿，可在「待分享」查看。需要批量整理时，可点「运行一次」、开启「自动整理经验」或运行 `superwiki assistant review`。个人助手首次扫描最近七天更新的项目会话，此后从上次成功扫描处继续。勾选「整理后自动分享草稿」后，助手运行整理任务时会按分享前检查设置投稿。
2. **处理团队提问**。在「回复团队提问」选择「每天」或「定时任务」，打开「自动跟进提问」开关即开始跟进。点「运行一次」可随时检查一次。Agent 查阅仍分派给当前成员的开放问题、后续讨论和项目资料，自行判断是否追问或答复。开启即允许 Agent 在原 Issue 直接答复或追问；需要本人补充证据或作决定时，Agent 可在原帖说明原因并加上 `needs-human`，交给「我的待办」。关闭任务后手动检查只准备草稿。在「个人自动化 → 待确认的提问回复」直接查看各 Issue 的草稿，点「查看原讨论」，编辑预览，可先「保存编辑」、选择「略过此版」，或「确认回复原 Issue」。选择「存为待分享材料」可将这份回复连同来源保存为本地草稿。发送前会再次核对账号、分派和讨论版本。讨论已更新时点「运行一次」取得新草稿，团队 Curator 核实解决后可自动关闭 Issue。
3. **运行记录**。在任务卡片下方查看本次整理或提问检查的当前步骤。展开某次运行，可查看触发方式、起止时间、结果，以及本次检查的 Issue 和自动分享的 PR；点击编号打开 GitHub 原讨论。两类任务各保留最近 100 次运行，记录从启用此版本后首次执行任务开始。
4. **关闭和恢复**。各任务可独立启停。关闭最后一项时，个人自动化停止。每项任务均可单独保存设置，打开开关时会应用该卡片上的设置。若想一起暂停，点顶部的「关闭个人自动化」，下次开启时会沿用已保存的任务设置。已有草稿仍可预览。也可以在系统托盘的 SuperWiki 菜单中关闭对应项目的个人自动化。关闭桌面窗口后，已开启的个人自动化继续运行；电脑睡眠期间暂停，唤醒后补查到期任务。重启电脑后，打开工作台即可恢复已登记且开启的个人自动化，或从项目目录运行 `superwiki assistant enable`。

| 提问触发方式 | 配置和行为 |
| --- | --- |
| 每天 | 按所选本机时间检查分派，默认时间为 18:00。睡眠错过时在唤醒后补查一次。 |
| 定时任务 | 默认每 30 分钟查询当前成员的分派，可配置 1 至 10080 分钟。适合本地使用，无需公网入口。 |

同一团队、同一账号在一台机器上选择一个检出自动跟进团队提问，其他检出可以开启定时整理，并关闭「自动跟进提问」。配置和待回复内容保存在本机用户目录 `~/.superwiki/assistants/`；待分享的 Markdown 位于该项目的 `.superwiki/projects/<owner>/<wiki>/<projectId>/drafts/`。自动化任务沿用当前用户的 Agent 记忆设置。Agent 可读取项目代码、修改本地经验草稿，并使用该成员开启的 GitHub 发布能力。

终端也可以管理个人自动化。在当前代码目录执行，或用 `--project <目录>` 选择检出。

```sh
superwiki assistant enable --review-enabled on --frequency daily --time 18:00 --bounty-enabled off
superwiki assistant configure --frequency interval --review-minutes 30
superwiki assistant review
superwiki assistant configure --bounty-enabled on --bounty-mode daily --bounty-time 09:00
superwiki assistant scan
superwiki assistant status --json
superwiki assistant disable
```

CLI 分享沿用下文的 `draft preview` 和 `draft publish`。回复团队提问时，用 `assistant status --json` 预览条目的 `number`、`version` 和 `body`，把确认的回复正文保存为文件，执行 `superwiki assistant reply --issue <编号> --revision <version> --body-file <回复文件>`。

## 分享经验

在任意目录都可以用 Codex 会话文件采集个人经验。

```sh
superwiki collect "/path/to/rollout.jsonl"
```

命令固定输出 JSON。`experiences` 列出本次提取的主题短名和来源 Markdown 路径。在对应代码项目里用 `changeSets` 返回的 ID 预览和投稿。

```sh
superwiki draft preview "<changeSets 返回的变更组 ID>"
superwiki draft publish "<同一个变更组 ID>"
```

个人经验提取和 Inbox 整理默认使用本机 Codex CLI 的 ChatGPT 登录账号。首次使用可运行 `codex login`。在桌面「项目设置 → 个人经验模型」可指定账号可用的模型，或选择第三方模型并填写 Responses 服务地址（含所需的 `/v1`）、模型名和 API Key。设置仅保存在当前用户的本机目录，供 CLI、桌面端和个人定时任务共用。未保存桌面设置时，仍可使用 `SUPERWIKI_COLLECTOR_BASE_URL`、`SUPERWIKI_COLLECTOR_MODEL` 和 `SUPERWIKI_COLLECTOR_API_KEY` 三个环境变量。会话文件可以使用相对或绝对路径。Collector 优先使用会话工作目录的项目绑定，然后查找同一 Git 仓库的其他工作树，最后按 Git 远端查找本机通过 `superwiki project join` 登记的检出。只有能确定唯一目标时才采集。找不到绑定或有多个可能目标时，错误 JSON 会写入标准错误。

Collector 在本地按优先级筛选并脱敏，将用户发言、答复和执行证据放进一次模型请求。同一会话可以提取零到多条经验，每个可独立使用的主题生成一份 Markdown。正文带有 Codex 会话标识，能确认 GitHub 代码仓库时也附上仓库链接，供 Curator 判断归属。请求使用 [Codex Memory V2 输入模板](https://github.com/openai/codex/blob/ad9d659a8491fc5169a00dcf7b7e6ca8a87adf69/codex-rs/memories/write/templates/memories/stage_one_input_v2.md)和 [SuperWiki 经验提取提示词](assets/collector/stage_one_system_v2.md)。

成员可以直接克隆个人 fork。接入和采集时，SuperWiki 从 GitHub 读取并缓存源仓的仓库 ID，同一团队的成员 fork 共用一个代码项目。经验标出实际开发仓和会话头记录的起始提交；成员目录由本地 Wiki 绑定决定。首次跨 fork 选择另一个检出时还会核对当前 GitHub 账号。断网时可使用已核实的归属和成员绑定；首次离线且没有仓库元数据时，已绑定的原检出仍可保存标为待核实的经验。已有目录和独立下游仓的登记方法见[团队 Wiki 格式](docs/wiki-format.md#代码仓库与领域经验)。

每个 Codex 线程的经验保存在项目的 `.superwiki/projects/<owner>/<wiki>/<projectId>/state/personal-experience/` 下，对应 `raw-experiences/<thread-id>--<主题短名>.md`。续写后按主题短名更新已有经验，重复会话可直接复用已保存的结果。本轮未返回的主题继续保留。

Personal Experience Manager 通过 Codex CLI 使用同一个 Collector 模型服务。Windows 版 Codex 无法限制工作区外读取时，可使用 WSL 2。在所用发行版中安装 Linux 版 Codex（例如运行 `npm install --prefix ~/.local/share/superwiki/codex-runtime @openai/codex`）。SuperWiki 自动查找默认发行版，也可用 `SUPERWIKI_COLLECTOR_WSL_DISTRO` 指定。模型地址须能从该发行版访问。它先读 `experience_diff.md`，再对照来源与本人成员目录中的经验，在隔离工作区直接编辑 Markdown。每次运行的脱敏材料、工具操作和 `inbox.diff` 留在本机。独立批次可分别预览和分享，关联同一待分享文档的修订一起预览。需要人选择的事项单独交给 Curator。

在已绑定的项目执行 `superwiki assistant consolidate` 可重新整合已有来源。执行 `superwiki assistant source <thread-id> --withdraw` 可撤回该线程的全部主题，用 `--restore` 可恢复。撤回后仍有其他来源支持的经验会保留。成员用 `draft preview` 查看实际变动，通过 `draft publish` 确认分享。

`collect` 返回的 `changeSets` 列出改动的文件和理由，`conflicts` 列出可独立分享的争议。单文件另有可编辑的 `draftPath`。用 `superwiki draft preview <变更组ID>` 查看整组旧文、改稿和来源，确认后用 `superwiki draft publish <变更组ID>` 提交一个 PR。投稿前程序复核当前成员目录和本地文件。续改开放的经验投稿时，重新预览后更新原 PR，若远端版本已变化则重新核对。文件命令结束在本地，个人助手按成员的自动分享设置执行。

已归档的本人经验可在原路径修订；查看原投稿时使用归档提交的固定链接。个人经验与团队知识的争议在项目 Issue 中讨论。成员或维护者在 Issue 给出授权决定；需要修改正文时，Curator 提交关联 PR 供审核，合并后关闭 Issue。维护者可运行 `superwiki curator conflicts` 立即处理。

在桌面「待分享」点「新建经验草稿」，即可新建本地草稿。填写经验标题、适用场景、做法和验证结果后，可以预览分享，确认后才会创建分享 PR。
选中草稿后，也可以点「删除草稿」并确认，将 Markdown 文件或整个 Skill 目录移到系统废纸篓。

1. 任务完成后，让 Agent 把适用条件、实际做法和验证结果写入 `.superwiki/projects/<owner>/<wiki>/<projectId>/drafts/`。桌面「待分享」提供「总结单个会话」提示词，可复制到刚完成任务的会话。
2. 回到「待分享」刷新，选择一项即可按目标路径查看本次 PR 的文件差异。新增行标为 `+`，删除行标为 `-`。已有文件与团队库中的版本比较，一次改动多份文件时会逐份列出。点「编辑草稿」可修改可编辑的正文，点「预览分享」核对目标仓库与最终差异。确认后可以切换页面。工作台右下角会显示分享进度。成功提示 5 秒后自动收起，之后可到「我的分享」查看 PR。分享失败时，可点击提示查看原因并返回草稿。一次可以分享一篇 Markdown，也可以分享一个包含 `SKILL.md` 及配套文件的目录。
3. 从「我的分享」跟踪 PR。团队自动化将材料合入作者自己的成员目录。「我的分享」提供归档链接。Dreaming 更新正式页面后，成员同步即可读到。

例如，已有草稿 `.superwiki/projects/<owner>/<wiki>/<projectId>/drafts/resume-run.md` 时，在代码项目中执行：

```sh
superwiki draft list
superwiki draft preview resume-run
# 确认分享当前文件后执行
superwiki draft publish resume-run
superwiki member activity
```

CLI 会记住上一次预览的文件内容和目标仓库。修改 Markdown 或 Skill 内的文件、路径或可执行权限后，需要重新运行 `draft preview`，再执行 `draft publish`。

| 想做的事 | 入口 |
| --- | --- |
| 修订已有页面 | 在「知识库」点「编辑知识库」，到「查看改动」核对差异后创建普通 PR，由团队在 GitHub 审阅合并。 |
| 向同事提问 | 在「团队问答」点「向团队提问」，写明问题、查过的资料和所需证据。确认后生成带 `bounty` 标签的 Issue，团队问题列表和详情可直接浏览。Agent 依据 `superwiki-issue` 查阅 Wiki，自行用 `gh` 阅读讨论、答复或分派负责人，也可以结束本轮检查，无人负责时显示「未分派」，有人负责时显示「已分派」，GitHub 关闭后显示「已关闭」。团队自动化通过轮询 检查 Issue 时间线。Curator 核对讨论和证据，先发布值得复用的结论，再回帖关闭已解决的问题；仍缺证据时继续求证。 |
| 接收系统通知 | 桌面端运行时每分钟检查当前项目。需要你修改分享、回复问题或验证结果时会发送系统通知，点击可打开对应的 GitHub 讨论。macOS Dock 图标的红色角标显示当前待办数，清零后消失。 |
| 处理分派给自己的事项 | 开放的 Issue 或 PR 带有 `needs-human` 且轮到你时进入「我的待办」。Issue 看负责人，PR 要求修改时看作者，请求审阅时看指定审阅人，其余看负责人。无人负责时在团队列表显示「待认领」。请在原帖说明需要的人工动作；完成后说明结果并移除标签，自动化恢复处理。单纯留言不会清除待办。 |
| 分享个人职责和经验索引 | 编辑 `.superwiki/projects/<owner>/<wiki>/<projectId>/members/<login>/index.md` 后运行 `superwiki member share-profile`，通过独立 PR 分享个人首页。 |

### 团队提问如何结案

```mermaid
flowchart TD
    I["开放的项目提问"] --> A["团队 Curator 读取原帖、回复和 Wiki"]
    A --> B{"Agent 判断证据是否覆盖原问题"}
    B -->|缺信息| Q["在原帖追问，或追加合适的负责人"]
    B -->|暂无新进展| H["保持开放，等待新证据"]
    Q --> M["负责人回复；已开启个人任务的成员助手也可直接答复"]
    M --> A
    H -->|新回复| A
    B -->|已解决| C{"是否有值得复用的新结论"}
    C -->|有| W["Agent 编辑正式 Wiki，工作器校验并发布"]
    C -->|已有条目或仅限本次| R["工作器复核讨论与分派"]
    W --> R
    R -->|出现新进展| A
    R -->|仍有效| Z["在原帖留下结论，关闭 Issue"]
```

「跟进团队提问」可以独立完成上述流程。发布 Wiki 或回帖失败时，问题保持开放，下一次跟进继续处理。已经发布的结论可在原讨论追溯。

## 自我改进检视Skill

在「团队自动化 → 自我改进检视Skill」选择每天的本机时间或轮询间隔，保存后打开「自动自我改进检视Skill」并开启团队自动化。默认关闭，预设为每天 18:00。也可在自动更新关闭时点「运行一次」执行一次。

每次从项目主仓已合并的 PR 提取审阅经验，同时读取正式 Wiki 条目。每次自动读取当前正式 Wiki 快照中的全部 Markdown 条目（包括索引）。在 Wiki 中用完整 GitHub PR 链接或 `owner/repo#编号` 标注来源，这些 PR 会从回放集排除。主仓由已接入 Wiki 的本地代码检出识别：优先使用 `upstream`，否则使用 `origin`；若只有个人 fork，则通过 GitHub 查询其父仓。首次启用时绑定目标代码检出，后续开关沿用该目标。要更新目标，从相应的代码检出点「运行一次」或运行 `superwiki review-skill generate`。

维护者机器需要 Node.js 24.x（24.19 或更新）、pnpm 11.22.0、Git、已登录的 GitHub CLI 和 Codex CLI。在「PR 提交方式」中，默认的「主仓分支」需要主仓推送权限。选择「我的 fork」时，任务按当前 GitHub 账号查找项目主仓的个人 fork，将更新分支推送到该 fork，并向主仓默认分支提交 PR。已改名的 fork 也能识别。首次使用前需先在 GitHub 创建个人 fork。切换提交来源后，点「运行一次」会按新来源重新评测。首次生成会安装锁定版本的 ARSI 与 Evaluator。经验提取和回放评测移植自 [ARSI-PR-Review-Inbox 的 37cd937 版本](https://github.com/ARSI-LAB/ARSI-PR-Review-Inbox/tree/37cd937fd14208172b0097fe98b0a7f4368c6461)。主仓应已包含 `.github/review/skill/SKILL.md`（原生 ARSI 检视协议）、`.github/review/context-routes.json` 和 `AGENTS.md`。关闭窗口后，已启动的任务继续在本机运行。

编辑 Agent 依据 `superwiki-review` 查阅训练材料，直接修改候选 Skill 文件。回放时 Agent 可以查阅候选 Skill 中的全部主题，变更路径匹配的主题会优先提供。ARSI 使用独立的三个历史 PR 回放候选和当前 Skill，要求召回不下降、噪声不增加且单个 PR 的发现数量达标。候选通过评测后，任务自动向项目主仓提交更新 PR；已有同一更新 PR 时复用它。维护者可审阅和合并更新 PR。运行详情和日志路径可通过 `superwiki review-skill status --json` 查看。

也可从已接入 Wiki 的项目目录执行：

```sh
superwiki review-skill enable
superwiki review-skill sources --json
superwiki review-skill generate
superwiki review-skill status --json
superwiki review-skill publish <候选编号>  # 提交失败时重试
superwiki review-skill disable
```

生成和发布命令返回本机后台任务状态，后续通过 `status` 查看结果。开关、触发设置和用于识别主仓的检出目录按本机团队 Wiki 保存。

## 为团队建库

1. **创建知识库**。在桌面选择「创建团队知识库」，确认 GitHub 账号、仓库名和可见性。使用已有仓库时，选择「使用已有仓库」并初始化，仓库需启用 Issues。SuperWiki 向默认分支写入当前格式，覆盖旧 Wiki 布局和冲突的模板路径。连接成功后，所选 Wiki 与项目会覆盖本地原有绑定。CLI 可运行 `superwiki wiki init owner/team-wiki`。
2. **在库中添加项目**。新建的知识库可以暂时留空。准备好后，在「选择要连接的项目」点「添加项目」并填写名称。首个和后续项目使用同一入口。CLI 可运行 `superwiki wiki add-project owner/team-wiki --project-id storefront --title 商城`。
3. **连接本地目录**。选择库中的项目和本地 Git 目录，点「连接并同步」完成绑定。
4. **为项目安装 Skill（可选）**。点击「安装 Skill」让本地 Agent 使用团队知识，已有的自定义文件会保留。也可以直接点击「进入项目」，稍后在项目设置中补装。CLI 对应选项为 `superwiki project join owner/team-wiki --project-id storefront --keep-local-skill`。

仓库 README 提供接入说明，`<projectId>/PROJECT.md` 用于描述范围，`format.md` 定义收录规范。仓内按规则、流程、业务 Skill 与项目记忆归档，跨仓共用一份正文。详见[团队 Wiki 目录与收录规范](docs/wiki-format.md)。添加首个项目后，可以把团队仓库首页发给成员，也可以从桌面「项目设置」复制成员接入说明。

在负责自动处理的电脑上，打开「团队维护 → 团队自动化」。选择「自动合入成员 PR」合入材料，选择「自动整理 Wiki」运行 Dreaming，选择「自动跟进提问」处理团队 Issue，或选择「自动自我改进检视Skill」向项目主仓提交规则更新。各项任务可以独立开关。点击「开启团队自动化」后，任务可按本机时间每天执行或按间隔执行。关闭一项后，正在处理的条目可以完成；新条目仅交给仍启用的任务。所有团队任务都关闭时团队自动化停止。页头可暂停团队自动化并保留任务选择，暂停期间仍可点对应任务卡的「运行一次」。

菜单栏按 Wiki 分组。个人自动化按本地检出启停，团队自动化子菜单提供总启停和各项任务开关。关闭窗口后，只要有自动化任务启用，菜单栏仍可使用。

在已接入项目的本地目录运行以下命令启动团队自动化。从其他目录调用时加 `--project <代码目录>`。

```sh
superwiki curator run
superwiki curator status --json
```

常驻期间，运行 `superwiki curator scan` 请求立即补扫，运行 `superwiki curator stop` 请求停止。两条命令返回后可用 `superwiki curator status --json` 查看最近扫描时间和运行状态。

首次开启每日任务时，从下一个设定时间开始执行。工作台会在重新打开或系统唤醒时恢复已开启的团队自动化。工作器错过每日时间后会补查一次，扫描失败会在一分钟后重试。显式关闭后需手动开启。定时任务在启动时先扫描一次。定时任务默认每 3 分钟扫描一次，可在停止后将任务间隔设为 1 至 10080 个整分钟，关闭桌面窗口后仍会运行。空扫描只查询 GitHub 和本地记录；成员 PR 的合入由程序检查 Git 差异；团队提问需要判断时启动 Agent。「合入成员 PR」和「跟进团队提问」卡片分别显示本机对应任务的上次运行时间。更改运行中的配置前，先点击「关闭团队自动化」。程序检查同仓 PR 作者身份与完整 Git 差异。仓库成员提交到默认分支、且全部改动位于当前项目本人目录时自动合并，支持新增、修改、移动和删除。跨目录、共享文件或 fork PR 交由用户合并。显式人工审阅、草稿和分支保护仍生效。仅因 CI 尚在运行而受阻的投稿继续等待。

Dreaming 默认关闭，可在「团队自动化」页面的「整理团队知识库」卡片点「运行一次」或运行 `superwiki curator dream`。Agent 依据 `superwiki-dreaming` 在默认分支的独立检出中读取格式规范，用 Git 和文件工具整理页面，自行用 `gh` 查看、发起或跟进求证。工作器校验后将正文与索引一起提交。同时带有 `bounty` 和当前项目标签的 Issue 及其回复会触发增量整理。手动执行即使没有新投稿也会重新检查。遇到需要补充的证据时可以发起求证。任务卡显示本轮整理结果。默认分支并发更新或推送受阻时记录运行错误，后续运行基于最新版本重新检查。

[团队 Wiki 目录与收录规范](docs/wiki-format.md) · [开发、打包与验证](docs/development.md)
