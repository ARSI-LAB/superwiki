# SuperWiki

SuperWiki 让同一项目的成员在各自的代码检出里复用团队经验。团队用一个独立的 GitHub 仓库保存 Markdown 和 Skill。Codex 执行任务时可以查阅这些资料，并在答复中引用条目和 Git 提交。成员在本地验证出新做法后，可以预览草稿、提交 PR，让下一位同事用上。

## 安装

CLI 需要 Node.js 24 或更高版本、Git 和已登录的 GitHub CLI（`gh`）。在 Codex 中使用成员 Skill 或运行投稿整理与问题跟进服务（Curator）的机器还需要能执行任务的 Codex CLI。

新成员可直接复制团队 Wiki 首页的接入提示词。默认情况下，首页给出该团队安装包的下载命令和 Git 对象标识，私有库成员用已登录的 `gh` 即可下载并核对。

已有团队分发的 CLI 安装包时，用 `npm install --global <安装包路径>` 安装。从一份新的 SuperWiki 源码检出安装时，使用 [package.json](package.json) 指定的 pnpm 版本，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm package:cli
npm install --global ./artifacts/superwiki-0.2.1.tgz
```

安装命令中的文件名以本次打包输出为准。运行 `superwiki --help` 查看命令。需要登录 GitHub 时可运行 `gh auth login`。

需要图形界面时，在已安装依赖的源码目录运行 `pnpm dev` 打开桌面工作台。Windows 用户也可以完整解压团队分发的桌面 zip，双击其中的 `SuperWiki.exe`。Windows 和 macOS 的打包步骤见[开发与验证](docs/development.md)。

## 加入团队

从**团队知识库的 GitHub 首页**复制「开始使用」中的接入提示词，粘贴到**本地代码项目**的 Codex 会话。提示词已包含团队仓库地址。也可以在桌面选择「加入已有知识库」，或在代码项目的 Git 检出中运行：

```sh
superwiki join owner/team-wiki
```

把 `owner/team-wiki` 换成团队仓库名或完整 GitHub 地址。`join` 安装 `.agents/skills/superwiki/SKILL.md`、创建本地个人目录并完成首次同步。输出中可以看到项目目录、个人目录、知识版本和索引路径。每个检出分别加入同一个 Wiki 即可。只需查阅时，运行 `superwiki join owner/team-wiki --read-only`，或在桌面加入时勾选「只读接入」。只读接入会安装 Skill 并同步正式知识，跳过个人账号查询和个人目录初始化。以后可在项目设置中选择「设置个人目录」，或在同一目录重新运行普通 `join`。

桌面工作台可管理多个项目。点击左下角的当前项目名称展开项目列表，按团队 Wiki 和本地目录切换。通过「添加项目 → 打开本地项目」可以识别已绑定的代码目录。切换前会保存当前草稿和 Wiki 编辑，重启会打开上次使用的项目。在「项目设置」选择「从工作台移除」可移除桌面记录，本地绑定和草稿保留，之后可重新打开该目录。

**第一次查阅**可以在当前项目中给 Codex 一个实际任务，再告诉它「用 SuperWiki 帮我查团队经验，说明哪条经验适用于这次任务，并给出路径和提交版本」。也可以打开桌面「知识库」搜索标题、正文或路径。终端运行 `superwiki sync --json` 可取得快照目录 `root` 和提交 `commit`，从 `root` 下的 `index.md` 开始阅读。断网且已有可用缓存时，`stale: true` 表示读取的是上次成功同步的版本。

## 在 Agent 会话里怎么用

加入 Wiki 后，在本地代码项目里打开 Codex，像平时一样交代任务。已经聊到一半的任务，可以直接在同一个会话里接着说。桌面「常用场景」按查经验、分享和求证列出六个场景。每个场景都可以直接进入桌面操作，也可以复制旁边的提示词给 Codex。六句都以「用 SuperWiki 帮我」开头。查项目约定和查分给自己的问题可以在新会话直接用。接着做任务、整理草稿和拟问题时，优先粘贴到已有任务与验证记录的会话。

| 什么时候 | 可以直接对 Codex 说 |
| --- | --- |
| 开始一项任务 | “昨晚的采样实验中断了。用 SuperWiki 帮我查团队 Wiki 里的恢复步骤，核对这次的工作单和断点，再帮我续跑。告诉我补了哪些块，附上采用条目的固定版本链接。” |
| 刚刚验证成功 | “把刚才有效的做法写成 SuperWiki 本地草稿，写清适用条件、步骤和实测结果，把路径给我预览。” |
| 查完仍缺证据 | “用 SuperWiki 帮我拟一条团队提问，把已查过的条目和还缺的证据写进去，我确认后再发。” |
| 收到同事回复 | 在桌面打开对应问题，点「复制复验提示词」并粘贴到当前项目的 Codex 会话。提示词带有原讨论和成员回复，可以接着说“在我这个检出上实际跑一遍，给我一段可以回到原问题的验收结果”。 |

## 项目自动化

在桌面工作台打开已加入团队 Wiki 的本地项目，进入「我的工作 → 项目自动化」。团队 Curator 在原 PR 中整理团队投稿，并在团队提问中引用已有答案或分派查证。建议每个项目由一位维护者在一台电脑上启用，入口是「管理 Curator」。每位成员都可以单独开启下方的成员助手。成员助手按检出和成员账号保存设置，初次为关闭。先确认页面顶部的项目目录，并确保本机的 Codex CLI 能执行任务、`gh` 已登录接入该 Wiki 的成员账号。

1. **开启和定时整理**。在「整理经验」勾选「常驻整理经验」，选择「每个工作日」「每天」或「仅手动」，点「保存整理设置」。默认是工作日 18:00。若只需整理经验，在「回复 Bounty」取消勾选「常驻跟进 Bounty」并点「保存 Bounty 设置」，然后点顶部的「开启成员助手」。常驻助手关闭时，也可以点「单次触发」立即整理经验。每项任务分别记录最近一次手动启动时间。第一次整理回顾最近七天，后续从上次成功整理起算。助手主动查相关 Codex 记忆，并结合本地代码、验证记录和已同步的 Wiki 准备草稿。页面显示最近结果、错误和下次整理时间。
2. **预览和提交 PR**。点「整理经验」下的「预览 PR」，选择草稿并编辑，点「预览分享」。核对目标团队仓库、PR 标题和说明、新增路径及文件全文，再点「确认分享并提交 PR」。从「我的投稿」跟踪。相同主题的既有草稿保留成员编辑。
3. **处理 Bounty**。在「回复 Bounty」勾选「常驻跟进 Bounty」，选择触发方式并点「保存 Bounty 设置」。可使用下表中的自动方式，或选「仅手动」后使用「检查一次 Bounty」。助手读取仍分派给当前成员的开放问题及讨论，在项目目录启动只读 Codex 核对依据。在「项目自动化 → 待确认的 Bounty 回复」直接查看各 Issue 的草稿，点「查看原讨论」，编辑预览，可先「保存编辑」、选择「略过此版」，或「确认回复原 Issue」。发送前会再次核对账号、分派和讨论版本。讨论已更新时点「检查一次 Bounty」取得新草稿，提问方核对结果后关闭 Issue。
4. **关闭和恢复**。可以单独取消勾选一项并保存，另一项继续运行。关闭最后一项时，助手也会关闭。若想一起暂停，点顶部的「关闭成员助手」，下次开启时会沿用两项设置。已有草稿仍可预览。也可以在系统托盘的 SuperWiki 菜单中选择要关闭的项目助手。关闭桌面窗口后，已开启的助手继续工作；电脑睡眠期间暂停，唤醒后补查到期任务。重启电脑后，打开工作台即可恢复已登记且开启的助手，或从项目目录运行 `superwiki assistant enable`。

| Bounty 触发方式 | 配置和行为 |
| --- | --- |
| 定时轮询 | 默认每 30 分钟查询当前成员的分派，可配置 1 至 10080 分钟。适合本地使用，无需公网入口。 |
| GitHub Webhook | 填写本机监听端口（默认 8788）和签名密钥，保存并开启助手。将公网 HTTPS 地址转发到 `http://127.0.0.1:8788/github`。在**团队 Wiki 仓库**的 Settings → Webhooks 添加该公网地址，使用 `application/json`、相同 Secret，订阅 **Issues** 和 **Issue comments**。收到签名事件后会回读 GitHub 核实分派，重复投递同一讨论版本只准备一次。首次启动会补查已有分派，漏投时可手动补查。页面的「最近收到签名事件」可用于检查 GitHub 的 ping 或重新投递。 |

