# 团队 Wiki 的项目与目录格式

团队 Wiki 使用启用 Issues 的 GitHub 仓库，一个仓库可以承载多个逻辑项目。成员在本地 Git 检出中选择 Wiki 地址和项目，两项一起决定知识来源、投稿去向和自动化范围。多个检出可以绑定同一个项目，同一个代码仓的不同检出也可以分别绑定不同项目。

## 示例仓库

下面的团队同时维护商城和商家后台。两个项目都可以在项目首页链接同一个前端代码仓。

```text
team-wiki/
├── README.md                         团队首页和接入说明
├── format.md                         全库目录及收录规范
├── templates/                        成员接入与提问表单模板
├── .github/ISSUE_TEMPLATE/           按项目生成的 GitHub 提问表单
├── storefront/
│   ├── PROJECT.md                    一级标题为「商城」
│   ├── rule/退款审批.md
│   ├── workflow/退款处理.md
│   ├── skill/checkout-debug/
│   │   ├── SKILL.md
│   │   └── references/支付渠道.md
│   ├── memory/支付渠道切换.md
│   └── members/
│       ├── index.md                  商城成员索引
│       ├── alice/
│       │   ├── index.md              Alice 在商城项目的职责
│       │   ├── 支付联调环境.md        已整理的个人经验
│       │   └── refund-timeout.md
│       ├── bob/index.md
│       └── bob/test-payments/SKILL.md
└── merchant-console/
    ├── PROJECT.md                    一级标题为「商家后台」
    ├── rule/
    ├── workflow/商家入驻.md
    ├── skill/
    ├── memory/
    └── members/
        ├── index.md
        ├── alice/index.md
        └── alice/onboarding.md
```

下面是一份 `storefront/PROJECT.md`。成员在桌面绑定时看到「商城」。已有项目同名时，选择器会附上目录名帮助区分。项目覆盖哪些代码仓、由谁维护，都可以在这里说明。

```markdown
# 商城

负责买家结账、支付和退款。相关代码在 [商城前端](https://github.com/acme/web) 和 [订单服务](https://github.com/acme/orders)。

- [退款审批规则](rule/退款审批.md)
- [客服退款流程](workflow/退款处理.md)
- [支付排障 Skill](skill/checkout-debug/SKILL.md)
- [成员及分工](members/index.md)
```

## 项目发现、创建与绑定

客户端读取默认分支，在根目录的一级目录中查找普通文件 `PROJECT.md`。目录名是稳定标识，使用 1 至 42 个小写英文字母、数字、短横线或下划线，以字母或数字开头。`templates` 和 Windows 保留设备名不能用作标识。一级标题用作显示名，改标题可以保留绑定。README.md 的导航链接方便人工阅读，选择器直接读取 Git 提交。

```shell
superwiki wiki init acme/team-wiki
superwiki wiki add-project acme/team-wiki --project-id storefront --title 商城
superwiki wiki add-project acme/team-wiki --project-id merchant-console --title 商家后台
superwiki wiki projects acme/team-wiki
superwiki project join acme/team-wiki --project-id storefront
superwiki project status --json
```

仓库为空、缺少根目录 `format.md`，或空知识库缺少成员模板时，可以在桌面连接页点「初始化知识库」，或运行 `superwiki wiki init`。初始化在默认分支创建普通提交，覆盖旧单项目 Wiki 布局以及与当前模板冲突的路径，保留其他文件和 Git 历史。初始化完成后，知识库可以保持零个项目。准备好时，在桌面点「添加项目」或运行 `superwiki wiki add-project`。每次添加都会在默认分支创建项目骨架，并创建对应的 GitHub 提问表单和项目标签。在 GitHub 新建 Issue 时选择「团队提问 · storefront」，表单会自动带上 `bounty` 和 `project:storefront`。手工添加项目时可复制现有项目的目录结构，修改首页，创建对应的项目标签，并复制提问表单、改为该项目的名称和标签。桌面接入时选择本地目录、团队 Wiki 和项目。再次执行 join 可以切换 Wiki 或项目。成功同步所选项目后，新的绑定覆盖原绑定。

手工建库时，在仓库根目录放置 `format.md` 和 `templates/member/index.md`。后者是首次接入成员的个人首页模板，`{{login}}` 会替换成其 GitHub 登录名。每个项目都需要自己的 `PROJECT.md`。项目改名时修改其中的一级标题即可，目录改名会改变项目标识，原绑定需要重新选择。

本地 `.superwiki/config.json` 保存当前的 `repo`、`projectId` 和 `memberLogin`。每个绑定在 `.superwiki/projects/<owner>/<wiki>/<projectId>/` 下独立保存草稿、成员资料、快照与编辑状态。`project status --json` 的 `draftDir` 和 `memberDir` 返回可直接使用的绝对路径。切换后原项目的草稿留在原目录，再次切回即可继续编辑。

## 知识收录与投稿

