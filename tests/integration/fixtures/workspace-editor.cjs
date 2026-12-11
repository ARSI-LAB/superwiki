// A process double for Codex CLI. It has only the same workspace and provider arguments as a real run.
const fs = require('node:fs/promises'),
  { existsSync } = require('node:fs'),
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
  const mcp = existsSync(path.join(__dirname, 'use-mcp'));
  const endpoint = args.find((a) => a.startsWith('mcp_servers.superwiki.url='));
  if (mcp && (!endpoint || !args.includes('shell_tool') || !process.env.SUPERWIKI_AGENT_TOKEN))
    throw Error('missing native Windows file tools');
  let id = 0;
  const tool = async (name, values = {}) => {
    const response = await fetch(JSON.parse(endpoint.slice(endpoint.indexOf('=') + 1)), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + process.env.SUPERWIKI_AGENT_TOKEN },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: ++id,
        method: 'tools/call',
        params: { name, arguments: values },
      }),
    });
    const { result } = await response.json();
    if (!response.ok || result?.isError || !result?.content?.length)
      throw Error('fixture file tool failed: ' + name);
    return JSON.parse(result.content[0].text);
  };
  const files = mcp ? await tool('list_files') : [];
  const read = (file) =>
    mcp ? tool('read_file', { path: file }) : fs.readFile(path.join(root, file), 'utf8');
  const pages = async (name) =>
    Promise.all(
      (mcp
        ? files.filter((file) => file.startsWith(name + '/')).map((file) => file.slice(name.length + 1))
        : await fs.readdir(path.join(root, name))
      ).map(async (f) => ({
        name: f,
        text: await read(name + '/' + f),
      })),
    );
  const view = {
    nativeFileTools: mcp,
    diff: await read('experience_diff.md'),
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
      if (mcp) {
        const relative = dir + '/' + name;
        if (body === null) await tool('delete_file', { path: relative });
        else await tool('write_file', { path: relative, body });
      } else if (body === null) await fs.unlink(target);
      else await fs.writeFile(target, body);
    }
  }
  for (const item of [
    ...(!mcp ? [{ type: 'command_execution', command: 'read experience_diff.md', exit_code: 0 }] : []),
    { type: 'agent_message', text: answer.reason ?? '已按来源更新经验。' },
  ])
    console.log(JSON.stringify({ type: 'item.completed', item }));
  console.log(JSON.stringify({ type: 'turn.completed' }));
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
