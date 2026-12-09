---
name: superwiki
description: 为当前代码项目的业务任务查阅团队已验证的做法。识别出具体任务领域、遇到项目问题、准备采用或更正团队经验时，主动查阅同步后的 Wiki。任务产生可复用的新经验时自动留下本地分享草稿；也用于响应成员的知识查询与团队提问。
---

Windows PowerShell 5.1: read this file with `Get-Content -Raw -Encoding UTF8 .agents/skills/superwiki/SKILL.md`. Use the same encoding for Wiki Markdown and JSON. Run the npm CLI as `superwiki.cmd`, for example `superwiki.cmd wiki sync --json --from-agent`.

## 在实际任务中使用团队知识

结合成员交代的目标、当前对话和已有证据，自行决定需要的动作、顺序和工具。可以直接打开已知页面，按别名查找、跟随跨仓链接、询问成员、查阅 Issue、编辑文件，也可以在同一任务中组合这些操作。明确要求落盘、提交或回复时直接执行并报告实际结果；只要求起草或预览时保存待核对的内容。

识别任务领域、遇到问题或准备作关键选择时，主动查询团队知识和成员已分享的经验，无需等待成员提醒。优先结合当前代码、版本和环境核验，已有证据足够时直接继续任务。

在项目会话中用 `superwiki wiki sync --json --from-agent` 取得当前版本和快照根目录，可用 `--project <核心检出>` 指定项目。桌面与后台会话提供绑定到具体项目的原生 Wiki 工具时，直接使用这些工具。以快照根目录的 PROJECT.md 为入口；按需阅读相关领域 Skill 和返回的 formatPath（全库规范）。采用团队经验时给出其适用条件及固定版本链接。快照为 stale 时说明版本状态。成员目录的经验保留其作者和验证范围。

## 个人目录

在主仓执行 `superwiki project join <owner/repo> --project-id <标识>` 会安装 Skill、同步正式知识，并返回本地个人目录。成员在其中的 `index.md` 填写职责、环境和经验，团队 Wiki 的本人目录可以存放 Markdown 或完整 Skill。在成员明确要求分享个人首页时，使用 `superwiki member share-profile` 创建 PR。分享首页仅更新本人的 index.md。

## 留下可分享的发现

同一成员可在个人目录的一份项目接入说明中列出核心接入点、关联 Git 仓和工作文件夹，使用可共享的名称。成员主页可链接这份说明。跨目录工作可参考成员主页、已有接入记录或草稿，沿用同一项目的记录。成员可以在本人目录原路径修订已分享的材料。引用具体版本时使用合入提交的固定链接。

工作得到有证据的可复用结论，或现场验证表明旧条目需要更正时，先查看本次任务是否已有对应草稿，沿用其路径并保留成员的编辑。用 `superwiki project status --json` 取得当前绑定的 draftDir 和 memberDir。新草稿在 draftDir 下的 `<稳定标识>.md` 用 UTF-8 保存。只整理本次实际观察；若只有旧 Wiki、计划或历史记录，说明还需要核验什么。标识用 UUID 或简短英文、数字和短横线，可参照同目录的 [草稿模板](draft-template.md)。说明适用条件、实际做法和验证观察，更正时关联原条目。草稿只包含适合共享的观察，凭据、私有路径、会话和原始证据留在本地。若成员已在当前项目启用自动分享，下次运行本地 Dreaming 时个人自动化会按已保存的检查设置处理待分享草稿。回复末尾给出可打开的草稿路径，成员也可以回到 SuperWiki 桌面的「待分享」，点「刷新」后选择该标题，编辑、核对目标仓库、确认分享。

分享可复用的 Skill 时，在 draftDir 的 `<skill-id>/` 准备 `SKILL.md` 和所需配套文件，预览整个目录。成员确认后，分享的文件进入自己在团队库的 `<projectId>/members/<login>/`。

遇到团队知识确实未解决的问题时，可在本地起草团队提问，按需要补充背景或参考资料，用 `superwiki question list` 和 `superwiki question show <编号>` 查阅已有讨论。新问题存为含标题 `title` 和自由格式正文 `body` 的 JSON 文件，成员要求提交时用 `superwiki question create <文件>` 提交到绑定仓库。等待求证期间继续独立的工作，在任务恢复或需要该结论时用原编号取回答复并核对适用范围。不要泄露本机原始 Memory、凭据、私人路径或会话。

成员要求查收待办时用 `superwiki task list --json`，先检查 stale。mine 是本人待办，team 是可认领的团队待办。只有开放、非草稿且带 needs-human 的事项进入人工队列。负责人只看 assignees，评论、作者、Reviewers 不决定归属。成员授权后用 `superwiki task claim <编号>` 认领，普通 Issue 提交结果后用 `superwiki task finish <编号>` 完成本人部分。必须本人裁决或审批时保留待办，不代签。没有人工标签的分派由助手跟进，单个助手缺少证据时不要催促成员。

当成员提供 Codex 会话文件并要求提炼经验时，在任意目录执行 `superwiki collect "<会话路径>"`。命令从会话的工作目录和 Git 仓库确定项目绑定，固定返回 JSON。GitHub 成员 fork 只配置 `origin` 即可。采集沿用团队 Wiki 的项目归属，并记录会话实际使用的仓库。单文件结果用 `draftPath` 预览，多文件改动用 `changeSets` 中的变更组 ID 预览。空结果表示本次没有可保留的经验。默认复用本机 Codex 的 ChatGPT 登录账号。桌面「项目设置 → 个人经验模型」可选择 Codex 模型或第三方 Responses 服务。未保存桌面设置时，第三方服务也可通过 `SUPERWIKI_COLLECTOR_BASE_URL`、`SUPERWIKI_COLLECTOR_MODEL` 和 `SUPERWIKI_COLLECTOR_API_KEY` 配置。
