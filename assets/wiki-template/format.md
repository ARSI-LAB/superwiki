# 团队 Wiki 收录规范

仓库根目录下含 `PROJECT.md` 的一级目录代表一个可绑定项目。目录名是稳定的项目标识，首页的一级标题是显示名。维护者可直接提交新项目，或使用 SuperWiki 的添加项目入口。README.md 提供导航，format.md 定义全库规则。

| 项目内的路径 | 收录内容 |
| --- | --- |
| PROJECT.md | 项目职责、相关代码仓、知识入口 |
| rule/ | 团队已经确认的项目约束 |
| workflow/ | 人执行的工作流程及完成条件 |
| skill/<名称>/SKILL.md | Agent 可复用的领域技能，资料与脚本随包存放 |
| memory/ | 已验证的观察、经历及决策背景 |
| members/index.md | 本项目成员索引 |
| members/<账号>/ | 成员首页、环境、职责与整理后的个人经验 |
| members/inbox/<账号>/ | 成员投稿原件，支持 Markdown 和完整 Skill |
| curator/memory.md | 本项目的 Curator 整理手册 |

整理后的正文引用固定提交上的原材料。同一份原稿可以支撑多个条目。团队 Dreaming 保留成员投稿原件。成员可以另写补充稿，也可以通过个人经验管理器为本人已归档的 Markdown 提交修订或撤回 PR。历史正文可通过固定提交查阅。各项目独立运行 Dreaming。
