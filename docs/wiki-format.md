# 团队 Wiki 目录与收录规范

一个逻辑项目共用一个团队 Wiki。大家在自己的代码检出准备草稿，通过 PR 一起维护正式条目和索引。成员和 Agent 阅读的快照取自团队仓库默认分支的一个 Git 提交。

## 建库后有哪些文件

`superwiki wiki init` 创建以下入口。团队可按需在各索引下添加条目。

| 团队仓库中的路径 | 用途 |
| --- | --- |
| `README.md` | 指向正式知识首页，提供已填入当前仓库地址的成员接入提示词。 |
| `superwiki.json` | 声明仓库格式，当前客户端读取 `formatVersion: 1`。 |
| `curator/memory.md` | 团队审定的 Curator 整理手册，独立于面向成员的 Wiki 快照。 |
| `wiki/index.md` | 正式知识首页，链接项目、领域和成员三个索引。 |
| `wiki/project/index.md` | 团队确认的项目规则和共同工作流程。 |
| `wiki/domains/index.md` | 按任务领域查找可复用的做法和 Skill。 |
| `wiki/members/index.md` | 查找成员职责、工作环境和个人经验。 |
| `templates/member/` | 新成员的首页模板和待整理区骨架。首页中的 `{{login}}` 在加入时替换为 GitHub 登录名。 |
| `.github/ISSUE_TEMPLATE/bounty.yml` | 在 GitHub 上征集团队证据的 Issue 表单。 |

## 条目放在哪里

按读者要解决的问题选择位置。团队统一执行的约定放在 `wiki/project/`，特定任务中可复用的做法放在 `wiki/domains/<domain>/`，与成员现场或职责有关的记录放在 `wiki/members/<login>/`。正文可以用中文，路径建议使用简短、稳定的英文名称。同一条经验与多个主题相关时，让各索引用相对链接指向同一份正文。

例如，某次中断的现场记录可以放在成员目录。从中验证出的通用恢复流程可整理成 `wiki/domains/experiments/resume-run/SKILL.md`，由 `wiki/domains/experiments/index.md` 链接。Skill 写明触发条件、操作步骤和完成条件，配套文件放在同一目录，保留相对路径。

## 个人目录与待整理区

`join` 会在**本地代码项目**的 `.superwiki/members/<login>/` 准备个人首页和 `inbox/`。已有成员从团队仓库的已收录资料开始，新成员使用团队模板。重复加入会保留本地编辑。个人首页通过 `superwiki member share-profile` 单独创建 PR，按需补上成员索引链接和空待整理区占位文件。

| 内容所在位置 | 何时对团队可见 |
| --- | --- |
| 本地的 `.superwiki/drafts/` 或个人目录的 `inbox/` | 由成员预览并选择单个 Markdown 文件或完整 Skill 目录分享。 |
| 团队仓库的 `wiki/members/<login>/inbox/` | 投稿合并后永久保存原始材料，通过固定版本链接查看。同步后的快照、搜索和团队问答均可引用归档的 Markdown。 |
| 正式条目及其索引 | Dreaming 根据当前知识库更新正式正文和索引，引用原材料。成员同步后即可读取。 |

同一账号向同一个 Wiki 分享时，项目草稿目录和个人 inbox 共用投稿标识。若两处有同名草稿，预览会列出冲突路径，请为其中一份改名后再分享。

作者可在归档前修正同一份材料。手写材料归档后通过新材料补充、更正并引用原件。成员的 `inbox/memory/` 按批次更新完整个人记忆总览及本项目会话摘要，旧版可通过 Git 固定版本引用。普通编辑和 Dreaming 均保留 inbox 原文。

分享 Skill 时，SuperWiki 会把 Git 索引已记录的脚本可执行位带入 Wiki。为未跟踪的脚本跨平台声明权限，可在 Skill 根目录的 `.gitattributes` 写入 `scripts/*.sh superwiki-executable`。使用 `-superwiki-executable` 可显式设为普通文件。预览和发布使用同一份权限清单。

## 怎样整理正式知识

维护者可以手动或定时运行 Dreaming。Agent 结合归档、正式正文和团队确认的 `curator/memory.md` 判断哪些改动可直接提交到默认分支。可结合团队 Issue 讨论整理经验，并在需要时创建求证 Issue。任务卡显示运行摘要。手册由团队显式维护。
