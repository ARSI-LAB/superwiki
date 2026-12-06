# 项目 Dreaming

维护者在当前 Wiki 项目的自动化页面设置 Dreaming。手动运行和定时运行共用该项目的整理手册、检查点和历史记录。同一个 Wiki 中的项目可以有各自的计划。

## 输入与输出

一次整理使用默认分支上的固定提交、当前项目的成员原稿、已有正式条目，以及带本项目标签的团队讨论。Agent 阅读全库 `format.md` 和 `<projectId>/curator/memory.md`。手动运行可复核原有材料，定时运行结合上次完成的位置检查变化。

例如商城成员 Mei 分享 `storefront/members/inbox/mei/refund-v2.md`。如果原稿验证了退款超时的重试条件，整理者可以更新 `storefront/skill/check-refund/SKILL.md`。如果还有经验证的客服恢复步骤，可更新 `storefront/workflow/恢复退款.md` 并引用同一原件。只适用于 Mei 本地环境的设置可进入 `storefront/members/mei/联调环境.md`。

发布前校验实际变更路径、Git 树和 Markdown 引用。正式知识可以增删、移动和合并。原始投稿、全库规范和整理手册由各自的维护入口修改。默认分支发生并发更新时，本轮报告冲突，下一轮从新提交重新整理。

## 运行

在已绑定的本地检出运行 `superwiki curator dream`。从其他目录运行时，同时提供 `--repo acme/team-wiki --project-id storefront`。桌面任务卡显示该项目的运行摘要。完整目录与创建、绑定、投稿示例见[团队 Wiki 格式](wiki-format.md)。
