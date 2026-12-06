import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assetsRoot } from '@superwiki/core';
import { personalRuntime } from './personal-runtime.js';
import { collectorProvider } from './model.js';
import { redact } from './privacy.js';

export async function editInbox(workspace: string, signal?: AbortSignal) {
  const runtime = await personalRuntime(workspace, signal);
  const { file, prefix } = runtime;
  const { url, model, key } = collectorProvider();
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
    'model_provider="collector"',
    'model_providers.collector.name="SuperWiki Collector"',
    'model_providers.collector.base_url=' + quote(url.href.replace(/\/$/, '')),
    'model_providers.collector.env_key="SUPERWIKI_COLLECTOR_API_KEY"',
    'model_providers.collector.wire_api="responses"',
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
    '-m',
    model,
    ...options.flatMap((o) => ['-c', o]),
    '-',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const name of [
    'PATH',
    'SystemRoot',
    'WINDIR',
    'SystemDrive',
    'ComSpec',
    'PATHEXT',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'LANG',
  ])
    if (process.env[name]) env[name] = process.env[name];
  if (file === process.execPath && prefix.length && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  env.SUPERWIKI_COLLECTOR_API_KEY = key;
  if (runtime.wsl) env.WSLENV = 'SUPERWIKI_COLLECTOR_API_KEY/u';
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
          const detail = (
            out
              .split('\n')
              .filter((l) => l.includes('"error"'))
              .slice(-1)[0] ||
            stderr.trim().split('\n').at(-1) ||
            err.message
          ).replaceAll(key, '[redacted]');
          reject(Error('个人经验整合未完成，材料已保留，可重试。' + redact(detail).slice(0, 600)));
          return;
        }
        resolve(out);
      },
    );
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(prompt);
  });
  const operations: string[] = [];
  let summary = '',
    completed = false;
  let lastFailure = '';
  for (const line of stdout.split('\n').filter((l) => l.trim())) {
    const event = JSON.parse(line),
      item = event.item;
    if (event.type === 'turn.completed') completed = true;
    if (event.type !== 'item.completed' || !item) continue;
    if (item.type === 'command_execution' && item.exit_code !== 0)
      lastFailure = redact(String(item.aggregated_output ?? '').replaceAll(key, '[redacted]')).slice(-460);
    if (item.type === 'agent_message')
      summary = redact(String(item.text).replaceAll(key, '[redacted]')).slice(0, 4000);
    if (item.type === 'command_execution' && item.exit_code === 0)
      operations.push(redact(String(item.command).replaceAll(workspace, '.')).slice(0, 1800));
    if (item.type === 'file_change' && item.status !== 'failed')
      operations.push(
        ...(item.changes ?? []).map((c: { path: string }) => redact(c.path.replaceAll(workspace, '.'))),
      );
  }
  if (!completed || !summary || !operations.length)
    throw Error('模型未完成文件工具调查，已保留会话经验，可重试。' + (lastFailure || summary).slice(0, 460));
  return { summary, operations };
}
