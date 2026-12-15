import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAgentTools, type AgentTools, codexCommand } from '@superwiki/core';
import { execFile, type ExecFileException } from 'node:child_process';

export class AgentConfigurationError extends Error {}

// Only publish fixed messages. Codex stderr can contain the complete input and shell transcript.
export function agentError(error: ExecFileException, stderr: string, prefix: string) {
  if (error.code === 'ENOENT')
    return new AgentConfigurationError(prefix + '找不到 Codex CLI，请确认安装位置和 PATH。');
  const diagnostic = stderr
    .split(/\r?\n/)
    .filter((line) => /(?:^|\s)(?:ERROR[: ]|WARN |Reconnecting\.{3})/i.test(line))
    .slice(-20)
    .join('\n');
  if (/quota exceeded|rate.limit|usage limit|429 Too Many Requests/i.test(diagnostic))
    return new AgentConfigurationError(prefix + '模型用量受限，请检查额度后重试。');
  if (/401 Unauthorized|authentication failed|not logged in|refresh.token/i.test(diagnostic))
    return new AgentConfigurationError(prefix + '请在运行工作器的用户会话中检查 Codex 登录状态。');
  if (/model (?:[^\n]{1,100} )?is not supported|unsupported model|model_not_found/i.test(diagnostic))
    return new AgentConfigurationError(prefix + '当前账号不支持所选模型，请核对 Codex 的模型和账号设置。');
  if (
    /error sending request|stream disconnected|failed to connect|reconnecting\.{3}|timed out|connection (?:reset|refused)|dns error/i.test(
      diagnostic,
    )
  )
    return Error(prefix + '连接模型服务失败，请检查运行工作器的用户会话能否访问该服务。');
  if (error.killed) return Error(prefix + 'Codex 已超时或被终止。');
  return Error(prefix + '退出状态 ' + (error.code ?? error.signal ?? '未知') + '。');
}

export async function runCodex<T>(
  instructions: string,
  properties: Record<string, unknown>,
  context: unknown,
  tools?: AgentTools,
  options?: { timeout: number },
  signal?: AbortSignal,
): Promise<T> {
  return runIsolatedCodex<T>(
    instructions + '\n\n以下是任务输入。请输出符合 schema 的结果。\n' + JSON.stringify(context),
    { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) },
    signal,
    tools,
    options,
  );
}

export async function runIsolatedCodex<T>(
  prompt: string,
  shape: object,
  signal?: AbortSignal,
  tools?: AgentTools,
  options?: { timeout: number },
): Promise<T> {
  // Each invocation gets its own tools.
  const cwd = await mkdtemp(join(tmpdir(), 'superwiki-curator-agent-'));
  let endpoint: Awaited<ReturnType<typeof openAgentTools>> | undefined;
  try {
    if (tools) endpoint = await openAgentTools(tools);
    const schema = join(cwd, 'schema.json'),
      output = join(cwd, 'decision.json');
    await writeFile(schema, JSON.stringify(shape));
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
      ...(options
        ? ['--disable', 'hooks', '--disable', 'plugins', '--enable', 'skip_host_skill_discovery']
        : []),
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
          signal,
          timeout: options?.timeout ?? 240000,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...Object.fromEntries(
              Object.entries(process.env).filter(([key]) => !/^SUPERWIKI_.*_SECRET$/i.test(key)),
            ),
            ...endpoint?.env,
            ...(prefix.length && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            GH_TOKEN: undefined,
            GITHUB_TOKEN: undefined,
          },
        },
        (error, _stdout, stderr) => {
          if (error) reject(agentError(error, String(stderr), 'Codex 调用失败：'));
          else resolve();
        },
      );
      child.stdin?.on('error', () => {});
      child.stdin?.end(prompt);
    });
    return JSON.parse(await readFile(output, 'utf8')) as T;
  } finally {
    await endpoint?.close();
    await rm(cwd, { recursive: true, force: true });
  }
}