同一团队、同一账号在一台机器上选择一个检出自动跟进 Bounty，其他检出仍可开启定时整理并选择「仅手动」。同一台机器使用多个项目或同时运行 Curator 时，每个 Webhook 监听器使用各自的端口。配置和待回复内容保存在本机用户目录 `~/.superwiki/assistants/`；准备投稿的 Markdown 位于该项目的 `.superwiki/drafts/`。助手沿用当前用户的 Codex 记忆设置，验证受只读权限限制；需要写入、远程环境或额外数据的验证由成员补充。

终端也可以控制助手。在当前代码目录执行，或用 `--project <目录>` 选择检出。

```sh
superwiki assistant enable --review-enabled on --frequency weekdays --time 18:00 --bounty-enabled off
superwiki assistant configure --frequency daily --time 20:30
superwiki assistant review
superwiki assistant configure --bounty-enabled on --bounty-mode poll --poll-minutes 30
superwiki assistant scan
superwiki assistant status --json
superwiki assistant disable
```

CLI 选择 Webhook 时，在本地环境设置 `SUPERWIKI_MEMBER_WEBHOOK_SECRET`，运行 `superwiki assistant configure --bounty-mode webhook --port 8788`。CLI 投稿沿用下文的 `preview` 和 `publish`。回复 Bounty 时，用 `assistant status --json` 预览条目的 `number`、`version` 和 `body`，把确认的回复正文保存为文件，执行 `superwiki assistant reply --issue <编号> --revision <version> --body-file <回复文件>`。

