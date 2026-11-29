import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { commands, flagHelp, parse, type Command } from './commands.js';
import { human } from './output.js';

const globals = ['project', 'json', 'help', 'version'] as const;
function usage(list: Command[], detail?: Command) {
  const lines = list.map(
    (c) => `  superwiki ${c.name}${c.argument ? ' ' + c.argument : ''}    ${c.description}`,
  );
  const flags = detail?.flags ?? [];
  return [
    'SuperWiki · 项目团队知识库',
    '',
    ...lines,
    '',
    ...[...flags, ...globals].map((flag) => '  --' + flag + '  ' + flagHelp[flag]),
    detail ? '' : '\n使用 superwiki <命令组> <动作> --help 查看参数。',
  ]
    .join('\n')
    .trimEnd();
}

export async function main(args: string[]) {
  const { values, positionals } = parse(args);
  if (values.version) {
    console.log(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
    return;
  }
  const words = [...positionals];
  const help = values.help || words[0] === 'help';
  if (words[0] === 'help') words.shift();
  const first = words.shift();
  if (!first) {
    console.log(usage(commands));
    return;
  }

  const group = commands.filter((c) => c.name.startsWith(first + ' '));
  if (!group.length) throw Error(`未知命令 ${first}。使用 superwiki --help 查看用法。`);
  const action = words.shift();
  if (!action) {
    console.log(usage(group));
    return;
  }
  const command = group.find((c) => c.name === first + ' ' + action);
  if (!command) throw Error(`未知命令 ${first} ${action}。使用 superwiki ${first} --help 查看用法。`);
  if (help) {
    console.log(usage([command], command));
    return;
  }
  const allowed = new Set<string>([...globals, ...(command.flags ?? [])]);
  for (const key of Object.keys(values)) {
    if (!allowed.has(key)) throw Error(`--${key} 不适用于 ${command.name}。`);
  }
  if (words.length !== (command.argument ? 1 : 0) || (command.argument && !words[0]?.trim())) {
    throw Error(`用法：superwiki ${command.name}${command.argument ? ' ' + command.argument : ''}`);
  }
  const result = await command.run({
    project: path.resolve(values.project ?? '.'),
    values,
    argument: words[0] ?? '',
  });
  console.log(
    values.json
      ? JSON.stringify(result)
      : human(command.name.startsWith('curator ') ? 'curator' : command.name, result),
  );
}
