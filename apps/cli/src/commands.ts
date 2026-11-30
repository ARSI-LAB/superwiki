import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import * as core from '@superwiki/core';
import * as workers from '@superwiki/curator';

const string = { type: 'string' } as const;
const boolean = { type: 'boolean' } as const;
const options = {
  help: { ...boolean, short: 'h' },
  version: { ...boolean, short: 'v' },
  project: string,
  json: boolean,
  issue: string,
  revision: string,
  'body-file': string,
  'read-only': boolean,
  'update-cli': boolean,
  'auto-share': string,
  'sensitive-check': string,
  'review-enabled': string,
  frequency: string,
  time: string,
  'review-minutes': string,
  'bounty-enabled': string,
  'bounty-mode': string,
  'bounty-time': string,
  'poll-minutes': string,
  port: string,
  repo: string,
  once: boolean,
} as const;

export function parse(args: string[]) {
  return parseArgs({ args, options, allowPositionals: true });
}
type Values = ReturnType<typeof parse>['values'];
type Flag = keyof Values;
type Context = { project: string; values: Values; argument: string };
export interface Command {
  name: string;
  description: string;
  argument?: string;
  flags?: readonly Flag[];
  run: (context: Context) => Promise<unknown>;
}

export const flagHelp: Record<Flag, string> = {
  project: '<目录>  选择本地代码检出',
  json: '输出 JSON，错误写入 stderr',
  help: '显示帮助',
  version: '显示版本',
  'update-cli': '将旧版接入说明迁移到正式发行版并移除团队安装包',
  'read-only': '仅安装 Skill 并同步知识',
  issue: '<编号>',
  revision: '<讨论版本>',
  'body-file': '<回复正文文件>',
  'auto-share': 'on|off',
  'sensitive-check': 'on|off',
  'review-enabled': 'on|off',
  frequency: 'daily|interval',
  time: 'HH:MM',
  'review-minutes': '<分钟>',
  'bounty-enabled': 'on|off',
  'bounty-time': '<本机时间 HH:MM>',
  'bounty-mode': 'daily|poll|webhook（Webhook 密钥从 SUPERWIKI_MEMBER_WEBHOOK_SECRET 读取）',
  'poll-minutes': '<分钟>',
  port: '<监听端口>',
  repo: '<owner/repo>  默认使用项目绑定',
  once: '仅执行一轮',
};
const settings = [
  'auto-share',
  'sensitive-check',
  'review-enabled',
  'frequency',
  'time',
  'review-minutes',
  'bounty-enabled',
  'bounty-mode',
  'bounty-time',
  'poll-minutes',
  'port',
] as const;
function toggle(value: string | undefined, flag: string) {
  if (value === undefined) return;
  if (value === 'on' || value === 'off') return value === 'on';
  throw Error(flag + ' 请选择 on 或 off。');
}
function configure({ project, values }: Context, enabled?: boolean) {
  return workers.configureMember(project, enabled, {
    autoShare: toggle(values['auto-share'], '--auto-share'),
    sensitiveCheck: toggle(values['sensitive-check'], '--sensitive-check'),
    reviewEnabled: toggle(values['review-enabled'], '--review-enabled'),
    bountyEnabled: toggle(values['bounty-enabled'], '--bounty-enabled'),
    frequency: values.frequency as 'daily' | 'interval' | undefined,
    time: values.time,
    bountyTime: values['bounty-time'],
    bountyMode: values['bounty-mode'] as 'daily' | 'poll' | 'webhook' | undefined,
    reviewMinutes: values['review-minutes'] === undefined ? undefined : Number(values['review-minutes']),
    pollMinutes: values['poll-minutes'] === undefined ? undefined : Number(values['poll-minutes']),
    port: values.port === undefined ? undefined : Number(values.port),
    secret: values['bounty-mode'] === 'webhook' ? process.env.SUPERWIKI_MEMBER_WEBHOOK_SECRET : undefined,
  });
}
async function repo({ project, values }: Context) {
  return values.repo || (await core.binding(project)).repo;
}
export const commands: Command[] = [
  {
    name: 'review-skill enable',
    description: '为当前团队启用自我改进检视Skill',
    run: ({ project }) => workers.configureReviewSkill(project, true),
  },
  {
    name: 'review-skill disable',
    description: '关闭自我改进检视Skill',
    run: ({ project }) => workers.configureReviewSkill(project, false),
  },
  {
    name: 'review-skill sources',
    description: '列出可用于检视 Skill 的 Wiki 条目',
    run: ({ project }) => workers.reviewSkillSources(project),
  },
  {
    name: 'review-skill generate',
    description: '结合 Wiki 条目与历史代码 PR 生成候选，评测通过后向项目主仓提 PR',
    run: ({ project }) => workers.generateReviewSkill(project),
  },
  {
    name: 'review-skill status',
    description: '查看评测进度、候选变更和发布正文',
    run: ({ project }) => workers.reviewSkillStatus(project),
  },
  {
    name: 'review-skill publish',
    argument: '<候选编号>',
    description: '重试向项目主仓提交已通过评测的候选',
    run: ({ project, argument }) => workers.publishReviewSkill(project, argument),
  },
  {
    name: 'project join',
    argument: '<owner/repo>',
    flags: ['read-only'],
    description: '接入团队 Wiki，安装 Skill 并同步',
    run: ({ project, argument, values }) => core.join(project, argument, values['read-only']),
  },
  {
    name: 'project status',
    description: '查看当前检出、成员和知识快照',
    run: ({ project }) => core.getProject(project),
  },
  {
    name: 'wiki init',
    argument: '<owner/repo>',
    flags: ['update-cli'],
    description: '初始化团队仓库或迁移旧版接入说明',
    run: ({ argument, values }) => core.init(argument, values['update-cli']),
  },
  { name: 'wiki sync', description: '同步正式知识快照', run: ({ project }) => core.sync(project) },
  {
    name: 'wiki search',
    argument: '<关键词>',
    description: '搜索正式知识并返回固定版本链接',
    async run({ project, argument }) {
      const { snapshot, entries } = await core.listKnowledge(project, argument.trim());
      return {
        snapshot,
        entries: entries.map(({ path, title }) => ({
          path,
          title,
          url: `https://github.com/${snapshot.repo}/blob/${snapshot.commit}/wiki/${path.split('/').map(encodeURIComponent).join('/')}`,
        })),
      };
    },
  },
  {
    name: 'draft list',
    description: '列出待分享的 Markdown 和 Skill',
    async run({ project }) {
      return { drafts: (await core.listDrafts(project)).map(({ id, title, file }) => ({ id, title, file })) };
    },
  },
  {
    name: 'draft preview',
    argument: '<文件或目录>',
    description: '预览目标仓库和分享内容',
    run: ({ project, argument }) => core.previewForPublish(project, argument),
  },
  {
    name: 'draft publish',
    argument: '<文件或目录>',
    description: '将已确认的预览版本提交为 PR',
    run: ({ project, argument }) => core.publish(project, argument),
  },
  {
    name: 'member activity',
    description: '查看个人分享和团队问题动态',
    run: ({ project }) => core.listActivity(project),
  },
  {
    name: 'member share-profile',
    description: '创建分享个人首页的 PR',
    run: ({ project }) => core.shareProfile(project),
  },
  { name: 'question list', description: '查看团队问题', run: ({ project }) => core.listBounties(project) },
  {
    name: 'question show',
    argument: '<编号>',
    description: '查看问题正文、最近回复和处理状态',
    run: ({ project, argument }) => core.getBounty(project, Number(argument)),
  },
  {
    name: 'question create',
    argument: '<JSON 文件>',
    description: '确认将文件中的 title 和自由格式的 body 发布为团队 Issue',
    async run({ project, argument }) {
      const draft = JSON.parse(await readFile(argument, 'utf8'));
      return { url: await core.createBounty(project, draft) };
    },
  },
  {
    name: 'assistant status',
    description: '查看个人助手状态和待确认回复',
    run: ({ project }) => workers.memberStatus(project),
  },
  {
    name: 'assistant enable',
    flags: settings,
    description: '开启个人助手',
    run: (ctx) => configure(ctx, true),
  },
  {
    name: 'assistant disable',
    flags: settings,
    description: '关闭个人助手',
    run: (ctx) => configure(ctx, false),
  },
  {
    name: 'assistant configure',
    flags: settings,
    description: '配置经验整理和提问跟进',
    run: (ctx) => configure(ctx),
  },
  ...(['review', 'scan'] as const).map((task) => ({
    name: 'assistant ' + task,
    description: task === 'review' ? '立即整理经验' : '检查分派给我的问题',
    async run({ project }: Context) {
      await workers.requestMemberTask(project, task);
      return { queued: task };
    },
  })),
  {
    name: 'assistant reply',
    flags: ['issue', 'revision', 'body-file'],
    description: '按预览的讨论版本确认回复原 Issue',
    async run({ project, values }) {
      if (!values.issue || !values.revision || !values['body-file'])
        throw Error('请用 status 预览后指定 --issue、--revision 和 --body-file。');
      const number = Number(values.issue);
      await workers.memberReply(
        project,
        number,
        values.revision,
        await readFile(values['body-file'], 'utf8'),
        'send',
      );
      return { replied: number };
    },
  },
  {
    name: 'curator dream',
    flags: ['repo'],
    description: '运行一次 Dreaming，整理默认分支的知识库并查看运行结果',
    async run(ctx) {
      const repository = await repo(ctx);
      const status = await workers.runCurator(repository, { once: true, kind: 'dreaming' });
      if (status.running) return { repo: repository, requested: 'dreaming' };
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
  },
  {
    name: 'curator run',
    flags: ['repo', 'once'],
    description: '启动团队助手，或单次处理',
    async run(ctx) {
      const repository = await repo(ctx);
      if (!ctx.values.once) return workers.startCurator(repository);
      const status = await workers.runCurator(repository, { once: true });
      if (status.lastError) throw Error(status.lastError);
      return status;
    },
  },
  {
    name: 'curator status',
    flags: ['repo'],
    description: '查看团队助手运行状态',
    run: async (ctx) => workers.curatorStatus(await repo(ctx)),
  },
  ...(['scan', 'stop'] as const).map((action) => ({
    name: 'curator ' + action,
    flags: ['repo'] as const,
    description: action === 'scan' ? '请求常驻进程补扫' : '请求常驻进程停止',
    async run(ctx: Context) {
      const repository = await repo(ctx);
      await workers.controlCurator(repository, action);
      return { repo: repository, requested: action };
    },
  })),
];
