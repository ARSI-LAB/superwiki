import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { execFile } from 'node:child_process';
import { openAgentTools, type AgentTools } from './agent-tools.js';

export function codexCommand(): { file: string; prefix: string[] } {
  if (process.platform !== 'win32') return { file: 'codex', prefix: [] };
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir)) continue;
    const executable = join(dir, 'codex.exe');
    if (existsSync(executable)) return { file: executable, prefix: [] };
    // npm's global Windows launcher is a batch file. Run its JS entry with Node
    // so schema paths and configuration arguments never pass through cmd.exe.
    const script = join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(join(dir, 'codex.cmd')) && existsSync(script))
      return { file: process.execPath, prefix: [script] };
  }
  throw new Error(
    '找不到 Agent CLI。请确认已安装项目使用的 Agent CLI，并将其可执行文件所在目录加入 PATH 后重试。',
  );
}
export async function runCodex<T>(
  instructions: string,
  properties: Record<string, unknown>,
  context: unknown,
  tools?: AgentTools,
): Promise<T> {
  // Each invocation gets its own tools.
  const cwd = await mkdtemp(join(tmpdir(), 'superwiki-curator-agent-'));
  let endpoint: Awaited<ReturnType<typeof openAgentTools>> | undefined;
  try {
    if (tools) endpoint = await openAgentTools(tools);
    const schema = join(cwd, 'schema.json'),
      output = join(cwd, 'decision.json');
    await writeFile(
      schema,
      JSON.stringify({
        type: 'object',
        additionalProperties: false,
        properties,
        required: Object.keys(properties),
      }),
    );
    const args = [
      'exec',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--ephemeral',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'multi_agent',
      '--disable',
      'apps',
      '-c',
      'web_search="disabled"',
      '-c',
      'project_doc_max_bytes=0',
      ...(endpoint?.args ?? []),
      '--output-schema',
      schema,
      '--output-last-message',
      output,
      '-',
    ];
    const { file, prefix } = codexCommand();
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        file,
        [...prefix, ...args],
        {
          cwd,
          timeout: 240000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...process.env,
            ...endpoint?.env,
            ...(prefix.length && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            GH_TOKEN: undefined,
            GITHUB_TOKEN: undefined,
            SUPERWIKI_WEBHOOK_SECRET: undefined,
          },
        },
        (error, _stdout, stderr) => {
          if (error?.code === 'ENOENT') reject(new Error('找不到 Codex CLI，请安装 Codex 并将它加入 PATH。'));
          else if (error)
            reject(new Error('Codex 调用失败：' + (String(stderr).slice(-1500) || error.message)));
          else resolve();
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(
        instructions + '\n\n以下是任务输入。请输出符合 schema 的结果。\n' + JSON.stringify(context),
      );
    });
    return JSON.parse(await readFile(output, 'utf8')) as T;
  } finally {
    await endpoint?.close();
    await rm(cwd, { recursive: true, force: true });
  }
}
