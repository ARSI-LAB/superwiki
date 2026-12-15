import { parseArgs } from 'node:util';
import { SuperWikiError } from '@superwiki/core';

export const options = {
  withdraw: { type: 'boolean', hint: '撤回这个会话来源' },
  restore: { type: 'boolean', hint: '恢复这个会话来源' },
  help: { type: 'boolean', hint: '显示帮助', short: 'h' },
  version: { type: 'boolean', hint: '显示版本', short: 'v' },
  project: { type: 'string', hint: '<目录>  选择本地代码检出' },
  json: { type: 'boolean', hint: '输出 JSON，错误写入 stderr' },
  to: { type: 'string', hint: '<GitHub账号>' },
  issue: { type: 'string', hint: '<编号>' },
  revision: { type: 'string', hint: '<讨论版本>' },
  'body-file': { type: 'string', hint: '<回复正文文件>' },
  'via-fork': { type: 'string', hint: 'on|off  通过个人 fork 或直接向代码主仓投稿' },
  'auto-share': { type: 'string', hint: 'on|off' },
  'sensitive-check': { type: 'string', hint: 'on|off' },
  'review-enabled': { type: 'string', hint: 'on|off' },
  frequency: { type: 'string', hint: 'daily|interval' },
  time: { type: 'string', hint: 'HH:MM' },
  'review-minutes': { type: 'string', hint: '<分钟>' },
  'bounty-enabled': { type: 'string', hint: 'on|off' },
  'bounty-mode': {
    type: 'string',
    hint: 'daily|poll',
  },
  'bounty-time': { type: 'string', hint: '<本机时间 HH:MM>' },
  'poll-minutes': { type: 'string', hint: '<分钟>' },
  'keep-local-skill': { type: 'boolean', hint: '保留本地修改过的 SuperWiki Skill 文件并继续接入' },
  'from-agent': { type: 'boolean', hint: '标记由项目 Agent 发起的同步，用于本地使用统计' },
  limit: { type: 'string', hint: '<条数>  仅显示排在前面的指定条数，默认显示全部' },
  'project-id': { type: 'string', hint: '<标识> Wiki 中的项目目录名' },
  title: { type: 'string', hint: '<名称> 项目显示名' },
  once: { type: 'boolean', hint: '仅执行一轮' },
} as const;

export function parse(args: string[], commands: Command[]) {
  try {
    return parseArgs({ args, options, allowPositionals: true });
  } catch (cause) {
    if (!(cause instanceof TypeError)) throw cause;
    const bad = /Unknown option '([^']+)'/.exec(cause.message)?.[1];
    if (bad) {
      const word = bad.replace(/^-+/, '');
      const near = Object.keys(options).find(
        (key) =>
          key === word ||
          [...key].some((_, i) => key.slice(0, i) + key.slice(i + 1) === word) ||
          [...word].some((_, i) => word.slice(0, i) + word.slice(i + 1) === key) ||
          (key.length === word.length && [...key].filter((c, i) => word[i] !== c).length === 1),
      );
      const { positionals } = parseArgs({ args, options, allowPositionals: true, strict: false });
      const action = positionals.slice(0, 2).join(' ');
      const group = commands.some((c) => c.name === action) ? action : positionals[0];
      throw new SuperWikiError(
        'INVALID_ARGUMENT',
        '未知选项 ' +
          bad +
          '。' +
          (near ? '是否想用 --' + near + '？' : '') +
          '运行 superwiki ' +
          (group ? group + ' ' : '') +
          '--help 查看用法。',
      );
    }
    throw new SuperWikiError('INVALID_ARGUMENT', cause.message, { cause });
  }
}
export function usesJsonOutput(args: string[]) {
  // Identify the command even when strict parsing will report an argument error.
  const { values, positionals } = parseArgs({ args, options, allowPositionals: true, strict: false });
  return values.json === true || positionals[0] === 'collect';
}
type Values = ReturnType<typeof parse>['values'];
type Flag = keyof Values;
export type Context = { project: string; values: Values; argument: string };
interface CommandHelp {
  name: string;
  description: string;
  argument?: string;
  flags?: readonly Flag[];
  requiredFlags?: readonly Flag[];
  globalFlags?: readonly Flag[];
}

export interface Command extends CommandHelp {
  execute(context: Context): Promise<string>;
}

export function defineCommand<Result>({
  run,
  format,
  ...help
}: CommandHelp & {
  run(context: Context): Promise<Result>;
  format?(result: NoInfer<Result>): string;
}): Command {
  return {
    ...help,
    flags: [...(help.requiredFlags ?? []), ...(help.flags ?? [])],
    async execute(context) {
      const result = await run(context);
      if (context.values.json) return JSON.stringify(result);
      if (format) return format(result);
      return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    },
  };
}
