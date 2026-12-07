# Lin 的 ARSI 项目接入记录

项目是 ARSI，共享记忆位于 `ARSI-LAB/ARSI-Wiki`。以下为成员示例配置。核心仓是日常 Wiki 操作入口，其他位置列出我在同一项目中工作的上下文。

| Git 仓或文件夹 | 类型 | 在这个项目中做什么 |
| --- | --- | --- |
| `ember-rsi/` | Git 仓；主要接入点 | 开始 Codex 会话、同步 Wiki、提交经验 |
| `ember-evaluator/` | 关联 Git 仓 | 核对评测任务和结果口径 |
| `infra-agent/` | 关联 Git 仓 | 核对推理服务装配与调优条件 |
| `run-notes/` | 普通文件夹（示例） | 整理本次实验记录 |

例如在 `infra-agent/` 排查时发现吞吐对比的输入条件不同，先看[已有评测经验](../../../repos/evaluator/inference/compare-runs.md)。这个工作目录也属于 Lin 的 ARSI 项目，补证可以指回同一条正文。
