# 团队 Wiki 目录与收录规范

一个逻辑项目共用一个团队 Wiki。维护者在团队仓库维护正式条目和索引，成员在自己的代码检出准备草稿。成员和 Agent 阅读的快照取自团队仓库默认分支的一个 Git 提交。

## 建库后有哪些文件

`superwiki init` 创建以下入口。团队可按需在各索引下添加条目。

| 团队仓库中的路径 | 用途 |
| --- | --- |
| `README.md` | 指向正式知识首页，提供已填入当前仓库地址的成员接入提示词。 |
| `superwiki.json` | 声明仓库格式，当前客户端读取 `formatVersion: 1`。 |
| `wiki/index.md` | 正式知识首页，链接项目、领域和成员三个索引。 |
| `wiki/project/index.md` | 维护者确认的项目规则和共同工作流程。 |
| `wiki/domains/index.md` | 按任务领域查找可复用的做法和 Skill。 |
| `wiki/members/index.md` | 查找成员职责、工作环境和个人经验。 |
| `templates/member/` | 新成员的首页模板和投稿区骨架。首页中的 `{{login}}` 在加入时替换为 GitHub 登录名。 |
| `.github/ISSUE_TEMPLATE/bounty.yml` | 在 GitHub 上征集团队证据的 Issue 表单。 |

## 条目放在哪里

按读者要解决的问题选择位置。团队统一执行的约定放在 `wiki/project/`，特定任务中可复用的做法放在 `wiki/domains/<domain>/`，与成员现场或职责有关的记录放在 `wiki/members/<login>/`。正文可以用中文，路径建议使用简短、稳定的英文名称。同一条经验与多个主题相关时，让各索引用相对链接指向同一份正文。

例如，某次中断的现场记录可以放在成员目录。从中验证出的通用恢复流程可整理成 `wiki/domains/experiments/resume-run/SKILL.md`，由 `wiki/domains/experiments/index.md` 链接。Skill 写明触发条件、操作步骤和完成条件，配套文件放在同一目录，保留相对路径。

## 个人目录与投稿区

`join` 会在**本地代码项目**的 `.superwiki/members/<login>/` 准备个人首页和 `inbox/`。已有成员从团队仓库的已收录资料开始，新成员使用团队模板。重复加入会保留本地编辑。个人首页通过 `superwiki share-profile` 单独创建 PR，按需补上成员索引链接和空投稿区占位文件。

| 内容所在位置 | 何时对团队可见 |
| --- | --- |
| 本地的 `.superwiki/drafts/` 或个人目录的 `inbox/` | 由成员预览并选择单个 Markdown 文件或完整 Skill 目录分享。 |
| 投稿 PR 的 `wiki/members/<login>/inbox/` | 首个提交保存原稿，审阅者可以在 GitHub 查看。即使投稿区文件已在默认分支，正式快照、搜索和团队问答查证也会跳过它们。 |
| 正式条目及其索引 | Curator 在原投稿 PR 中整理并链接来源。合并到默认分支后，成员下次同步即可读取。 |

Curator 可以一起审阅 Skill 的 Markdown 参考资料。含脚本、二进制或无法完整读取的附件时，由维护者在原 PR 核对。项目规则、成员职责和对已有知识的更正也需要维护者确认。
