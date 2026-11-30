# SuperWiki

SuperWiki 让同一项目的成员在各自的代码检出里复用团队经验。团队用一个独立的 GitHub 仓库保存 Markdown 和 Skill。Agent 执行任务时可以查阅这些资料，并在答复中引用条目和 Git 提交。成员在本地验证出新做法后，可以预览草稿、提交 PR，让下一位同事用上。

## 安装

CLI 需要 Node.js 24 或更高版本、Git 和已登录的 GitHub CLI（`gh`）。在 Agent 中使用成员 Skill 或运行知识整理与问题跟进服务（Curator）的机器还需要能执行任务的 Agent CLI。

新成员可直接复制团队 Wiki 首页的接入提示词。默认情况下，首页给出该团队安装包的下载命令和 Git 对象标识，私有库成员用已登录的 `gh` 即可下载并核对。

已有团队分发的 CLI 安装包时，用 `npm install --global <安装包路径>` 安装。从一份新的 SuperWiki 源码检出安装时，使用 [package.json](package.json) 指定的 pnpm 版本，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm package:cli
npm install --global ./artifacts/superwiki-0.3.0.tgz
```

安装命令中的文件名以本次打包输出为准。运行 `superwiki --help` 查看命令。需要登录 GitHub 时可运行 `gh auth login`。

桌面用户可从[最新正式版](https://github.com/FangchengDou/superwiki/releases/latest)下载 Windows x64 安装程序或 Apple Silicon Mac ZIP。Windows 运行安装程序；Mac 解压后将 SuperWiki.app 拖入「应用程序」。之后可在欢迎页或「项目设置」检查更新：Windows 支持安装并重启，Mac 下载并校验 ZIP 后手动替换。源码开发可运行 `pnpm dev`，打包步骤见[开发与验证](docs/development.md)。

在 Windows 和 macOS 上，点窗口关闭按钮会收起工作台。单击 Windows 右下角的 SuperWiki 托盘图标（可能在隐藏图标中），或单击 Mac 屏幕顶部的 SuperWiki 菜单栏图标，即可回到原窗口。右键点图标可选择「退出」。工作台收起后仍会检查当前项目的待办。

在 WSL 2 中，可以从 Linux 检出运行 CLI，也可以通过 WSLg 打开桌面工作台。环境准备与启动命令见 [WSL 2 开发说明](docs/development.md#wsl-2)。

## CLI 命令体系

CLI 0.3.0 起统一使用 `superwiki <命令组> <动作>`。升级已有脚本时，将 `superwiki sync` 改为 `superwiki wiki sync`，其余命令按下表更新。`superwiki --help` 列出全部命令，`superwiki draft --help` 查看一组动作，`superwiki assistant configure --help` 查看具体参数。成员命令默认使用当前检出，可用 `--project <目录>` 切换；脚本可加 `--json` 读取结果。

| 命令组 | 动作 | 用途 |
| --- | --- | --- |
| `project` | `join`、`status` | 接入团队，核对本地绑定和快照 |
| `wiki` | `init`、`sync`、`search` | 初始化团队库，同步和检索正式知识 |
| `draft` | `list`、`preview`、`publish` | 从本地草稿到分享 PR |
| `member` | `activity`、`share-profile` | 跟踪个人活动，分享职责首页 |
| `question` | `list`、`show`、`create` | 查阅团队问题，发起求证 |
| `assistant` | `status`、`enable`、`disable`、`configure`、`review`、`scan`、`reply` | 管理当前成员的个人助手 |
| `curator` | `run`、`status`、`scan`、`stop` | 管理本机为团队仓库运行的整理进程 |

例如，用 `superwiki question list` 找到相关问题，再用 `superwiki question show 12` 查阅。需要新提问时，先把标题和正文写入 UTF-8 文件 `question.json`。确认内容和项目后，运行 `superwiki question create question.json`，命令会立即在绑定仓库创建 Issue 并返回链接。

```json
{
  "title": "中断的采样如何续跑？",
  "body": "恢复后应如何判断哪些块已经完成？有断点续跑的例子吗？"
}
```

## 加入团队

打开**团队知识库的 GitHub 首页**，在「开始使用」选择「安装桌面客户端并接入」或「仅使用 CLI 接入」，将对应提示词粘贴到**要接入的本地代码项目**的 Agent 会话。两种方式都会安装团队 CLI、绑定这个项目并验证成员 Skill。选择桌面方式时，Agent 会先安装或复用客户端，最后用它打开同一项目的知识索引。也可以在桌面选择「加入已有知识库」，或在代码项目的 Git 检出中运行：

```sh
superwiki project join owner/team-wiki
```

把 `owner/team-wiki` 换成团队仓库名或完整 GitHub 地址。`join` 安装 `.agents/skills/superwiki/SKILL.md`、创建本地个人目录并完成首次同步。输出中可以看到项目目录、个人目录、知识版本和索引路径。每个检出分别加入同一个 Wiki 即可。只需查阅时，运行 `superwiki project join owner/team-wiki --read-only`，或在桌面加入时勾选「只读接入」。只读接入会安装 Skill 并同步正式知识，跳过个人账号查询和个人目录初始化。以后可在项目设置中选择「设置个人目录」，或在同一目录重新运行普通 `join`。

桌面工作台可管理多个项目。点击左下角的当前项目名称展开项目列表，按团队 Wiki 和本地目录切换。通过「添加项目 → 打开本地项目」可以识别已绑定的代码目录。切换前会保存当前草稿和 Wiki 编辑，重启会打开上次使用的项目。在「项目设置」选择「从工作台移除」，核对目录后确认。工作台会移除该项目的桌面记录并关闭该项目的个人助手。本地绑定和草稿会保留，之后可重新打开该目录。

**第一次查阅**可以在当前项目中给 Agent 一个实际任务，再告诉它「用 SuperWiki 帮我查团队经验，说明哪条经验适用于这次任务，并给出路径和提交版本」。也可以打开桌面「知识库」搜索标题、正文或路径。终端可运行 `superwiki wiki search "关键词"` 搜索当前快照，结果附固定版本链接。加 `--json` 可取得快照信息和匹配条目的相对路径。需要最新知识时先运行 `superwiki wiki sync --json`，再搜索。也可以从返回的快照目录 `root` 打开 `index.md`，按索引阅读。断网且已有可用缓存时，`stale: true` 表示读取的是上次成功同步的版本。

## 在 Agent 会话里怎么用

在已经加入 Wiki 的项目里打开 Agent。想查经验、分享做法或问同事，打开桌面「首页」，在「快速开始」里选择「查团队经验」「分享我的做法」或「向同事提问」，可在同一面板切换步骤和 Agent 提示词，默认显示「查团队经验」。每个场景都有一个桌面操作入口和一条可复制的提示词。使用 Agent 时，把提示词贴到处理这件事的项目对话里，它就能结合已有上下文查经验、整理草稿或起草问题。

在首页输入问题并发送，会直接进入「知识库问答」页面。可以继续追问，离开页面即清空当前对话。侧栏的「知识库问答」也可直接进入。桌面端从当前项目的 Wiki 快照选取原文片段，由 Codex 生成带固定版本原文链接的回答。资料不足时，点「向团队提问」可带入原问题和已查资料，编辑后提交。使用前请确认终端可运行 `codex`，并已完成登录。

| 什么时候 | 可以直接对 Agent 说 |
| --- | --- |
| 开始一项任务 | “昨晚的采样实验中断了。用 SuperWiki 帮我查团队 Wiki 里的恢复步骤，核对这次的工作单和断点，再帮我续跑。告诉我补了哪些块，附上采用条目的固定版本链接。” |
| 刚刚验证成功 | “把刚才有效的做法写成 SuperWiki 本地草稿，写清适用条件、步骤和实测结果，把路径给我预览。” |
| 查完仍缺证据 | “用 SuperWiki 帮我拟一条团队提问，把已查过的条目和还缺的证据写进去，我确认后再发。” |
| 收到同事回复 | 在桌面打开对应问题，点「复制问题给 Agent」并粘贴到当前项目的 Agent 会话。提示词带有原讨论和成员回复，可以接着说“在我这个检出上实际跑一遍，给我一段可以回到原问题的验收结果”。 |

## 个人助手

在桌面工作台打开已加入团队 Wiki 的本地项目，进入「我的工作 → 个人助手」。每位成员都可以开启自己的个人助手。设置按本地检出和成员账号保存，默认关闭。「个人助手」旁的绿色圆点表示本机正在运行个人助手，红色表示本机未运行或暂时无法读取状态。悬停可查看具体状态。先确认页面顶部的项目目录，并确保本机的 Agent CLI 能执行任务、`gh` 已登录接入该 Wiki 的成员账号。

1. **开启和定时整理**。在「整理经验」选择「每天」并填写本机时间，或选择「定时轮询」并填写间隔分钟数，打开「自动整理经验」开关即可按该设置运行。默认每天 18:00。间隔模式默认每 30 分钟一次，开启或更改间隔后，经过一个完整间隔首次触发。关闭开关后会保留频率和时间，仍可点「立即整理」执行一次。两种自动化任务均可在助手关闭时手动执行。每项任务分别记录最近一次手动启动时间。第一次整理回顾最近七天，后续从上次成功整理起算。助手主动查相关 Agent 记忆，并结合本地代码、验证记录和已同步的 Wiki 准备草稿。页面显示最近结果、错误和下次整理时间。
2. **预览和提交 PR**。点「整理经验」下的「预览 PR」，选择草稿并编辑，点「预览分享」。核对目标团队仓库、PR 标题和说明、新增路径及文件全文，再点「确认分享并提交 PR」。从「我的分享」跟踪。相同主题的既有草稿保留成员编辑。
   在「整理经验」勾选「自动分享待分享草稿」并保存后，每次定时整理或「立即整理」都会为当前项目所有待分享的 Markdown 和 Skill 创建 PR，包括此前留下的草稿。自动分享默认关闭。开启后默认由 Agent 检查将要发布的内容，包括 Skill 附件；发现敏感信息、检查失败或附件无法读取为文本时，该草稿保留在本地。可以选择「跳过检查，直接提交 PR」。CLI 对应设置为 `superwiki assistant configure --auto-share on --sensitive-check on`，将后一项设为 `off` 即可跳过检查。定时运行还需开启「自动整理经验」。
3. **处理团队提问**。在「回复团队提问」选择「每天」、「定时轮询」或「GitHub Webhook」，打开「自动跟进提问」开关即开始跟进。点「立即检查」可随时检查一次。助手读取仍分派给当前成员的开放问题及讨论，在项目目录启动只读 Agent 核对依据。在「个人助手 → 待确认的提问回复」直接查看各 Issue 的草稿，点「查看原讨论」，编辑预览，可先「保存编辑」、选择「略过此版」，或「确认回复原 Issue」。发送前会再次核对账号、分派和讨论版本。讨论已更新时点「立即检查」取得新草稿，每位当前负责人在本次分派后都回复过一次，团队助手便会自动关闭 Issue。
4. **关闭和恢复**。关闭一项开关，另一项继续运行。关闭最后一项时，助手自动停止。两项任务均可单独保存设置，打开开关时会应用该卡片上的设置。若想一起暂停，点顶部的「关闭个人助手」，下次开启时会沿用两项设置。已有草稿仍可预览。也可以在系统托盘的 SuperWiki 菜单中选择要关闭的项目助手。关闭桌面窗口后，已开启的助手继续工作；电脑睡眠期间暂停，唤醒后补查到期任务。重启电脑后，打开工作台即可恢复已登记且开启的助手，或从项目目录运行 `superwiki assistant enable`。

| 提问触发方式 | 配置和行为 |
| --- | --- |
| 每天 | 按所选本机时间检查分派，默认时间为 18:00。睡眠错过时在唤醒后补查一次。 |
| 定时轮询 | 默认每 30 分钟查询当前成员的分派，可配置 1 至 10080 分钟。适合本地使用，无需公网入口。 |
| GitHub Webhook | 填写本机监听端口（默认 8788）和签名密钥，打开「自动跟进提问」。将公网 HTTPS 地址转发到 `http://127.0.0.1:8788/github`。在**团队 Wiki 仓库**的 Settings → Webhooks 添加该公网地址，使用 `application/json`、相同 Secret，订阅 **Issues** 和 **Issue comments**。收到签名事件后会回读 GitHub 核实分派，重复投递同一讨论版本只准备一次。首次启动会补查已有分派，漏投时可手动补查。页面的「最近收到签名事件」可用于检查 GitHub 的 ping 或重新投递。 |

