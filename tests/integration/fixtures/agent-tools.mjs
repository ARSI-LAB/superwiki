// Embedded in the fixture Codex executable, including its Windows npm launcher.
export async function callAgentTool(name, args) {
  const config = process.argv.find((arg) => arg.startsWith('mcp_servers.superwiki.url='));
  const url = JSON.parse(config.slice(config.indexOf('=') + 1));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + process.env.SUPERWIKI_AGENT_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const { result, error } = await response.json();
  if (error || result.isError) throw Error(error?.message ?? result.content[0].text);
  return JSON.parse(result.content[0].text);
}
