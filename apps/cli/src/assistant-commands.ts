import { consolidateProject } from '@superwiki/collector';
import { readFile } from 'node:fs/promises';
import * as core from '@superwiki/core';
import * as workers from '@superwiki/curator';
import { defineCommand, type Context } from './command.js';

const settings = [
  'auto-reply',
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
function choice<const T extends string>(flag: string, value: string | undefined, choices: readonly T[]) {
  if (value === undefined) return;
  const selected = choices.find((option) => option === value);
  if (!selected)
    throw new core.SuperWikiError('INVALID_ARGUMENT', flag + ' 请选择 ' + choices.join(' 或 ') + '。');
  return selected;
}

function toggle(value: string | undefined, flag: string) {
  const selected = choice(flag, value, ['on', 'off']);
  return selected === undefined ? undefined : selected === 'on';
}
function configure({ project, values }: Context, enabled?: boolean) {
  return workers.configureMember(project, enabled, {
    autoReply: toggle(values['auto-reply'], '--auto-reply'),
    autoShare: toggle(values['auto-share'], '--auto-share'),
    sensitiveCheck: toggle(values['sensitive-check'], '--sensitive-check'),
    reviewEnabled: toggle(values['review-enabled'], '--review-enabled'),
    bountyEnabled: toggle(values['bounty-enabled'], '--bounty-enabled'),
    frequency: choice('--frequency', values.frequency, ['daily', 'interval']),
    time: values.time,
    bountyTime: values['bounty-time'],
    bountyMode: choice('--bounty-mode', values['bounty-mode'], ['daily', 'poll', 'webhook']),
    reviewMinutes: values['review-minutes'] === undefined ? undefined : Number(values['review-minutes']),
    pollMinutes: values['poll-minutes'] === undefined ? undefined : Number(values['poll-minutes']),
    port: values.port === undefined ? undefined : Number(values.port),
    secret: values['bounty-mode'] === 'webhook' ? process.env.SUPERWIKI_MEMBER_WEBHOOK_SECRET : undefined,
  });
}
export const assistantCommands = [
  defineCommand({
    name: 'assistant consolidate',
    description: '按当前来源重新整理本人的项目经验',
    run: ({ project }) => consolidateProject(project),
  }),
  defineCommand({
    name: 'assistant source',
    argument: '<线程ID>',
    flags: ['withdraw', 'restore'],
    description: '撤回或恢复会话经验来源',
    run: ({ project, argument, values }) => {
      if (!!values.withdraw === !!values.restore) throw Error('请选择 --withdraw 或 --restore。');
      return consolidateProject(project, argument, !!values.withdraw);
    },
  }),
  defineCommand({
    name: 'assistant status',
    description: '查看个人自动化状态和待确认回复',
    run: ({ project }) => workers.memberStatus(project),
  }),
  defineCommand({
    name: 'assistant enable',
    flags: settings,
    description: '开启个人自动化',
    run: (ctx) => configure(ctx, true),
  }),
  defineCommand({
    name: 'assistant disable',
    flags: settings,
    description: '关闭个人自动化',
    run: (ctx) => configure(ctx, false),
  }),
  defineCommand({
    name: 'assistant configure',
    flags: settings,
    description: '配置本地整理和提问跟进',
    run: (ctx) => configure(ctx),
  }),
  ...(
    [
      ['review', 'assistant review', '从项目新增或续写的 Codex 会话整理个人经验'],
      ['scan', 'assistant scan', '检查分派给我的问题'],
    ] as const
  ).map(([task, name, description]) =>
    defineCommand({
      name,
      description,
      async run({ project }: Context) {
        await workers.requestMemberTask(project, task);
        return { queued: task };
      },
    }),
  ),
  defineCommand({
    name: 'assistant reply',
    flags: ['issue', 'revision', 'body-file'],
    description: '按预览的讨论版本确认回复原 Issue',
    async run({ project, values }) {
      if (!values.issue || !values.revision || !values['body-file'])
        throw new core.SuperWikiError(
          'INVALID_ARGUMENT',
          '请用 status 预览后指定 --issue、--revision 和 --body-file。',
        );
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
  }),
];