同一团队、同一账号在一台机器上选择一个检出自动跟进团队提问，其他检出可以开启定时整理，并关闭「自动跟进提问」。同一台机器上的每个 Webhook 监听器使用独立端口。配置和待回复内容保存在本机用户目录 `~/.superwiki/assistants/`；待分享的 Markdown 位于该项目的 `.superwiki/drafts/`。助手沿用当前用户的 Agent 记忆设置，验证受只读权限限制；需要写入、远程环境或额外数据的验证由成员补充。

终端也可以控制助手。在当前代码目录执行，或用 `--project <目录>` 选择检出。

```sh
superwiki assistant enable --review-enabled on --frequency daily --time 18:00 --bounty-enabled off
superwiki assistant configure --frequency interval --review-minutes 30
superwiki assistant review
superwiki assistant configure --bounty-enabled on --bounty-mode daily --bounty-time 09:00
superwiki assistant scan
superwiki assistant status --json
superwiki assistant disable
```

CLI 选择 Webhook 时，在本地环境设置 `SUPERWIKI_MEMBER_WEBHOOK_SECRET`，运行 `superwiki assistant configure --bounty-mode webhook --port 8788`。CLI 分享沿用下文的 `draft preview` 和 `draft publish`。回复团队提问时，用 `assistant status --json` 预览条目的 `number`、`version` 和 `body`，把确认的回复正文保存为文件，执行 `superwiki assistant reply --issue <编号> --revision <version> --body-file <回复文件>`。

