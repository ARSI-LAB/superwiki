import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const root = process.env.SUPERWIKI_TEST_REMOTE_DIR;
const [, , command, ...args] = process.argv;
assert.equal(command, 'api');
const branch = 'arsi/update-pr-review-skill';
const head = (db) =>
  execFileSync('git', ['--git-dir', join(root, db), 'rev-parse', branch], { encoding: 'utf8' }).trim();
const row = (number, repo, db) => ({
  number,
  title: '[docs] Update the team PR review skill',
  html_url: 'https://github.com/team/code/pull/' + number,
  base: { ref: 'main' },
  head: { repo: { full_name: repo }, ref: branch, sha: head(db) },
});
const saved = join(root, 'published.json');
if (args[0] === 'repos/team/code') console.log(JSON.stringify({ default_branch: 'main' }));
else if (args[0]?.includes('state=open')) {
  const head = new URLSearchParams(args[0].split('?')[1]).get('head');
  if (head === 'team:' + branch) {
    console.log('[]');
    process.exit(0);
  }
  assert.equal(head, 'alice:' + branch);
  const rows = [row(1, 'team/code', 'main.git')];
  if (existsSync(saved)) rows.push(row(2, 'alice/renamed', 'fork.git'));
  console.log(JSON.stringify(rows));
} else if (args[0]?.includes('state=closed')) console.log('[]');
else {
  assert.ok(args.includes('repos/team/code/pulls'));
  assert.equal(args[args.indexOf('--method') + 1], 'POST');
  const body = JSON.parse(readFileSync(0, 'utf8'));
  assert.equal(body.base, 'main');
  assert.equal(body.head, 'alice:' + branch);
  if (existsSync(join(root, 'fail-once'))) {
    unlinkSync(join(root, 'fail-once'));
    process.exit(1);
  }
  writeFileSync(saved, JSON.stringify(body));
}
