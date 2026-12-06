#!/usr/bin/env node
// Simulated GitHub for a submission referred directly to a human reviewer.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const dir = process.env.SUPERWIKI_TEST_REMOTE_DIR;
const slug = 'demo/wiki';
const args = process.argv.slice(2);
const endpoint = args.find((value) => value.startsWith('repos/'))?.slice(('repos/' + slug).length);
const phase = readFileSync(path.join(dir, 'phase'), 'utf8');
const commentsFile = path.join(dir, 'comments.json');
const comments = JSON.parse(readFileSync(commentsFile, 'utf8'));
const pr = {
  number: 51,
  title: '待人工核对来源的分享',
  state: phase === 'open' ? 'open' : 'closed',
  merged: phase === 'merged',
  user: { login: 'member' },
  author_association: 'COLLABORATOR',
  html_url: 'https://github.com/' + slug + '/pull/51',
  head: { ref: 'submissions/another-member/storefront/abc', sha: 'a'.repeat(40), repo: { full_name: slug } },
  base: { ref: 'main', repo: { full_name: slug } },
  labels: [{ name: 'superwiki-submission' }, { name: 'superwiki-review' }],
};

let result;
if (args[1] === 'user') result = 'curator';
else if (endpoint === '') result = { default_branch: 'main' };
else if (endpoint?.startsWith('/pulls?')) result = [phase === 'open' ? [pr] : []];
else if (endpoint?.startsWith('/issues?')) result = [[]];
else if (endpoint === '/pulls/51') result = pr;
else if (endpoint?.startsWith('/issues/51/comments?')) result = [comments];
else if (endpoint === '/issues/51/comments' && args.includes('POST')) {
  const { body } = JSON.parse(readFileSync(0, 'utf8'));
  result = {
    id: comments.length + 1,
    user: { login: 'curator' },
    updated_at: new Date().toISOString(),
    body,
  };
  writeFileSync(commentsFile, JSON.stringify([...comments, result]));
} else throw Error('Unexpected gh arguments ' + JSON.stringify(args));
console.log(typeof result === 'string' ? result : JSON.stringify(result));
