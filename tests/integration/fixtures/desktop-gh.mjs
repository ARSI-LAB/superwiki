import { appendFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const args = process.argv.slice(2);
const command = args.slice(0, 2).join(' ');
const state = process.env.GH_STATE;
const repo = 'repos/' + process.env.SUPERWIKI_TEST_REPO;
const blob = args[3]?.startsWith(repo + '/git/blobs/') ? args[3].split('/').at(-1) : '';
if (
  ['repo view', 'repo create', 'label create'].includes(command) &&
  !args.join(' ').includes('viewerPermission')
)
  appendFileSync(state + '.setup', args.join(' ') + '\n');
if (args[0] === '--version') {
  console.log('gh version 2.102.0 (test fixture)');
} else if (command === 'auth status') {
  console.log('Logged in to github.com as demo');
} else if (
  command === 'api -H' &&
  args[2] === 'Accept: application/vnd.github.raw+json' &&
  /^[a-f0-9]{40,64}$/.test(blob)
) {
  process.stdout.write(execFileSync('git', ['cat-file', 'blob', blob], { cwd: process.env.GH_BARE }));
} else if (
  command === 'api --paginate' &&
  args[2] === '--slurp' &&
  [repo + '/pulls?state=open&per_page=100', repo + '/issues?per_page=100&labels=bounty&state=open'].includes(
    args[3],
  )
) {
  while (existsSync(state + '.hold-curator-scan')) await delay(50);
  console.log('[[]]');
} else {
  if (command === 'pr list' || command === 'issue list') {
    const gate = state + (command === 'pr list' ? '.hold-prs' : '.hold-issues');
    while (existsSync(gate)) await delay(50);
    if (command === 'pr list' && existsSync(state + '.offline-prs')) {
      console.error('GitHub 暂时无法连接');
      process.exit(1);
    }
  }
  if (command === 'api user' && existsSync(state + '.no-account')) {
    appendFileSync(state + '.no-account', 'account lookup\n');
    process.exit(1);
  }
  if (command === 'api user' && existsSync(state + '.delay-login')) await delay(1000);
  await import('./member-gh.mjs');
}
