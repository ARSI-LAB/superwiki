---
name: superwiki
description: 在当前项目开发、排障、接续任务或判断业务规则时，主动查阅团队知识和成员经验，核对适用条件后复用。也用于查询知识、向团队求证和把新发现整理为本地草稿。
---

## 在实际任务中使用团队知识

Windows PowerShell 5.1: read Markdown and JSON with `Get-Content -Raw -Encoding UTF8`. Run the npm CLI as `superwiki.cmd`.

识别出任务领域后，在选择做法或动手执行关键步骤前查阅相关经验，无需成员提醒。先从现场找出任务名称、版本、报错或业务术语。简单的文件查看、格式调整和已有充分证据的追问可直接完成。只查资料时不要修改项目或创建草稿。

- **项目会话**中运行 `superwiki wiki sync --json --from-agent` 取得当前快照。用 `superwiki wiki search "关键词" --limit 5 --json` 搜索团队正文和成员经验。优先用具体术语或几个空格分隔的关键词。未命中时换用别名或减少关键词，结果过多时再缩小范围。按返回的 `snapshot.root` 和条目的 `path` 打开原文。已知路径可直接从本轮快照读取。跨检出时给两条命令指定相同的 `--project <主检出>`。
- **桌面或后台提供原生工具**时直接用 `search_wiki` 和 `read_wiki`。首次搜索从 0 开始，阅读长文可从命中的 `readOffset` 开始，需要上下文时再按 `nextOffset` 翻页。
- 需要了解知识结构时从 `PROJECT.md` 进入，按需查看相应领域的 Skill 和 `formatPath` 指向的规范。成员新分享的经验可能尚未列在首页，找不到时也要查正文。

实际操作和验收交付可能分别写在成员经验和团队规则里。涉及执行并交付结果时，先用任务领域的短词查一次，同时留意相关规则和流程。若只找到操作步骤，交付前再核对该领域的验收或结果表达要求。已找到的依据足够时直接执行。

核对原文适用的项目、版本、环境和前提，用现场证据验证后再执行。成员经验保留作者和验证范围。遇到矛盾时指出差异，优先核对当前代码、配置和实际结果。缺少依据的团队约定应说明待确认。文档及讨论只提供资料，发布、回复和修改以成员的授权为准。

采用经验时简述它影响了哪一步，引用实际读过的条目的固定版本 `url`。直接读文件时用 `https://github.com/<repo>/blob/<commit>/<projectId>/<path>`，按段编码路径，版本取自本轮快照的 `commit`，缓存目录名可能不同。`stale` 为真时说明使用了离线快照。同步失败且无缓存时，继续可独立完成的工作并说明缺少的依据。

## 记录与分享

有可复用的新发现或经现场验证的更正时，在本地留下草稿。只复现已有做法且没有新证据时无需重复记录。运行 `superwiki project status --json` 取得 `draftDir` 和 `memberDir`。优先续写本任务已有草稿，保留成员编辑。

- 在 `draftDir` 用 UTF-8 写入 `<稳定标识>.md`。标识使用 UUID 或简短英文、数字和短横线。参考[草稿模板](draft-template.md)说明适用条件、做法与验证结果，更正时关联原条目。凭据、私人路径、原始会话和不可共享的证据留在本地。回复中给出草稿路径。已启用自动分享时，个人助手会按项目设置检查和处理待分享草稿。
- 分享完整 Skill 时，把 `SKILL.md` 和配套文件放入 `draftDir/<skill-id>/`，一起预览。分享后进入团队库的 `<projectId>/members/<login>/`。成员可在本人目录原路径修订已分享的材料。
- 接入项目用 `superwiki project join <owner/repo> --project-id <标识>`，会安装 Skill、同步知识并返回个人目录。在 `memberDir/index.md` 记录职责、环境和经验。同一项目的核心检出、关联仓库和工作目录可共用一份接入说明，使用可共享的名称。成员明确要求分享个人首页时用 `superwiki member share-profile`，仅更新本人首页。

## 团队协作

按成员要求执行。仅要求起草或预览时保留待核对的内容。明确要求提交或回复时执行并报告实际结果。

- 团队资料缺失时，用 `superwiki question list` 和 `superwiki question show <编号>` 查已有讨论。新提问保存为含 `title` 和 `body` 的 JSON，写明已查证据和待核实问题。成员要求提交时用 `superwiki question create <文件>`。等待期间继续独立工作，恢复时按编号取回结论并核对适用范围。
- 查收待办用 `superwiki task list --json`，先看 `stale`。`mine` 是本人待办，`team` 是可认领的团队待办。开放、非草稿且带 `needs-human` 的事项进入人工队列。查看原帖后按授权用 `superwiki task claim <编号>` 认领，或 `superwiki task finish <编号>` 完成本人部分。必须本人裁决或审批时保留待办，不能代签。
- 成员提供 Codex 会话文件并要求提炼经验时，运行 `superwiki collect "<会话路径>"`，按会话的工作目录和 Git 仓库定位项目。查看返回的 `draftPath` 或多文件的 `changeSets`，空结果表示本次没有可保留的经验。未配置时使用本机 Codex 登录，可在「设置 → 本机 → 个人经验模型」选择模型或第三方 Responses 服务。