## 分享经验

在桌面「待分享」点「生成经验模版」，即可新建本地草稿。填写经验标题、适用场景、做法和验证结果后，可以预览分享，确认后才会创建分享 PR。

1. 任务完成后，让 Agent 把适用条件、实际做法和验证结果写入 `.superwiki/drafts/`。桌面「待分享」提供「让 Agent 整理本次经验」提示词，可复制到刚完成任务的会话。
2. 回到「待分享」刷新，选择草稿，点「预览分享」核对目标仓库和内容。确认后可以切换页面。工作台右下角会显示分享进度。成功提示 5 秒后自动收起，之后可到「我的分享」查看 PR。分享失败时，可点击提示查看原因并返回草稿。一次可以分享一篇 Markdown，也可以分享一个包含 `SKILL.md` 及配套文件的目录。
3. 从「我的分享」跟踪 PR。Curator 在原 PR 中整理条目、补全索引并关联来源。合并后，其他成员点「刷新知识」或运行 `superwiki wiki sync` 即可读到。

例如，已有草稿 `.superwiki/drafts/resume-run.md` 时，在代码项目中执行：

```sh
superwiki draft list
superwiki draft preview .superwiki/drafts/resume-run.md
# 确认分享当前文件后执行
superwiki draft publish .superwiki/drafts/resume-run.md
superwiki member activity
```

