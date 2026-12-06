import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export const defaultModel = process.env.CC_MEMORY_MODEL || 'gpt-6.2-sol';
export const defaultEffort = process.env.CC_MEMORY_EFFORT || 'xhigh';

export const gitEnvironment = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'credential.helper',
  GIT_CONFIG_VALUE_0: '',
};

function launcher() {
  if (process.platform !== 'win32') return ['codex'];
  for (const dir of process.env.PATH.split(delimiter).filter(Boolean)) {
    const exe = resolve(dir, 'codex.exe');
    if (existsSync(exe)) return [exe];
    const shim = resolve(dir, 'node_modules/@openai/codex/bin/codex.js');
    if (existsSync(shim)) return [process.execPath, shim];
  }
  throw new Error('Install the Codex CLI and sign in before starting.');
}

export async function codexJson({
  prompt,
  schema,
  cwd,
  signal,
  timeoutMs = 900000,
  model = defaultModel,
  effort = defaultEffort,
}) {
  const dir = await mkdtemp(join(tmpdir(), 'cc-memory-codex-'));
  try {
    const schemaPath = join(dir, 'schema.json'),
      output = join(dir, 'result.json');
    await writeFile(schemaPath, JSON.stringify(schema));
    const emptyGh = join(dir, 'gh');
    const cliWorkspace = cwd ?? join(dir, 'empty');
    await Promise.all([mkdir(emptyGh), mkdir(cliWorkspace, { recursive: true })]);
    const allow =
      /^(PATH|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|TMP|TEMP|TMPDIR|LANG|LC_ALL|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|CODEX_HOME|HOMEDRIVE|HOMEPATH|PROGRAMFILES(?:\(X86\))?|PROGRAMDATA)$/i;
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => allow.test(k)));
    env.GH_CONFIG_DIR = emptyGh;
    Object.assign(env, gitEnvironment);
    const [file, ...prefix] = launcher();
    const args = [
      ...prefix,
      '--ask-for-approval',
      'never',
      'exec',
      '--ignore-user-config',
      '--ignore-rules',
      '--ephemeral',
      '--skip-git-repo-check',
      '-m',
      model,
      '-c',
      'model_reasoning_effort=' + JSON.stringify(effort),
      '-c',
      'project_doc_max_bytes=0',
      '-c',
      'default_permissions="cc_memory"',
      '-c',
      'permissions.cc_memory.filesystem={":minimal"="read",":workspace_roots"="read"}',
      '-c',
      'web_search="disabled"',
      '--enable',
      'skip_host_skill_discovery',
    ];
    for (const feature of [
      ...(cwd ? [] : ['shell_tool', 'unified_exec']),
      'view_image',
      'apps',
      'plugins',
      'browser_use',
      'computer_use',
      'image_generation',
      'memories',
      'multi_agent',
      'multi_agent_v2',
      'code_mode',
    ])
      args.push('--disable', feature);
    if (process.platform === 'win32') args.push('-c', 'windows.sandbox="unelevated"');
    args.push('--cd', cliWorkspace, '--output-schema', schemaPath, '--output-last-message', output, '-');
    await new Promise((ok, fail) => {
      const child = execFile(
        file,
        args,
        { cwd: dir, env, windowsHide: true, signal, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
        (error, _stdout, stderr) => {
          if (!error) return ok();
          // Keep prompts and transcript material out of diagnostics.
          const kind = /quota|rate limit/i.test(stderr)
            ? 'quota'
            : /authentica|unauthorized/i.test(stderr)
              ? 'authentication'
              : /invalid.*schema|invalid_json_schema/i.test(stderr)
                ? 'output schema'
                : /model.*(unavailable|not found|not supported)/i.test(stderr)
                  ? 'model unavailable'
                  : 'execution';
          fail(new Error('Codex ' + kind + ' failed (' + (error.code ?? error.signal ?? 'unknown') + ').'));
        },
      );
      child.stdin.on('error', (err) => {
        if (err.code !== 'EPIPE') fail(err);
      });
      child.stdin.end(prompt);
    });
    return JSON.parse(await readFile(output, 'utf8'));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
