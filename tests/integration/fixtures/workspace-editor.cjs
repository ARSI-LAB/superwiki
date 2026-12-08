// A process double for Codex CLI. It has only the same workspace and provider arguments as a real run.
const fs = require('node:fs/promises'),
  path = require('node:path');
async function main() {
  const args = process.argv.slice(2),
    root = args[args.indexOf('-C') + 1];
  const url = JSON.parse(
    args
      .find((a) => a.startsWith('model_providers.collector.base_url='))
      .split('=')
      .slice(1)
      .join('='),
  );
  if (!args.includes('--ephemeral') || !args.includes('default_permissions="personal"'))
    throw Error('missing workspace isolation');
  const pages = async (name) =>
    Promise.all(
      (await fs.readdir(path.join(root, name))).map(async (f) => ({
        name: f,
        text: await fs.readFile(path.join(root, name, f), 'utf8'),
      })),
    );
  const view = {
    diff: await fs.readFile(path.join(root, 'experience_diff.md'), 'utf8'),
    sources: await pages('raw-experiences'),
    documents: await pages('inbox'),
  };
  const res = await fetch(new URL('/test-editor', url), { method: 'POST', body: JSON.stringify(view) });
  if (!res.ok) throw Error('fixture provider HTTP ' + res.status);
  const answer = await res.json();
  for (const [dir, changes] of [
    ['inbox', answer.files],
    ['conflicts', answer.conflicts],
  ]) {
    for (const [name, body] of Object.entries(changes ?? {})) {
      const target = path.join(root, dir, name);
      if (body === null) await fs.unlink(target);
      else await fs.writeFile(target, body);
    }
  }
  for (const item of [
    { type: 'command_execution', command: 'read experience_diff.md', exit_code: 0 },
    { type: 'agent_message', text: answer.reason ?? '已按来源更新经验。' },
  ])
    console.log(JSON.stringify({ type: 'item.completed', item }));
  console.log(JSON.stringify({ type: 'turn.completed' }));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
