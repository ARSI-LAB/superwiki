import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const db = join(process.env.GH_CONFIG_DIR, 'mock.json');
const data = JSON.parse(readFileSync(db, 'utf8'));
const args = process.argv.slice(2);
const flag = (...keys) => {
  const index = args.findIndex((a) => keys.includes(a));
  return index < 0 ? undefined : args[index + 1];
};
const body = () =>
  flag('--body-file', '-F')
    ? readFileSync(flag('--body-file', '-F') === '-' ? 0 : flag('--body-file', '-F'), 'utf8')
    : flag('--body', '-b');
const url = 'https://github.com/' + data.repo;
const save = () => writeFileSync(db, JSON.stringify(data));
const record = (row) => ({
  ...row,
  url: url + '/issues/' + row.number,
  html_url: url + '/issues/' + row.number,
  state: row.state ?? 'open',
  labels: [{ name: 'bounty' }, { name: 'project:storefront' }],
  comments: row.comments?.length ?? 0,
});
const view = (row) => ({
  ...record(row),
  state: (row.state ?? 'open').toUpperCase(),
  comments: row.comments ?? [],
  assignees: row.assignees ?? [],
});
let result;
if (args[0] === 'api') {
  const endpoint = args.find((a) => /repos\/|^user$/.test(a))?.replace(/\{owner\}\/\{repo\}/g, data.repo);
  const match = endpoint?.match(/\/issues\/(\d+)(?:\/(comments|events))?/);
  if (endpoint === 'user') result = { login: 'demo' };
  else if (endpoint === 'repos/' + data.repo) result = { default_branch: 'main', clone_url: data.remote };
  else if (endpoint?.includes('/assignees')) result = (data.assignable ?? []).map((login) => ({ login }));
  else if (match) {
    const row = data.issues.find((i) => i.number === Number(match[1]));
    result =
      match[2] === 'events'
        ? []
        : match[2] === 'comments'
          ? row.comments.map((c) => ({ ...c, user: c.author }))
          : record(row);
  } else if (endpoint?.includes('/issues')) result = data.issues.map(record);
  else throw Error('Unexpected gh api ' + endpoint);
  if (args.includes('--slurp')) result = [result];
} else if (args[0] === 'issue') {
  const row = data.issues.find((i) => i.number === Number(args[2]?.split('/').at(-1)));
  switch (args[1]) {
    case 'list':
      result = data.issues.map(view);
      break;
    case 'view':
      result = view(row);
      break;
    case 'comment':
      row.comments.push({ author: { login: 'demo' }, body: body() });
      save();
      result = url + '/issues/' + row.number + '#issuecomment-' + row.comments.length;
      break;
    case 'create': {
      const number = Math.max(60, ...data.issues.map((i) => i.number)) + 1;
      data.issues.push({ number, title: flag('--title', '-t'), body: body(), comments: [], assignees: [] });
      save();
      result = url + '/issues/' + number;
      break;
    }
    case 'edit': {
      const login = flag('--add-assignee');
      if (login) {
        if (!data.assignable?.includes(login)) throw Error('Unavailable assignee');
        row.assignees.push({ login });
      }
      save();
      result = url + '/issues/' + row.number;
      break;
    }
    default:
      throw Error('Unexpected gh issue ' + args[1]);
  }
} else if (args[0] === 'search' && args[1] === 'issues') result = data.issues.map(view);
else throw Error('Unexpected gh ' + args.join(' '));
if (flag('--jq', '-q') === '.login') console.log(result.login);
else if (flag('--jq', '-q'))
  process.stdout.write(execFileSync('jq', ['-r', flag('--jq', '-q')], { input: JSON.stringify(result) }));
else console.log(typeof result === 'string' ? result : JSON.stringify(result));
