import * as core from '@superwiki/core';
import * as workers from '@superwiki/curator';
import { defineCommand, type Context } from './command.js';

function formatCurator(
  result: workers.CuratorStatus | { repo: string; projectId: string; requested: string },
) {
  if ('requested' in result)
    return `已请求本机 Curator ${result.requested === 'stop' ? '停止' : result.requested === 'dreaming' ? '整理 Wiki' : '补扫'} · ${result.repo} / ${result.projectId}`;
  return [
    `Curator · ${result.repo} / ${result.projectId}`,
    result.running ? `运行中 · PID ${result.pid}` : '本轮已结束或进程未启动',
    result.dreaming?.summary,
    result.lastError,
    result.logFile,
  ]
    .filter(Boolean)
    .join('\n');
}
export const curatorCommands = [
  defineCommand({
    name: 'curator conflicts',
    description: '处理项目争议 Issue，按授权决定提交正文修订 PR',
    async run(ctx) {
      const target = await core.binding(ctx.project);
      const conflicts = await workers.reviewExperienceConflicts(target.repo, target);
      if (conflicts.some((c) => c.status === 'failed')) process.exitCode = 1;
      return { conflicts };
    },
    format: (r) =>
      r.conflicts.map((c) => [c.status, c.url, c.error].filter(Boolean).join('  ')).join('\n') ||
      '没有已分享的争议。',
  }),
  defineCommand({
    name: 'curator dream',
    description: '运行一次 Dreaming，整理默认分支的知识库并查看运行结果',
    async run(ctx) {
      const { repo: repository, projectId } = await core.binding(ctx.project);
      const status = await workers.runCurator(repository, { projectId, once: true, kind: 'dreaming' });
      if (status.running) return { repo: repository, projectId, requested: 'dreaming' };
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
    format: formatCurator,
  }),
  defineCommand({
    name: 'curator run',
    flags: ['once'],
    description: '启动团队自动化，或单次处理',
    async run(ctx) {
      const { repo: repository, projectId } = await core.binding(ctx.project);
      if (!ctx.values.once) return workers.startCurator(repository, { projectId });
      const status = await workers.runCurator(repository, { projectId, once: true });
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
    format: formatCurator,
  }),
  defineCommand({
    name: 'curator status',
    description: '查看团队自动化运行状态',
    run: async (ctx) => core.binding(ctx.project).then((p) => workers.curatorStatus(p.repo, p)),
    format: formatCurator,
  }),
  ...(['scan', 'stop'] as const).map((action) =>
    defineCommand({
      name: 'curator ' + action,
      format: formatCurator,
      description: action === 'scan' ? '请求常驻进程补扫' : '请求常驻进程停止',
      async run(ctx: Context) {
        const { repo: repository, projectId } = await core.binding(ctx.project);
        await workers.controlCurator(repository, action, { projectId });
        return { repo: repository, projectId, requested: action };
      },
    }),
  ),
];
