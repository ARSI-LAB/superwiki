import { createServer } from 'node:http';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
export const exampleExperience = {
  summary: '# 恢复前先核对检查点\n\n记录版本与产物一致时可以从检查点恢复。临时项目回放检查通过。',
  slug: 'verify-checkpoint',
};

export const extraction = (...experiences) => ({ experiences });

export async function collectorService(t, { nativeFileTools = false } = {}) {
  const requests = [],
    responses = [],
    managerRequests = [],
    managerResponses = [];
  const server = createServer(async (req, res) => {
    const parts = [];
    for await (const part of req) parts.push(part);
    const frame = {
      method: req.method,
      path: req.url,
      body: JSON.parse(Buffer.concat(parts).toString('utf8')),
    };
    const manager = req.url === '/test-editor';
    (manager ? managerRequests : requests).push(frame);
    if (manager) {
      const input = frame.body,
        next = managerResponses.shift();
      let answer;
      if (next !== undefined) answer = typeof next === 'function' ? next(input) : next;
      else {
        const files = {};
        for (const item of input.sources.filter((s) => input.diff.includes(s.name))) {
          const source = { ...item, text: item.text.replace(/^<!-- superwiki-source .*?-->\n/, '') };
          const name = 'experience-' + source.name;
          const old = input.documents.find((d) => d.name === name);
          if (!old?.text.includes(source.text.trim()))
            files[name] = (old ? old.text.trimEnd() + '\n\n' : '') + source.text;
        }
        answer = { files, reason: '已核对会话与现有经验。' };
      }
      if (typeof answer === 'number') {
        res.writeHead(answer);
        res.end();
        return;
      }
      res.end(JSON.stringify(answer));
      return;
    }
    const result = responses.shift() ?? extraction(exampleExperience);
    if (typeof result === 'number') {
      res.writeHead(result);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(
      'data: ' +
        JSON.stringify({
          type: 'response.completed',
          response: {
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(result) }] }],
          },
        }) +
        '\n\n',
    );
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise((ok) => server.close(ok)));
  const bin = await mkdtemp(join(tmpdir(), 'superwiki-test-editor-'));
  const script = join(bin, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  await mkdir(dirname(script), { recursive: true });
  await copyFile(new URL('./workspace-editor.cjs', import.meta.url), script);
  if (nativeFileTools && process.platform === 'win32') await writeFile(join(dirname(script), 'use-mcp'), '');
  t.after(() => rm(bin, { recursive: true, force: true }));
  return {
    requests,
    responses,
    managerRequests,
    managerResponses,
    env: {
      SUPERWIKI_COLLECTOR_CODEX_BIN: script,
      SUPERWIKI_COLLECTOR_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1',
      SUPERWIKI_COLLECTOR_MODEL: 'fixture-model',
      SUPERWIKI_COLLECTOR_API_KEY: 'fixture-only-service-key-12345',
    },
  };
}

export function message(role, text) {
  return {
    type: 'response_item',
    payload: {
      type: 'message',
      role,
      content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
    },
  };
}
export function output(id, text) {
  return { type: 'response_item', payload: { type: 'function_call_output', call_id: id, output: text } };
}
export function command(id, cmd) {
  return {
    type: 'response_item',
    payload: { type: 'function_call', name: 'exec_command', call_id: id, arguments: JSON.stringify({ cmd }) },
  };
}
export function jsonl(rows) {
  return rows.map((r) => JSON.stringify(r) + '\n').join('');
}
export async function rollout(
  path,
  cwd,
  id = 'fixture-thread',
  events = [message('user', '请核对恢复检查点。'), output('check', '回放检查通过。')],
) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, jsonl([{ type: 'session_meta', payload: { id, cwd } }, ...events]));
  return path;
}