| 项目内目录 | 适用内容 | 商城示例 |
| --- | --- | --- |
| rule/ | 团队确认的约束和适用条件 | 哪些退款必须审批 |
| workflow/ | 人执行的步骤、输入和完成条件 | 客服处理退款的流程 |
| skill/ | Agent 可重复执行的领域做法 | 包含入口 SKILL.md、脚本和参考资料的支付排障包 |
| memory/ | 项目经历、决策背景和有依据的观察 | 支付渠道切换的原因 |
| members/账号/ | 成员首页、归档的经验 Markdown 和完整 Skill | Alice 的 index.md 和 refund-timeout.md |

Alice 在商城项目的草稿目录新建 `refund-timeout.md`，执行 `superwiki draft preview refund-timeout`。预览显示目标仓库、完整路径和内容。确认后执行 `superwiki draft publish refund-timeout`，PR 的目标文件是 `storefront/members/alice/refund-timeout.md`。Skill 使用同样的命令预览和发布整个目录。成员个人首页通过 `superwiki member share-profile` 单独提交。要修订已归档的经验，通过个人经验管理器预览并投稿。

普通草稿在推送前查询远端失败时，仍可离线编辑。若推送期间中断，恢复连接后请用原账号重新预览并分享原稿。SuperWiki 会核对已有分支和 PR，防止旧窗口覆盖原稿。若有新的修改，请先另存为新草稿。

从会话提取经验时，Collector 会在模型输入和候选正文中遮盖识别到的凭据。普通诊断地址、文件路径和链接参数保留。候选短名含凭据时，程序会生成安全短名，再将正文交给个人经验管理器。

会话没有记录仓库地址时，优先读取本地检出的 `origin`。没有 `origin` 时使用唯一的 Git 远端。存在多个其他远端时不推断仓库地址。未标明仓库、尚未归档且没有已知归属的本地草稿交给本检出对应的代码项目整理。已有明确归属的经验仍按代码项目隔离。新文件与其他项目重名时，程序为新文件添加稳定的项目后缀，保留原件。

批量整理时，Collector 在每个代码项目内按会话标识去重。同一会话有多个副本时只处理最新版本，不同代码项目中标识相同的会话分别处理。个人经验账本保留来源和整合进度。每个代码项目保留最近三次整合的临时工作区供排查，任务历史仍按任务类型分别保留最近 100 条。

程序在来源行标注会话证据的最新时间，使用 UTC。会话记录缺少证据时间时，改用明确标注的文件修改时间。整合时保留与引用对应的时间，已有经验只在知识或必要来源发生变化时修订。

成员管理本人目录，可新增、编辑、移动、删除 Markdown、Skill 及附件。程序按 PR 作者和全部路径判断是否自动合并。共享文件或其他成员目录的改动由仓库成员审阅合并。团队 Dreaming 可引用固定提交中的成员资料，发布时禁止改写成员目录。个人经验管理器在隔离工作区生成 Markdown 差异。成员重新预览一份开放投稿的改稿后，程序核对远端版本并更新原 PR。 成员与团队争议在项目 Issue 中讨论，授权后通过关联 PR 修订正文。

## 代码仓库与领域经验

在项目的 PROJECT.md 登记相关 GitHub 仓库。每行标记包含稳定的 GitHub 仓库 ID 和知识存放位置。`.` 表示项目根目录，多仓可以共用本项目的四类知识目录。例如：

```markdown
- [ARSI-Evaluator](https://github.com/ARSI-LAB/ARSI-Evaluator)
<!-- superwiki-project: github.com:1441603853 . -->
```

Dreaming 首次收录带有已核实仓库来源的知识时补充登记。成员 fork 默认归属源仓；团队独立维护的下游可登记自身 ID。代码仓库归属在 PROJECT.md 中登记。

## 阅读和自动化

同步得到所选项目的固定版本快照，入口是 `PROJECT.md`。引用使用 GitHub 上的实际文件路径，例如 `https://github.com/acme/team-wiki/blob/<commit>/storefront/workflow/退款处理.md`。提问、检索、活动和编辑都跟随当前项目。团队提问同时带有 `bounty` 和 `project:<标识>` 标签。裁决 Issue 和项目 PR 也标明项目。人工待办统一使用 `needs-human` 和 GitHub 负责人，详见[协作规则](issue-pr-workflow.md)。

例如同一人把本地检出从商城改绑到商家后台，执行 `superwiki project join acme/team-wiki --project-id merchant-console` 后，新的投稿进入 `merchant-console/members/alice/`。若需要同时使用两套知识，可以给两个本地检出分别绑定项目。修改根目录的 `format.md` 会影响此 Wiki 的所有项目。

Curator 按 Wiki 地址和项目标识保存任务开关、调度、锁、运行历史与 Dreaming 检查点。Dreaming 阅读根目录 `format.md` 和项目首页；旧项目如有 `curator/memory.md` 也会读取，整理当前项目的正式知识，并保留成员 inbox 原稿。商城和商家后台可以分别启用或停用任务。
