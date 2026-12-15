import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const command = args.slice(0, 2).join(' ');
const state = process.env.GH_STATE;
const repo = 'repos/' + process.env.SUPERWIKI_TEST_REPO;
if (
  ['repo view', 'repo create', 'label create'].includes(command) &&
  !args.join(' ').includes('viewerPermission')
)
  appendFileSync(state + '.setup', args.join(' ') + '\n');
if (args[0] === '--version') {
  console.log('gh version 2.102.0 (test fixture)');
} else if (['api repos/alice/code', 'api repos/team/upstream', 'api repos/example/code'].includes(command)) {
  const gate = state + '.hold-review-repo';
  if (existsSync(gate)) {
    appendFileSync(state + '.review-repo', command);
    while (existsSync(gate)) await delay(50);
  }
  const fork = command.endsWith('alice/code');
  console.log(
    JSON.stringify({
      full_name: args[1].slice('repos/'.length),
      fork,
      parent: fork ? { full_name: 'example/code' } : undefined,
      permissions: { push: true },
    }),
  );
} else if (command === 'api --paginate' && args[2] === 'repos/example/code/forks?per_page=100') {
  // The authenticated test account has no personal fork.
  process.stdout.write('');
} else if (command === 'repo create' && args[2] === process.env.SUPERWIKI_TEST_REPO) {
  console.log('https://github.com/' + args[2]);
} else if (
  command === 'api --paginate' &&
  args[3] === repo + '/issues?per_page=100&state=open' &&
  !args.includes('Cache-Control: no-cache')
) {
  console.log('[[]]');
} else if (command === 'auth status') {
  console.log('Logged in to github.com as demo');
} else if (
  command === 'api --paginate' &&
  args[2] === '--slurp' &&
  [repo + '/pulls?state=open&per_page=100', repo + '/issues?per_page=100&state=open'].includes(args[3])
) {
  appendFileSync(state + '.scans', args[3] + '\n');
  while (existsSync(state + '.hold-curator-scan')) await delay(50);
  if (args[3].includes('/issues?')) await import('./member-gh.mjs');
  else console.log('[[]]');
} else {
  if (command === 'pr list' || command === 'issue list') {
    const gate = state + (command === 'pr list' ? '.hold-prs' : '.hold-issues');
    while (existsSync(gate)) await delay(50);
    if (command === 'pr list' && existsSync(state + '.offline-prs')) {
      console.error('GitHub 暂时无法连接');
      process.exit(1);
    }
  }
  if (command === 'api user' && existsSync(state + '.login-error')) {
    console.error(readFileSync(state + '.login-error', 'utf8'));
    process.exit(1);
  }
  if (command === 'api user' && existsSync(state + '.delay-login')) await delay(1000);
  await import('./member-gh.mjs');
}