## 分享经验

首次试用时，在桌面「待分享」点「生成示例经验」，即可打开一篇带模拟观察记录的本地草稿。可直接修改正文、预览分享，确认后才会创建投稿 PR。

1. 任务完成后，让 Codex 把适用条件、实际做法和验证结果写入 `.superwiki/drafts/`。桌面「待分享」提供「让 Agent 整理本次经验」提示词，可复制到刚完成任务的会话。
2. 回到「待分享」刷新，选择草稿，点「预览分享」核对目标仓库和内容。确认后可以切换页面。Windows 在工作台右下角显示投稿进度，macOS 在右上角显示。点击提示可打开已创建的 PR，或查看失败原因并返回草稿。一次可以分享一篇 Markdown，也可以分享一个包含 `SKILL.md` 及配套文件的目录。
3. 从「我的投稿」跟踪 PR。Curator 在原 PR 中整理条目、补全索引并关联来源。合并后，其他成员点「刷新知识」或运行 `superwiki sync` 即可读到。

例如，已有草稿 `.superwiki/drafts/resume-run.md` 时，在代码项目中执行：

```sh
superwiki preview .superwiki/drafts/resume-run.md
# 确认分享当前文件后执行
superwiki publish .superwiki/drafts/resume-run.md
superwiki activity
```

CLI 会记住上一次预览的文件内容和目标仓库。修改 Markdown 或 Skill 内的文件、路径或可执行权限后，需要重新运行 `preview`，再执行 `publish`。

| 想做的事 | 入口 |
| --- | --- |
| 修订已有页面 | 在「知识库」点「编辑此页」，到「查看改动」核对差异后创建普通 PR，由团队在 GitHub 审阅合并。 |
| 向团队求证 | 在「团队问答」点「向团队提问」，写明问题、查过的资料和所需证据。确认后生成带 `bounty` 标签的 Issue，团队问题列表和详情可直接浏览。Curator 找到职责匹配的人选时分派，找不到时标为「待认领」。在原讨论认领、补充证据，由提问方验证并关闭。 |
| 接收系统通知 | 桌面端运行时每分钟检查当前项目。需要你修改投稿、回复问题或验证结果时会发送系统通知，点击可打开对应的 GitHub 讨论。macOS Dock 图标的红色角标显示当前待办数，清零后消失。 |
| 处理分派给自己的事项 | 打开「我的待办」，查看需要回复、验证或修改的事项。 |
| 分享个人职责和经验索引 | 编辑 `.superwiki/members/<login>/index.md` 后运行 `superwiki share-profile`，通过独立 PR 分享个人首页。 |

## 为团队建库

在桌面选择「创建团队知识库」，填写 GitHub 仓库名和可见性。已有启用 Issues 的空仓库时，可运行 `superwiki init owner/team-wiki`。此前使用旧版默认安装说明的团队，可用新版 CLI 重新执行一次 `init` 更新首页和安装包。后续发布新构建时，维护者可以运行 `superwiki init owner/team-wiki --update-cli` 更新团队固定的版本。初始化后，把团队仓库首页发给成员；也可以从桌面「项目设置」复制成员接入说明。

在负责自动处理的电脑上，打开「项目设置 → 投稿整理与问题跟进（Curator）」，选择「在本机启动 Curator」。也可以从终端启动这个服务（Curator）。

```sh
superwiki curator run --repo owner/team-wiki
superwiki curator status --repo owner/team-wiki --json
```

Curator 启动时立即扫描投稿和团队问题，默认轮询间隔为 45 秒，关闭桌面窗口后仍会运行。在这台电脑的「项目设置 → 投稿整理与问题跟进（Curator）」可查看实际轮询间隔和最近成功扫描时间，也可切换为 GitHub Webhook。该模式仅在启动或点击「立即补扫」时扫描仓库，平时由签名事件触发处理。页面会显示本机监听、最近一次通过验签的投递和处理结果。更改运行中的配置前，先点击「停止本机自动处理」。有原稿验证依据的领域新条目可以自动合并。涉及项目规则、成员职责、既有条目更正或冲突的投稿进入「团队知识 → 待审阅」。在原 PR 可以提出分类纠正，或明确建议今后沿用某条约定。后者经审阅合并后写入团队整理记忆。GitHub 仓库权限和分支规则决定谁能推送或合并。

[团队 Wiki 目录与收录规范](docs/wiki-format.md) · [开发、打包与验证](docs/development.md)
