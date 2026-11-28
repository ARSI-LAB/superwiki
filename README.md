# SuperWiki

SuperWiki 让同一项目的成员在各自的代码检出里复用团队经验。团队用一个独立的 GitHub 仓库保存 Markdown 和 Skill。Codex 执行任务时可以查阅这些资料，并在答复中引用条目和 Git 提交。成员在本地验证出新做法后，可以预览草稿、提交 PR，让下一位同事用上。

## 安装

CLI 需要 Node.js 24 或更高版本、Git 和已登录的 GitHub CLI（`gh`）。在 Codex 中使用成员 Skill 或运行 Curator 的机器还需要能执行任务的 Codex CLI。

新成员可直接复制团队 Wiki 首页的接入提示词。默认情况下，首页给出该团队安装包的下载命令和 Git 对象标识，私有库成员用已登录的 `gh` 即可下载并核对。

已有团队分发的 CLI 安装包时，用 `npm install --global <安装包路径>` 安装。从一份新的 SuperWiki 源码检出安装时，使用 [package.json](package.json) 指定的 pnpm 版本，在仓库根目录运行：

```sh
pnpm install --frozen-lockfile
pnpm package:cli
npm install --global ./artifacts/superwiki-*.tgz
```

如果目录中已有多个版本，安装时指定本次打包输出的文件名。运行 `superwiki --help` 查看命令，用 `gh api user --jq .login` 确认访问团队仓库的账号。首次登录可运行 `gh auth login`。

需要图形界面时，在已安装依赖的源码目录运行 `pnpm dev` 打开桌面工作台。macOS 应用的打包方式见[开发与验证](docs/development.md)。

## 加入团队

从**团队知识库的 GitHub 首页**复制「开始使用」中的接入提示词，粘贴到**本地代码项目**的 Codex 会话。提示词已包含团队仓库地址。也可以在桌面选择「加入已有知识库」，或在代码项目的 Git 检出中运行：

```sh
superwiki join owner/team-wiki
```

把 `owner/team-wiki` 换成团队仓库名或完整 GitHub 地址。`join` 安装 `.agents/skills/superwiki/SKILL.md`、创建本地个人目录并完成首次同步。输出中可以看到项目目录、个人目录、知识版本和索引路径。每个检出分别加入同一个 Wiki 即可。

桌面工作台可管理多个项目。点击左下角的当前项目名称展开项目列表，按团队 Wiki 和本地目录切换。通过「添加项目 → 打开本地项目」可以识别已绑定的代码目录。切换前会保存当前草稿和 Wiki 编辑，重启会打开上次使用的项目。在「项目设置」选择「从工作台移除」可移除桌面记录，本地绑定和草稿保留，之后可重新打开该目录。

**第一次查阅**可以在当前项目中给 Codex 一个实际任务，再告诉它「先查团队 Wiki，说明哪条经验适用于这次任务，并给出路径和提交版本」。也可以打开桌面「知识库」搜索标题、正文或路径。终端运行 `superwiki sync --json` 可取得快照目录 `root` 和提交 `commit`，从 `root` 下的 `index.md` 开始阅读。断网且已有可用缓存时，`stale: true` 表示读取的是上次成功同步的版本。

## 分享经验

首次试用时，在桌面「待分享」点「生成示例经验」，即可打开一篇带模拟观察记录的本地草稿。可直接修改正文、预览分享，确认后才会创建投稿 PR。

1. 任务完成后，让 Codex 把适用条件、实际做法和验证结果写入 `.superwiki/drafts/`。桌面「待分享」提供「让 Agent 整理本次经验」提示词，可复制到刚完成任务的会话。
2. 回到「待分享」刷新，选择草稿，点「预览分享」核对目标仓库和内容。确认后可以切换页面，右上角会显示投稿进度。点击状态可打开已创建的 PR，或查看失败原因并返回草稿。一次可以分享一篇 Markdown，也可以分享一个包含 `SKILL.md` 及配套文件的目录。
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
| 向团队求证 | 在「团队问答」点「向团队提问」，写明问题、查过的资料和所需证据。确认后生成带 `bounty` 标签的 Issue，在原讨论补充证据，由提问方验证并关闭。 |
| 查看消息和提醒 | 「消息」汇总自己的投稿、发起或获分派的团队问题。点击消息可看详情并标为已读，事项更新后会重新显示未读。桌面端运行时每分钟检查当前项目，需要你修改、回复或验证时发送系统提醒。 |
| 处理分派给自己的事项 | 打开「我的待办」，查看需要回复、验证或修改的事项。 |
| 分享个人职责和经验索引 | 编辑 `.superwiki/members/<login>/index.md` 后运行 `superwiki share-profile`，通过独立 PR 分享个人首页。 |

## 为团队建库

在桌面选择「创建团队知识库」，填写 GitHub 仓库名和可见性。已有启用 Issues 的空仓库时，可运行 `superwiki init owner/team-wiki`。此前使用旧版默认安装说明的团队，可用新版 CLI 重新执行一次 `init` 更新首页和安装包。后续发布新构建时，维护者可以运行 `superwiki init owner/team-wiki --update-cli` 更新团队固定的版本。初始化后，把团队仓库首页发给成员；也可以从桌面「项目设置」复制成员接入说明。

在选定的维护机器上启动 Curator。桌面入口是「管理员模式」下的「Curator」，终端命令如下：

```sh
superwiki curator run --repo owner/team-wiki
superwiki curator status --repo owner/team-wiki --json
```

Curator 启动时立即扫描投稿和团队问题，默认轮询间隔为 45 秒，关闭桌面窗口后仍会运行。在维护机器的「管理员模式 → Curator」可查看实际轮询间隔和最近成功扫描时间，也可切换为 GitHub Webhook。该模式仅在启动或点击「立即补扫」时扫描仓库，平时由签名事件触发处理。管理员可在页面查看本机监听、最近一次通过验签的投递和处理结果。更改运行中的配置前，先点击「停止本机 Curator」。有原稿验证依据的领域新条目可以自动合并。涉及项目规则、成员职责、既有条目更正或冲突的投稿交维护者处理，可从「待审阅」进入原 PR。GitHub 仓库权限和分支规则决定谁能推送或合并。

[团队 Wiki 目录与收录规范](docs/wiki-format.md) · [开发、打包与验证](docs/development.md)
