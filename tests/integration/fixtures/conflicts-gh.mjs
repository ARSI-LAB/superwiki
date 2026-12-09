import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const [command, action, ...args] = process.argv.slice(2),
  file = process.env.GH_STATE,
  state = JSON.parse(readFileSync(file));
const emit = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const item = [action, ...args].find((arg) => /\/issues\/\d+$/.test(arg));
if (command === 'api' && item) {
  const row = item.endsWith('/7') ? state.issue : state.pr;
  if (args.includes('PATCH')) {
    const patch = JSON.parse(readFileSync(0, 'utf8'));
    if (patch.labels) row.labels = patch.labels.map((name) => ({ name }));
    if (patch.assignees) row.assignees = patch.assignees.map((login) => ({ login }));
  }
  emit({ ...row, state: row.state.toLowerCase(), pull_request: row === state.pr ? {} : undefined });
} else if (command === 'label' && action === 'list')
  emit([{ name: 'needs-human' }, { name: 'project:storefront' }]);
else if (command === 'issue' && action === 'close') {
  state.issue.state = 'closed';
  emit('ok');
} else if (command === 'pr' && action === 'list') {
  if (state.pr)
    state.pr.headRefOid = execFileSync('git', ['rev-parse', 'refs/heads/' + state.pr.headRefName], {
      cwd: process.env.GH_BARE,
      encoding: 'utf8',
    }).trim();
  emit(state.pr ? [state.pr] : []);
} else if (command === 'pr' && action === 'create') {
  if (state.pr) throw Error('duplicate PR');
  state.pr = {
    number: 1,
    labels: args.flatMap((a, i) => (a === '--label' ? [{ name: args[i + 1] }] : [])),
    assignees: [],
    url: 'https://github.com/example/wiki/pull/1',
    state: 'OPEN',
    isCrossRepository: false,
    isDraft: args.includes('--draft'),
    headRefName: args[args.indexOf('--head') + 1],
    baseRefName: 'main',
  };
  emit(state.pr.url);
} else if (command === 'pr' && action === 'reopen') {
  state.pr.state = 'OPEN';
  emit('ok');
} else if (command === 'pr' && action === 'ready') {
  state.pr.isDraft = args.includes('--undo');
  emit('ok');
} else if (command === 'api' && action === 'user') emit('curator-test');
else if (command === 'api' && action === '--paginate')
  emit([
    args.some((s) => s.includes('/issues?'))
      ? !state.listLag &&
        state.issue &&
        (!args.some((s) => s.endsWith('state=open')) || state.issue.state === 'open')
        ? [state.issue]
        : []
      : args.some((s) => /\/issues\/\d+\/comments/.test(s))
        ? state.comments
        : [],
  ]);
else if (command === 'api' && action.includes('/collaborators/'))
  emit({ permission: action.includes('/maintainer/') ? 'admin' : 'read' });
else if (command === 'api' && action === '--method' && args.includes('POST')) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { body, title, labels, assignees } = JSON.parse(Buffer.concat(chunks));
  if (title) {
    if (state.issue) throw Error('duplicate Issue');
    state.issue = {
      number: 7,
      html_url: 'https://github.com/example/wiki/issues/7',
      body,
      title,
      state: 'open',
      labels: labels.map((name) => ({ name })),
      assignees: assignees.map((login) => ({ login })),
      user: { login: state.author ?? 'curator-test' },
    };
    emit(state.issue);
    writeFileSync(file, JSON.stringify(state));
    process.exit(0);
  }
  const c = {
    id: 1000 + state.comments.length,
    body,
    user: { login: 'curator-test' },
    updated_at: new Date().toISOString(),
  };
  state.comments.push(c);
  emit(c);
} else throw Error('unexpected gh ' + [command, action, ...args].join(' '));
if (command !== 'api' || action === '--method') writeFileSync(file, JSON.stringify(state));
