// Read-only MCP server. The host supplies the catalog of immutable Git blobs.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [manifest, audit] = process.argv.slice(2);
const { dir, blobs } = JSON.parse(readFileSync(manifest, 'utf8'));
const catalog = new Map(blobs.map((entry) => [entry.path, entry]));
const object = (properties, required) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const string = { type: 'string' };
const integer = { type: 'integer', minimum: 0 };
const tools = [
  {
    name: 'read',
    description:
      'Read immutable Wiki text, starting at a 0-based character offset. Continue at nextOffset until null.',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: object({ path: string, offset: integer }, ['path']),
  },
  {
    name: 'search',
    description: 'Find a literal in snapshot Markdown. Continue at nextFile to search further files.',
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    inputSchema: object({ query: string, startFile: integer }, ['query']),
  },
];
function content(entry) {
  if (!entry) throw Error('Path outside snapshot');
  return new TextDecoder('utf-8', { fatal: true }).decode(
    execFileSync('git', ['cat-file', 'blob', entry.oid], {
      cwd: dir,
      maxBuffer: Math.max(1024, entry.size + 1),
    }),
  );
}
function call(name, args) {
  if (name === 'read') {
    const value = content(catalog.get(args.path));
    const start = args.offset ?? 0;
    if (!Number.isSafeInteger(start) || start < 0 || start > value.length) throw Error('Invalid offset');
    const text = value.slice(start, start + 16000);
    appendFileSync(audit, JSON.stringify([args.path, start, start + text.length]) + '\n');
    return {
      text,
      startLine: value.slice(0, start).split('\n').length,
      nextOffset: start + text.length < value.length ? start + text.length : null,
    };
  }
  if (name === 'search' && typeof args.query === 'string' && args.query.trim()) {
    const paths = blobs.filter((b) => b.path.endsWith('.md'));
    let i = args.startFile ?? 0;
    if (!Number.isSafeInteger(i) || i < 0) throw Error('Invalid startFile');
    const end = Math.min(i + 100, paths.length),
      matches = [];
    for (; i < end && matches.length < 20; i++) {
      const entry = paths[i];
      const value = content(entry);
      const offset = value.toLowerCase().indexOf(args.query.toLowerCase());
      if (offset >= 0) matches.push({ path: entry.path, offset, excerpt: value.slice(offset, offset + 180) });
    }
    return { matches, nextFile: i < paths.length ? i : null };
  }
  throw Error('Unknown tool or missing argument');
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let request;
  try {
    request = JSON.parse(line);
    if (request.id === undefined) continue;
    let result;
    switch (request.method) {
      case 'initialize':
        result = {
          protocolVersion: request.params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'wiki_snapshot', version: '1' },
        };
        break;
      case 'ping':
        result = {};
        break;
      case 'tools/list':
        result = { tools };
        break;
      case 'tools/call': {
        try {
          result = {
            content: [
              {
                type: 'text',
                text: JSON.stringify(call(request.params.name, request.params.arguments ?? {})),
              },
            ],
          };
        } catch (error) {
          result = { isError: true, content: [{ type: 'text', text: error.message }] };
        }
        break;
      }
      default:
        throw Error('Unsupported method');
    }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
  } catch (error) {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: request?.id ?? null,
        error: { code: -32601, message: error.message },
      }) + '\n',
    );
  }
}
