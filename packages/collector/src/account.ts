import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { personalRuntime, agentEnvironment } from './personal-runtime.js';

export const accountOptions = ['-c', 'model_provider="openai"', '-c', 'forced_login_method="chatgpt"'];

export async function checkAccount(
  runtime: Awaited<ReturnType<typeof personalRuntime>>,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const status = await promisify(execFile)(runtime.file, [...runtime.prefix, 'login', 'status'], {
    env,
    signal,
    windowsHide: true,
    timeout: 15000,
  }).catch(() => null);
  signal?.throwIfAborted();
  if (!status || !/logged in using ChatGPT/i.test(status.stdout + ' ' + status.stderr))
    throw Error('未能使用 Codex 登录账号，请在当前用户下运行 codex login 并选择 ChatGPT 登录。');
}

export async function accountExtract(
  instructions: string,
  input: string,
  schema: object,
  model: string,
  signal?: AbortSignal,
) {
  const dir = await mkdtemp(join(tmpdir(), 'superwiki-extract-'));
  try {
    const runtime = await personalRuntime(dir, signal, true);
    const env = agentEnvironment(runtime.file, true);
    await checkAccount(runtime, env, signal);
    const format = join(dir, 'schema.json'),
      result = join(dir, 'result.json');
    await writeFile(format, JSON.stringify(schema));
    const args = [
      ...runtime.prefix,
      'exec',
      '--ephemeral',
      '--ignore-user-config',
      '--ignore-rules',
      '--skip-git-repo-check',
      '--sandbox',
      'read-only',
      '--disable',
      'shell_tool',
      '--disable',
      'multi_agent',
      '--disable',
      'apps',
      '--disable',
      'hooks',
      '--disable',
      'plugins',
      '-c',
      'web_search="disabled"',
      '-c',
      'project_doc_max_bytes=0',
      '-c',
      'developer_instructions=' + JSON.stringify(instructions),
      ...accountOptions,
      ...(model ? ['-m', model] : []),
      '--output-schema',
      format,
      '--output-last-message',
      result,
      '-',
    ];
    try {
      const run = promisify(execFile)(runtime.file, args, {
        cwd: dir,
        env,
        signal,
        timeout: 8 * 60_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      });
      run.child.stdin?.on('error', () => {});
      run.child.stdin?.end(input);
      await run;
    } catch {
      signal?.throwIfAborted();
      throw Error('Codex 账号提取失败，请检查登录状态、模型可用性和额度后重试。');
    }
    return JSON.parse(await readFile(result, 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
