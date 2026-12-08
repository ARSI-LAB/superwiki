import { execFile } from 'node:child_process';
import { isAbsolute, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { codexCommand } from '@superwiki/core';

const exec = promisify(execFile);
export async function personalRuntime(directory: string, signal?: AbortSignal, nativeOnly = false) {
  // An explicit installation can point to the executable or the official npm launcher.
  const installed = process.env.SUPERWIKI_COLLECTOR_CODEX_BIN;
  if (installed && !isAbsolute(installed)) throw Error('Collector 的 Codex CLI 路径必须是绝对路径。');
  const native = () => ({
    ...(!installed
      ? codexCommand()
      : installed.endsWith('.js') || installed.endsWith('.cjs')
        ? { file: process.execPath, prefix: [installed] }
        : { file: installed, prefix: [] }),
    workspace: directory,
    join,
    wsl: false,
    readable: [] as string[],
  });
  if (nativeOnly || (process.platform !== 'win32' && process.platform !== 'linux') || installed)
    return native();
  // Current Windows token sandboxes require host-root read access. Prefer Linux's split read/write profile.
  const distribution = process.env.SUPERWIKI_COLLECTOR_WSL_DISTRO;
  const flags = [
    ...(distribution ? ['--distribution', distribution] : []),
    '--cd',
    directory,
    '--exec',
    'sh',
    '-lc',
  ];
  const find = [
    'tool=$(command -v codex) || tool="$HOME/.local/share/superwiki/codex-runtime/node_modules/.bin/codex"',
    'test -x "$tool" || exit 1',
    'tool=$(readlink -f "$tool")',
    'case "$tool" in *.js) vendor=$(dirname "$(dirname "$(dirname "$tool")")"); for bin in "$vendor"/codex-linux-*/vendor/*/bin/codex "$vendor"/codex/vendor/*/bin/codex; do if test -x "$bin"; then tool="$bin"; break; fi; done;; esac',
    'printf "%s\\\\n%s\\\\n" "$PWD" "$tool"',
  ].join('; ');
  if (process.platform === 'linux') {
    const { stdout } = await exec('sh', ['-c', find], { cwd: directory, timeout: 12000, signal });
    const tool = stdout.trim().split(/\r?\n/).at(-1);
    if (!tool || !posix.isAbsolute(tool)) throw Error('无法定位 Linux 版 Codex CLI。');
    return { ...native(), file: tool, readable: [tool] };
  }
  try {
    const { stdout } = await exec('wsl.exe', [...flags, find], { windowsHide: true, timeout: 12000, signal });
    const [workspace, tool] = stdout.trim().split(/\r?\n/).slice(-2);
    if (!posix.isAbsolute(workspace) || !posix.isAbsolute(tool)) throw Error('无法定位 Linux 版 Codex。');
    return {
      file: 'wsl.exe',
      prefix: [...flags, 'exec "$@"', 'superwiki', tool],
      workspace,
      join: posix.join,
      wsl: true,
      readable: [tool],
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (distribution) throw Error('指定的 WSL 发行版中缺少可用的 Linux 版 Codex CLI。', { cause: error });
    return native();
  }
}

export function agentEnvironment(file: string, account: boolean) {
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
  if (file === process.execPath && process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
  if (account) {
    for (const name of [
      'CODEX_HOME',
      'HTTPS_PROXY',
      'HTTP_PROXY',
      'ALL_PROXY',
      'NO_PROXY',
      'SSL_CERT_FILE',
      'NODE_EXTRA_CA_CERTS',
      'XDG_RUNTIME_DIR',
      'DBUS_SESSION_BUS_ADDRESS',
      'XDG_CONFIG_HOME',
    ])
      if (process.env[name]) env[name] = process.env[name];
  }
  return env;
}
