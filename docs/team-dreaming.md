# 团队 Wiki 结构与线上 Dreaming 设计

一个项目共用一个团队 Wiki Git 仓。手动或定时触发后，Curator 工作器固定 Git 快照、读取 `wiki/project/format.md` 并列出待办。有材料或求证回复时，工作器直接启动 Codex 编辑会话，加载 `superwiki-dreaming` Skill。该会话完成选材、查证、写稿和更新索引；工作器负责 Git 发布、Issue 投递和进度记录。

## 默认目录

下面是有内容后的书店 Wiki。每登记一个真实代码仓，默认使用四类目录，有条目时再创建。`repos/index.md` 登记仓库简称、Git 地址、职责和阅读入口。

```text
wiki/
├── index.md                                 # 项目简介，链接共同规则、代码仓和成员
├── project/
│   ├── index.md                             # 跨仓规则与共同流程的导航
│   ├── format.md                            # 用户维护，Curator 每轮首先读取
│   └── release-policy.md                    # 前后端共同遵守的发布规则
├── repos/
│   ├── index.md
│   ├── bookstore-web/
│   │   ├── rule/accessibility.md            # 此仓必须遵守的无障碍约定
│   │   ├── workflow/release-preview.md      # 怎样发布并验证预览环境
│   │   ├── skill/fc-check-refund-ui/
│   │   │   └── SKILL.md                     # 解读订单页退款状态，链接后端重试策略
│   │   └── memory/preview-cache.md          # 曾遇到的预览缓存问题及适用版本
│   └── bookstore-api/
│       ├── rule/api-compatibility.md
│       ├── workflow/recover-refund.md       # 值班人员如何恢复退款
│       ├── skill/fc-check-refund/
│       │   ├── SKILL.md                     # 如何检查退款，何时查阅重试策略
│       │   ├── references/retry-policy.md    # 不同 API 版本的退款重试条件及出处
│       │   └── scripts/check.sh              # 与入口一同分发
│       └── memory/gateway-upgrade.md        # 为什么曾推迟网关升级
└── members/
    ├── index.md
    ├── lin/
    │   ├── index.md                         # 小林的职责及个人经验导航
    │   ├── environment.md                   # 整理后的小林工作环境
    │   ├── preview-debugging.md             # 仅适用于小林环境的排查经验
    │   └── inbox/bookstore-workspace.md      # 小林分享的原件，可作为多页的来源
    └── mei/inbox/refund-v2.md                # 小梅分享的退款 v2 发布记录
```

### 同一份材料可以写到哪里

先看结论适用于谁，再看读者用它做什么。每个结论保留一份正文，其他入口链接过去。

| 材料里的结论 | 默认落点 | 如何判断 |
| --- | --- | --- |
| 两仓发版都要通过同一项检查 | `project/` | 项目共同约定。只有前端需要执行的规则归前端 `rule/`。 |
| API 合并前必须通过兼容性检查 | `repos/<repo>/rule/` | 经团队确认的工程约束。个人建议保留作者和适用范围，待确认后再提升为规则。 |
| 值班人员可以按三步恢复退款 | `repos/<repo>/workflow/` | 有执行者、步骤和完成条件。 |
| 已有可复用的退款检查 Skill 和配套脚本 | `repos/<repo>/skill/<name>/` | 保留 `SKILL.md`、被引用的附件及执行权限，作为一项投稿处理。供值班人员照做的操作步骤归入 workflow。 |
| 旧网关曾导致升级延后 | `repos/<repo>/memory/` | 项目经历、决策背景或有条件的排障观察。 |
| 退款超时后系统自动重试一次 | `repos/<repo>/skill/fc-check-refund/` | 检查退款时会用到的领域经验。简短判断写进入口 `SKILL.md`；多版本策略放在入口链接的 `references/retry-policy.md`。值班流程和前端 Skill 引用同一份策略。 |
| 小林本机的检出位置与联调方式 | `members/lin/<主题>.md` | 结论依赖特定成员或其环境。后续有团队证据时可提炼公共做法，并从成员页链接。 |

### 用户怎样修改格式

