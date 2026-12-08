import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsRoot } from '@superwiki/core';
import { personalRuntime, agentEnvironment } from './personal-runtime.js';
import { collectorProvider } from './provider.js';
import { accountOptions, checkAccount } from './account.js';
import { windowsInboxTools } from './windows-inbox-tools.js';
import { managerLog } from './personal-log.js';

export async function editInbox(workspace: string, signal?: AbortSignal) {
  const provider = await collectorProvider();
  const runtime = await personalRuntime(
    workspace,
    signal,
    provider.mode === 'codex' && process.platform === 'win32',
  );
  const { file, prefix } = runtime;
  const { model } = provider;
  const key = provider.key;
  const log = managerLog(workspace, runtime.workspace, key);
  const prompt = await readFile(join(assetsRoot(), 'collector', 'personal-experience-manager.md'), 'utf8');
  const quote = JSON.stringify;
  const paths = [
    [':minimal', 'read'],
    ...runtime.readable.map((path) => [path, 'read']),
    [runtime.workspace, 'read'],
    [runtime.join(runtime.workspace, 'inbox'), 'write'],
    [runtime.join(runtime.workspace, 'conflicts'), 'write'],
  ];
  const filesystem = paths.map(([path, mode]) => quote(path) + '=' + quote(mode)).join(',');
  const options = [
    'approval_policy="never"',
    ...(process.platform === 'win32' && !runtime.wsl ? ['windows.sandbox="elevated"'] : []),
    'features.apps=false',
    'default_permissions="personal"',
    'permissions.personal.filesystem={' + filesystem + '}',
    'permissions.personal.network.enabled=false',
    ...(provider.mode === 'api'
      ? [
          'model_provider="collector"',
          'model_providers.collector.name="SuperWiki Collector"',
          'model_providers.collector.base_url=' + quote(provider.url.href.replace(/\/$/, '')),
          'model_providers.collector.env_key="SUPERWIKI_COLLECTOR_API_KEY"',
          'model_providers.collector.wire_api="responses"',
        ]
      : []),
    'model_reasoning_effort="low"',
    'shell_environment_policy.inherit="core"',
    'shell_environment_policy.exclude=["*KEY*","*TOKEN*","*SECRET*","*CREDENTIAL*"]',
    'web_search="disabled"',
    'features.memories=false',
    'features.multi_agent=false',
    'project_doc_max_bytes=0',
    ...(runtime.wsl
      ? [
          'shell_environment_policy.set={PATH="/usr/local/bin:/usr/bin:/bin"}',
          'shell_environment_policy.exclude=["*KEY*","*TOKEN*","*SECRET*","*CREDENTIAL*","WSL_INTEROP"]',
        ]
      : []),
  ];
  const args = [
    ...prefix,
    'exec',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--skip-git-repo-check',
    '--json',
    '-C',
    runtime.workspace,
    ...(provider.mode === 'codex' ? accountOptions : []),
    ...(model ? ['-m', model] : []),
    ...options.flatMap((o) => ['-c', o]),
    '-',
  ];
  const env = agentEnvironment(file, provider.mode === 'codex');
  if (provider.mode === 'codex') await checkAccount(runtime, env, signal);
  else env.SUPERWIKI_COLLECTOR_API_KEY = provider.key;
  if (runtime.wsl) env.WSLENV = 'SUPERWIKI_COLLECTOR_API_KEY/u';
  const operations: string[] = [];
  const endpoint =
    process.platform === 'win32' && provider.mode === 'codex'
      ? await windowsInboxTools(workspace, operations)
      : undefined;
  if (endpoint) {
    args.splice(
      -1,
      0,
      '--disable',
      'shell_tool',
      '--disable',
      'hooks',
      '--disable',
      'plugins',
      ...endpoint.args,
    );
    Object.assign(env, endpoint.env);
  }
  const stdout = await new Promise<string>((resolve, reject) => {
    const proc = execFile(
      file,
      args,
      {
        cwd: workspace,
        env,
        encoding: 'utf8',
        windowsHide: true,
        signal,
        timeout: 8 * 60_000,
        maxBuffer: 32 * 1024 * 1024,
      },
      (err, out, stderr) => {
        if (err) {
          const detail =
            out
              .split('\n')
              .filter((l) => l.includes('"error"'))
              .slice(-1)[0] ||
            stderr.trim().split('\n').at(-1) ||
            err.message;
          reject(Error('个人经验整合未完成，材料已保留，可重试。' + log.text(detail).slice(0, 600)));
          return;
        }
        resolve(out);
      },
    );
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(
      endpoint
        ? prompt + '\n本轮请用 SuperWiki 文件工具读取、查找和编辑工作区。移动文档时先写新文件再删除旧文件。'
        : prompt,
    );
  }).finally(() => endpoint?.close());
  let summary = '',
    completed = false;
  let lastFailure = '';
  for (const line of stdout.split('\n').filter((l) => l.trim())) {
    const event = JSON.parse(line),
      item = event.item;
    if (event.type === 'turn.completed') completed = true;
    if (event.type !== 'item.completed' || !item) continue;
    if (item.type === 'command_execution' && item.exit_code !== 0)
      lastFailure = log.text(String(item.aggregated_output ?? '')).slice(-460);
    if (item.type === 'agent_message') summary = log.text(String(item.text)).slice(0, 4000);
    if (item.type === 'command_execution' && item.exit_code === 0)
      operations.push(log.command(String(item.command)).slice(0, 1800));
    if (item.type === 'file_change' && item.status !== 'failed')
      operations.push(...(item.changes ?? []).map(log.file));
  }
  if (!completed || !summary || !operations.length)
    throw Error('模型未完成文件工具调查，已保留会话经验，可重试。' + (lastFailure || summary).slice(0, 460));
  return { summary, operations };
}
