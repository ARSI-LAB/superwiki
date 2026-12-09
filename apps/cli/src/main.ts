import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { SuperWikiError } from '@superwiki/core';
import { options, parse, type Command } from './command.js';
import { commands } from './commands.js';

const globals = ['project', 'json', 'help', 'version'] as const;
const groups: Record<string, string> = {
  project: '接入团队项目，核对本地绑定',
  wiki: '管理团队知识库，同步和搜索知识',
  draft: '预览草稿并分享为 PR',
  member: '查看个人活动，分享成员首页',
  task: '查看、认领和交接 Issue 与 PR',
  question: '查阅或发布团队问题',
  assistant: '管理个人自动化，整理经验和跟进提问',
  curator: '运行和管理团队自动化',
  'review-skill': '生成、评测和发布代码检视 Skill',
};

function syntax(command: Command) {
  const required =
    command.requiredFlags?.map((flag) => '--' + flag + ' ' + options[flag].hint.split(' ')[0]) ?? [];
  return ['superwiki', command.name, command.argument, ...required].filter(Boolean).join(' ');
}

function usage(list: Command[], json: boolean | undefined, detail?: Command) {
  const globalFlags = detail?.globalFlags ?? globals;
  if (json)
    return JSON.stringify({
      commands: list.map(({ name, description, argument, flags, requiredFlags, globalFlags }) => ({
        name,
        description,
        argument,
        flags: flags ?? [],
        ...(requiredFlags && { requiredFlags }),
        ...(globalFlags && { globalFlags }),
      })),
      globalFlags,
    });
  const root = list === commands;
  const lines = root
    ? [
        '首次接入（在本地代码目录执行）',
        '  superwiki wiki projects <owner/repo>',
        '  superwiki project join <owner/repo> --project-id <标识>',
        '',
        '命令组',
        ...Object.entries(groups).map(([group, description]) => '  ' + group.padEnd(13) + description),
        '',
        ...list.filter((c) => !c.name.includes(' ')).map((c) => '  ' + syntax(c) + '    ' + c.description),
      ]
    : list.map((c) => '  ' + syntax(c) + '    ' + c.description);
  const flags = detail?.flags ?? [];
  return [
    'SuperWiki · 项目团队知识库',
    '',
    ...lines,
    '',
    ...[...flags, ...globalFlags].map((flag) => '  --' + flag + '  ' + options[flag].hint),
    detail
      ? ''
      : root
        ? '\n使用 superwiki <命令组> --help 查看动作。'
        : '\n使用 superwiki <命令组> <动作> --help 查看参数。',
  ]
    .join('\n')
    .trimEnd();
}

export async function main(args: string[], jsonOutput: boolean) {
  const { values, positionals } = parse(args, commands);
  if (values.version) {
    const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(values.json ? JSON.stringify({ version }) : version);
    return;
  }
  const words = [...positionals];
  const help = values.help || words[0] === 'help';
  if (words[0] === 'help') words.shift();
  const first = words.shift();
  if (!first) {
    console.log(usage(commands, values.json));
    return;
  }

  let command = commands.find((c) => c.name === first);
  if (!command) {
    const group = commands.filter((c) => c.name.startsWith(first + ' '));
    if (!group.length)
      throw new SuperWikiError('INVALID_ARGUMENT', `未知命令 ${first}。使用 superwiki --help 查看用法。`);
    const action = words.shift();
    if (!action) {
      console.log(usage(group, values.json));
      return;
    }
    command = group.find((c) => c.name === first + ' ' + action);
    if (!command)
      throw new SuperWikiError(
        'INVALID_ARGUMENT',
        `未知命令 ${first} ${action}。使用 superwiki ${first} --help 查看用法。`,
      );
  }
  if (help) {
    console.log(usage([command], values.json, command));
    return;
  }
  const allowed = new Set<string>(['json', ...(command.globalFlags ?? globals), ...(command.flags ?? [])]);
  for (const key of Object.keys(values)) {
    if (!allowed.has(key))
      throw new SuperWikiError('INVALID_ARGUMENT', `--${key} 不适用于 ${command.name}。`);
  }
  if (words.length !== (command.argument ? 1 : 0) || (command.argument && !words[0]?.trim())) {
    throw new SuperWikiError('INVALID_ARGUMENT', '用法：' + syntax(command));
  }
  for (const flag of command.requiredFlags ?? []) {
    if (!String(values[flag] ?? '').trim())
      throw new SuperWikiError('INVALID_ARGUMENT', '缺少 --' + flag + '。用法：' + syntax(command));
  }
  const output = await command.execute({
    project: path.resolve(values.project ?? '.'),
    values: { ...values, json: jsonOutput },
    argument: words[0] ?? '',
  });
  console.log(output);
}