`wiki/project/format.md` 是固定入口。建库模板提供可直接编辑的 Markdown。用户可以调整仓内分类、命名、页面字段、跨仓归属和索引写法。首页链接格式文件；`curator/memory.md` 可记录团队审定的编辑经验，目录与模板约定统一写在格式文件。Dreaming 只读该文件和成员 inbox。一个默认格式文件可以这样写：

```markdown
# 本库整理规范

- 项目共同约定放 project/。仓库条目归入负责该结论的代码仓。
- 仓内按 rule、workflow、skill、memory 归档。
- 领域经验归入使用它的 Skill，优先更新已有 Skill。首次收录某项任务的领域经验时，建立对应的 SKILL.md，写明适用场景并引用原件。较长资料放在同目录的 references/，从 SKILL.md 链入。
- 成员自己的环境与经验写到 members/<login>/，保留 inbox 原件。
- 正式知识页用标题、适用范围、结论和来源。步骤、版本差异、局限按材料补充。
- 查到同一主题先更新旧页；其他入口使用相对链接。重要结论链接到原件的固定 Git 版本。
```

例如团队将 `workflow/` 改为 `runbooks/`，新格式合并后，下一次触发按新位置收录新流程。已有主题仍须匹配；规范明确要求迁移时，移动正文并同时更新站内引用。格式修订本身不会使所有历史投稿重新变成新增材料。上游的实体、概念、方法、对比、分析、摘要可用于选择正文写法，团队可在格式文件中启用 `type` 字段。

## 一次线上 Dreaming

