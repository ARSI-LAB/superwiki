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
| 分享 PR 的 `wiki/members/<login>/inbox/` | 首个提交保存原稿，审阅者可以在 GitHub 查看。即使待整理区文件已在默认分支，正式快照、搜索和团队问题查证也会跳过它们。 |
| 正式条目及其索引 | Curator 在原分享 PR 中整理并链接来源。合并到默认分支后，成员下次同步即可读取。 |

Curator 可以一起审阅 Skill 的 Markdown 参考资料。含脚本、二进制或无法完整读取的附件时，在原 PR 核对。项目规则、成员职责和对已有知识的更正也需要经过审阅。

分享 Skill 时，SuperWiki 会把 Git 索引已记录的脚本可执行位带入 Wiki。为未跟踪的脚本跨平台声明权限，可在 Skill 根目录的 `.gitattributes` 写入 `scripts/*.sh superwiki-executable`。使用 `-superwiki-executable` 可显式设为普通文件。预览和发布使用同一份权限清单。

## 怎样让 Curator 记住一次纠正

在「团队知识 → 审阅分享」打开分享，也可以直接在 GitHub 的开放分享 PR 中留言、提交审阅意见或行内评论。Curator 会读取仓库协作者的反馈，包括只有读取权限的账号。

- “这篇移到领域目录，因为操作只依赖输入文件。” Curator 核对原稿和理由后调整本篇分类。
- “以后只借本项目举例、方法可跨项目复用的分享，也按领域经验收录。” Curator 在同一 PR 的 `curator/memory.md` 中提议一条约定，并链接原评论。

在 PR 中可以讨论、修改或撤回提案。合并后，后续分享和团队提问从默认分支读取最终版本。推送和合并沿用 GitHub 仓库权限及分支规则。已有仓库首次提议记忆时会在原 PR 创建文件。
