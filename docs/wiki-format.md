# 团队 Wiki 目录与收录规范

一个逻辑项目共用一个团队 Wiki。成员和 Agent 从 `wiki/index.md` 进入，按项目、任务领域或成员找到正式知识。经验用 Markdown 记录，适合重复执行的流程可以整理成 Skill。

## 目录

`[example]` 只用于标注示例。初始化创建四个索引，并在仓库根目录建立成员模板。示例领域、成员和规则页按实际内容建立。

```text
wiki/
├── index.md
├── project/
│   ├── index.md
│   └── rules.md                            # [example] project rules
├── domains/
│   ├── index.md
│   ├── experiments/                        # [example] domain
│   │   └── index.md
│   └── ui-ux/                              # [example] domain
│       └── index.md
└── members/
    ├── index.md
    └── frank/                              # [example] member
        ├── index.md                        # Member profile and personal index
        ├── environment.md                  # [example] environment notes
        ├── desktop-draft-box.md            # [example] feature development experience
        └── inbox/                          # Pending submissions
            ├── recover-interrupted-run.md  # [example] submitted experience
            └── resume-run/                 # [example] submitted skill
                └── SKILL.md
```

目录名使用英文，通常采用小写单词和连字符。成员目录按 GitHub 登录名命名。项目提供的示例使用英文路径、标题和正文。成员整理的经验可以用中文，文件名推荐采用简短、稳定的英文名称。

## 建库与加入

`superwiki init` 在独立 Wiki 仓库中创建团队骨架，同时写入以下英文模板。模板位于正式知识树之外，维护者可以按团队需要调整内容。

```text
templates/
└── member/
    ├── index.md              # Responsibilities, Environment, Experience
    └── inbox/
        └── .gitkeep
```

`superwiki join` 读取当前 GitHub 登录名，在代码检出的 `.superwiki/members/<login>/` 生成个人目录。团队已有这个成员的首页时，沿用同一提交中的首页和已整理条目。新成员使用该团队的模板，首页里的 `{{login}}` 替换为登录名。重复加入保留本地编辑和待分享文件，另一台机器从已合并的资料开始。

成员编辑本地 `index.md`，可用中文填写职责、环境和经验。需要分享首页时，执行 `superwiki share-profile`。该操作创建独立 PR，提交个人首页、成员总索引中的链接和空投稿区占位文件。其他本地文件仍由成员逐项选择分享。合并前，正式快照保持原有版本。

## 放置与索引

| 位置 | 收录内容 | 索引约定 |
| --- | --- | --- |
| `project/` | 本项目共同使用的规则和工作流程。规则由维护者确认 | `project/index.md` 链接实际生效的条目。项目可以自行选择规则页名称 |
| `domains/<domain>/` | 有适用条件和验证依据的领域知识，以及团队可复用的 Skill | 领域总索引链接各领域的 `index.md`，各领域按任务链接正文或 Skill 入口 |
| `members/<login>/` | 成员的工作环境、负责范围、项目经历和整理好的个人经验 | 成员总索引链接个人 `index.md`。个人首页介绍分工，按主题链接已整理内容 |
| `members/<login>/inbox/` | 待整理的一篇 Markdown，或一个以 `SKILL.md` 为入口的完整目录 | 个人首页跳过投稿区。正式快照、搜索和 Bounty 查证均排除其中的文件 |

按用途选择正文结构。个人 memory 可以写现场和判断依据，领域经验说明适用条件、做法和验证结果，Skill 的 `SKILL.md` 写明名称、触发场景、操作步骤和完成条件，配套文件保存在同一目录。一个正式条目可以被多个索引通过相对链接引用。Skill 以 `SKILL.md` 作为自身入口。

## 从投稿到正式条目

1. 成员在本地个人目录的 `inbox/` 或 `.superwiki/drafts/` 中准备一个 Markdown 文件或 Skill 目录。预览后，`publish` 把选中的内容放进投稿 PR 的 `wiki/members/<login>/inbox/`。目录投稿包含整个 Skill，Git 跟踪其中的普通文件。
2. 管理员或 Curator 在同一 PR 中整理。一次现场记录可以放回成员目录；可重复使用的流程可移到相应领域，或者整理成新的 Skill。移动 Skill 时保留内部相对路径和配套文件。Curator 可一起审阅 Markdown 参考资料；脚本、二进制或无法完整读取的附件交维护者在原 PR 核对。目标索引直接链接条目或 `SKILL.md`，投稿原稿可从该 PR 首个提交追溯。
3. 合并后的正式知识随下次同步可见。本地个人目录在加入时即已可用；共享个人首页与成员索引随首页 PR 合并后生效。直接放在默认分支投稿区的文件也保持待整理，由管理员移出并补上索引后收录。Curator 自动处理成员投稿 PR。
