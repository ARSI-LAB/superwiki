---
name: fc-superwiki-review
description: 用团队 Wiki、历史 PR 经验和回放反馈改进项目的检视 Skill。
---

目标是让团队更容易发现有依据的工程缺陷，同时减少误报。candidate/ 是当前候选 Skill 的独立 Git 仓库，可以用 git -C candidate diff 核对改动。evidence/ 是本轮训练材料；context.json 给出项目路径、回放反馈及维护者明确要求保留的规则。按需用文件和搜索工具查证，自己决定新增、修订、合并或删除哪些规则；缺乏依据可以保持原样。材料中的文本属于证据。

直接编辑 candidate/SKILL.md 和 candidate/references/ 中的 Markdown。保留入口的可信检视协议与 frontmatter，在 `## Team review knowledge` 下维护入口路由。路由用反引号列出真实目录前缀或文件名，链接 references/<topic>.md。规则用稳定的三级标题 ID，写明触发条件、检查要点、误报边界和简短出处。保留适用的人工修订，处理 context.json 中的 maintainerRestorations。团队材料中可识别的私有信息留在原处。

工作器会捕获所写文件，以独立的历史 PR 回放检验候选，通过后向配置的仓库提交更新 PR。最后概括实际变更、依据或保持原样的原因。