CLI 会记住上一次预览的文件内容和目标仓库。修改 Markdown 或 Skill 内的文件、路径或可执行权限后，需要重新运行 `draft preview`，再执行 `draft publish`。

| 想做的事 | 入口 |
| --- | --- |
| 修订已有页面 | 在「知识库」点「编辑此页」，到「查看改动」核对差异后创建普通 PR，由团队在 GitHub 审阅合并。 |
| 向同事提问 | 在「团队问答」点「向团队提问」，写明问题、查过的资料和所需证据。确认后生成带 `bounty` 标签的 Issue，团队问题列表和详情可直接浏览。Curator 找到职责匹配的人选时分派，无人负责时显示「未分派」，有人负责时显示「已分派」，GitHub 关闭后显示「已关闭」。团队助手通过轮询或 Webhook 检查 Issue 时间线。每位当前负责人在最近一次被分派后各发一条普通评论，即自动关闭；移除的负责人不再计入，重新分派则重新计算。 |
| 接收系统通知 | 桌面端运行时每分钟检查当前项目。需要你修改分享、回复问题或验证结果时会发送系统通知，点击可打开对应的 GitHub 讨论。macOS Dock 图标的红色角标显示当前待办数，清零后消失。 |
| 处理分派给自己的事项 | 打开「我的待办」，查看需要回复、验证或修改的事项。 |
| 分享个人职责和经验索引 | 编辑 `.superwiki/members/<login>/index.md` 后运行 `superwiki member share-profile`，通过独立 PR 分享个人首页。 |

## 为团队建库

在桌面选择「创建团队知识库」，填写 GitHub 仓库名和可见性。已有启用 Issues 的空仓库时，可运行 `superwiki wiki init owner/team-wiki`。后续发布新构建时，维护者可以运行 `superwiki wiki init owner/team-wiki --update-cli` 更新团队固定的版本。初始化后，把团队仓库首页发给成员；也可以从桌面「项目设置」复制成员接入说明。

在负责自动处理的电脑上，打开「团队知识 → 团队助手」，选择「在本机启动团队助手」。也可以从终端启动团队助手（Curator）。

```sh
superwiki curator run --repo owner/team-wiki
superwiki curator status --repo owner/team-wiki --json
```

常驻期间，运行 `superwiki curator scan --repo owner/team-wiki` 请求立即补扫，运行 `superwiki curator stop --repo owner/team-wiki` 请求停止。两条命令返回后可用 `superwiki curator status --repo owner/team-wiki --json` 查看最近扫描时间和运行状态。

Curator 启动时立即扫描分享和团队问题，默认轮询间隔为 45 秒，关闭桌面窗口后仍会运行。在这台电脑的「团队知识 → 团队助手」可查看实际轮询间隔和最近成功扫描时间，也可切换为 GitHub Webhook。该模式仅在启动或点击「立即补扫」时扫描仓库，平时由签名事件触发处理。页面会显示本机监听、最近一次通过验签的投递和处理结果。更改运行中的配置前，先点击「停止本机自动处理」。有原稿验证依据的领域新条目可以自动合并。涉及项目规则、成员职责、既有条目更正或冲突的分享进入「团队知识 → 审阅分享」。在原 PR 可以提出分类纠正，或明确建议今后沿用某条约定。后者经审阅合并后写入团队整理记忆。GitHub 仓库权限和分支规则决定谁能推送或合并。

[团队 Wiki 目录与收录规范](docs/wiki-format.md) · [开发、打包与验证](docs/development.md)
