import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';

export function tool<K extends string>(
  description: string,
  fields: Record<K, string>,
  execute: (args: Record<K, string>) => unknown,
  readOnly = true,
) {
  const keys = Object.keys(fields) as K[];
  return {
    description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(keys.map((key) => [key, { type: 'string', description: fields[key] }])),
      required: keys,
      additionalProperties: false,
    },
    annotations: { readOnlyHint: readOnly },
    async call(args: Record<string, unknown>) {
      if (
        keys.some((key) => typeof args[key] !== 'string') ||
        Object.keys(args).some((key) => !keys.includes(key as K))
      )
        throw Error('工具参数与说明不符。');
      return execute(args as Record<K, string>);
    },
  };
}
export type AgentTools = Record<string, ReturnType<typeof tool>>;

/** Per-invocation MCP endpoint. Closures retain the selected project, identity and revisions. */
export async function openAgentTools(tools: AgentTools) {
  const token = randomUUID();
  let pending = Promise.resolve();
  let closed = false;
  const server = createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.headers.authorization !== 'Bearer ' + token || req.headers.origin) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    let id: number | string | null = null;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) throw Error('工具请求过大。');
        chunks.push(chunk);
      }
      const msg = JSON.parse(Buffer.concat(chunks).toString());
      if (msg.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      id = msg.id;
      let result: unknown;
      if (msg.method === 'initialize') {
        result = {
          protocolVersion: msg.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'superwiki', version: '1' },
        };
      } else if (msg.method === 'tools/list') {
        result = {
          tools: Object.entries(tools).map(([name, { description, inputSchema, annotations }]) => ({
            name,
            description,
            inputSchema,
            annotations,
          })),
        };
      } else if (msg.method === 'ping') result = {};
      else if (msg.method === 'tools/call') {
        const name = msg.params.name;
        const call = pending.then(async () => {
          if (closed || !Object.hasOwn(tools, name)) throw Error('工具在当前会话不可用。');
          return tools[name]!.call(msg.params.arguments ?? {});
        });
        pending = call.then(
          () => {},
          () => {},
        );
        try {
          result = { content: [{ type: 'text', text: JSON.stringify((await call) ?? null) }] };
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: (error as Error).message }] };
        }
      } else throw Error('不支持的 MCP 方法。');
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (error) {
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(
          JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32600, message: (error as Error).message } }),
        );
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('无法启动 Agent 工具。');
  const prefix = 'mcp_servers.superwiki.';
  return {
    env: { SUPERWIKI_AGENT_TOKEN: token },
    args: [
      '-c',
      prefix + 'url="http://127.0.0.1:' + address.port + '/mcp"',
      '-c',
      prefix + 'bearer_token_env_var="SUPERWIKI_AGENT_TOKEN"',
      '-c',
      prefix + 'enabled=true',
      '-c',
      prefix + 'required=true',
      '-c',
      prefix + 'default_tools_approval_mode="approve"',
    ],
    async close() {
      closed = true;
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await Promise.all([stopped, pending]);
    },
  };
}
