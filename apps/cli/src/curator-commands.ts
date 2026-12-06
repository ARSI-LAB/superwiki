import * as core from '@superwiki/core';
import * as workers from '@superwiki/curator';
import { defineCommand, type Context } from './command.js';

async function repo({ project, values }: Context) {
  if (!values.repo && values['project-id']) throw Error('显式选择项目时请同时提供 --repo 和 --project-id。');
  return values.repo
    ? { repo: core.repoSlug(values.repo), projectId: core.projectId(values['project-id']) }
    : await core.binding(project);
}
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
    flags: ['repo', 'project-id'],
    description: '调查已归档的个人经验争议，按授权人的回复更新裁决 PR',
    async run(ctx) {
      const target = await repo(ctx);
      return { conflicts: await workers.reviewExperienceConflicts(target.repo, target) };
    },
    format: (r) => r.conflicts.map((c) => c.status + '  ' + c.url).join('\n') || '没有已分享的争议。',
  }),
  defineCommand({
    name: 'curator dream',
    flags: ['repo', 'project-id'],
    description: '运行一次 Dreaming，整理默认分支的知识库并查看运行结果',
    async run(ctx) {
      const { repo: repository, projectId } = await repo(ctx);
      const status = await workers.runCurator(repository, { projectId, once: true, kind: 'dreaming' });
      if (status.running) return { repo: repository, projectId, requested: 'dreaming' };
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
    format: formatCurator,
  }),
  defineCommand({
    name: 'curator run',
    flags: ['repo', 'project-id', 'once'],
    description: '启动团队自动化，或单次处理',
    async run(ctx) {
      const { repo: repository, projectId } = await repo(ctx);
      if (!ctx.values.once) return workers.startCurator(repository, { projectId });
      const status = await workers.runCurator(repository, { projectId, once: true });
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
    format: formatCurator,
  }),
  defineCommand({
    name: 'curator status',
    flags: ['repo', 'project-id'],
    description: '查看团队自动化运行状态',
    run: async (ctx) => repo(ctx).then((p) => workers.curatorStatus(p.repo, p)),
    format: formatCurator,
  }),
  ...(['scan', 'stop'] as const).map((action) =>
    defineCommand({
      name: 'curator ' + action,
      flags: ['repo', 'project-id'],
      format: formatCurator,
      description: action === 'scan' ? '请求常驻进程补扫' : '请求常驻进程停止',
      async run(ctx: Context) {
        const { repo: repository, projectId } = await repo(ctx);
        await workers.controlCurator(repository, action, { projectId });
        return { repo: repository, projectId, requested: action };
      },
    }),
  ),
];