调度沿用[现有工作器](../packages/curator/src/curator-worker.ts)，触发条件由代码判断。执行方式参考 VikingBot 默认的 `simple`：编译服务收到任务后直接创建一个 Agent 循环，传入来源和 Skill。SuperWiki 把可在同一会话内完成的一批材料作为一个编辑任务；通常一次触发只有一批，超出单会话预算时由工作器顺序开下一批。[VikingBot 模式定义](https://github.com/volcengine/OpenViking/blob/daf1ecc633e40c94645b328e3440954eec59e0c5/bot/vikingbot/config/schema.py#L436-L446) · [编译执行入口](https://github.com/volcengine/OpenViking/blob/daf1ecc633e40c94645b328e3440954eec59e0c5/bot/vikingbot/compile/service.py#L805-L843)

| 步骤 | 执行者 | 行为与输出 |
| --- | --- | --- |
| 1. 固定输入 | Curator 代码 | 手动或定时触发，固定团队 Wiki 默认分支提交。首先读取该提交的 `wiki/project/format.md`，本轮所有批次使用这一版。格式文件缺失时报告具体路径，保留全部待办。 |
| 2. 枚举全部投稿 | Curator 代码 | 首次列出所有成员 inbox；后续对比上次已处理的源快照，递归枚举新增文件、更新的来源版本及待续办项目，并接入有新回复的求证 Issue。Skill 目录作为整体。触发后到达的投稿归入下一轮。 |
| 3. 查旧页、整理新证据 | 编辑 Agent + Skill | 每批一个编辑会话。先看本库格式，再读本批材料，按需在同一只读快照检索其他成员的证据、旧页和索引。遇到领域经验，先查找对应任务的 Skill，读入口和相关配套资料，再按主题合并。保留人工裁定。同一来源可以产出多页，多份材料也可以只更新一页。Agent 返回逐来源处理结果、页面与索引修改、证据定位和求证问题。 |
| 4. 发布或求证 | Curator 代码 | 检查写入范围、站内链接、来源提交与行段、Skill 附件，以及每项输入是否有处理结果。将有依据的正文与索引一起提交。根据稳定的问题标识创建或复用求证 Issue；把来源、涉及页面、分歧与所缺信息写清楚。 |
| 5. 完成本轮 | Curator 代码 | 大批量材料在同一次触发中连续分批处理；后批可读前批已发布的页面。每项标记为已收录、已有覆盖、注明原因跳过，或等待指定 Issue。还有未读材料就继续，失败则保留剩余队列。所有项均有去向后才推进本轮来源进度。 |

**求证闭环。** 不同版本给出不同操作，可以在同页分别写明生效条件。若两份材料对同一版本给出冲突结论，保留已确认正文，发 Issue 询问具体条件；其他无争议材料照常发布。成员回复后，即使没有新投稿，也把该问题关联的来源、回复和旧页交给编辑 Agent 复核。证据充分后更新正文、引用和 Issue 处理状态；仍缺证据就沿用原 Issue。

**重跑与并发。** 以来源路径和内容版本记录去向、涉及页面和 Issue。保存待发布改动和待投递问题后再执行外部操作。重启时核对已发布提交与已有 Issue，避免重复。发布前若默认分支已前进，从新提交重读格式与受影响条目，重新校验改动。Agent 通过现有 Codex CLI 使用模型，Curator 负责 Git、GitHub 和进度。

## Skill 如何适配 OpenViking

`superwiki-dreaming` 以上游 `llm-wiki/SKILL.md` 为底稿。沿用其编辑顺序：先读索引、按含义匹配已有主题、读完整旧页和证据、合并互补材料、区分版本与冲突、更新正文和索引。将涉及落盘位置、来源标识和冲突处置的段落替换为下列团队约定。[OpenViking 原始 Skill](https://github.com/volcengine/OpenViking/blob/daf1ecc633e40c94645b328e3440954eec59e0c5/openviking/system_assets/compile/example-skills/llm-wiki/SKILL.md)

| 从上游沿用 | 在 SuperWiki 中的适配 |
| --- | --- |
| 查目录和别名、读完整旧页、按主题增量合并 | 先读用户的格式文件，在团队 Wiki 查找唯一正文。路径、页型和页面字段以该文件为准。 |
| 保留出处、适用条件、版本差异和人工裁定 | 引用成员 inbox 固定提交与行段，已裁定问题可附 Issue 回复链接。 |
| 编辑正文并维护索引，识别尚未解决的冲突 | Agent 返回修改与求证请求；Curator 校验、写 Git、操作 Issue。完整 Skill 投稿按目录交付。 |

上游通过配套写页脚本保存页面；本设计由编辑会话交回修改清单，工作器发布到团队 Git 仓。整理用的 Skill 随 SuperWiki 分发，仓内 `skill/` 收录项目成员使用的业务 Skill。

## 一份投稿的结果与验收

假设 Mei 的 `refund-v2.md` 说明“API v2 超时自动重试一次，再次失败转客服”。Agent 更新 `wiki/repos/bookstore-api/skill/fc-check-refund/references/retry-policy.md`，将 v1 的手工重试保留在历史版本中，从该 Skill 的 `SKILL.md` 链入策略页，前端退款 Skill 也引用同一页。若材料还给出了经验证的客服恢复步骤，再补充 `workflow/recover-refund.md`。正式页节选如下；示意链接中的占位值在发布时替换为实际值。

```markdown
# 退款超时后的重试策略

bookstore-api v2 遇到网关超时后自动重试一次。再次失败时转客服处理。[v2 发布记录][v2]

[v2]: https://github.com/TEAM/WIKI/blob/SHA/wiki/members/mei/inbox/refund-v2.md#L8-L11
```

验收以四个结果为准：

1. 首次建库时，两个成员对退款重试的材料归入同一个退款 Skill，从入口可找到策略及两个 inbox 原件。个人环境信息进入成员页。
2. 单次触发包含多批材料及一个带脚本的 Skill 时，所有材料均有处理结果，Skill 可完整读取。中断再跑可接续，重复触发不会重复建页或发 Issue。
3. 用户改格式后，新的页面落点符合新版规范；若触发迁移，旧页的站内链接同步更新。
4. 一项冲突等待求证时，其他条目仍能发布；只有 Issue 新回复也能触发复核，确认后更新原页。

实现入口见[建库格式文件](../assets/wiki-template/wiki/project/format.md)、[整理 Skill](../assets/curator/superwiki-dreaming/SKILL.md)和[Dreaming 工作器](../packages/curator/src/dreaming.ts)。真实 Codex 回归覆盖单会话长文补读、自定义目录、增量更正、冲突求证与分发 CLI，运行方式见[开发与验证](development.md)。
