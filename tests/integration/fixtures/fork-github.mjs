import { readFileSync } from 'node:fs';
const [cmd, endpoint] = process.argv.slice(2);
const state = JSON.parse(readFileSync(process.env.FORK_GITHUB_STATE, 'utf8'));
if (state.offline) process.exit(1);
if (cmd === 'repo' && endpoint === 'view') console.log(JSON.stringify({ viewerPermission: 'WRITE' }));
else if (cmd !== 'api') process.exit(1);
else if (endpoint === 'user') console.log(state.login);
else {
  const name = endpoint?.replace(/^repos\//, '').toLowerCase();
  const repo = state.repositories[name];
  if (!repo) process.exit(1);
  console.log(JSON.stringify(repo));
}
