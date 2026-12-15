// This entry has no third-party imports. Dependencies are installed only for an explicitly started job.
import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { atomicJson, readJson } from './src/ingest/common.mjs';

const [action, dir] = process.argv.slice(2);
const source = fileURLToPath(new URL('./', import.meta.url));
const stateFile = join(dir, 'job.json');
// Parent first persists the job pointer and PID under its per-team lock.
const started = await new Promise((resolve) => {
  process.once('message', resolve);
  process.once('disconnect', () => resolve(false));
});
if (!started) process.exit(1);
if (process.connected) process.disconnect();
const job = await readJson(stateFile);
try {
  const bundled = (await readFile(join(source, 'version.txt'), 'utf8')).trim();
  const fingerprint = action === 'publish' ? job.engine : bundled;
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('检视引擎版本无效。');
  const runtime = join(dirname(dirname(dir)), 'runtime', fingerprint);
  job.engine = fingerprint;
  await atomicJson(stateFile, job);
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  const ready = join(runtime, '.installed');
  if (
    !(await access(ready).then(
      () => true,
      () => false,
    ))
  ) {
    if (fingerprint !== bundled) throw Error('生成这个候选的运行环境已移除，请重新评测。');
    await cp(source, runtime, { recursive: true });
    await cp(join(runtime, 'runtime-lock.yaml'), join(runtime, 'pnpm-lock.yaml'));
    // The Windows shell only receives this fixed command. All user input travels in files.
    const windows = process.platform === 'win32';
    try {
      execFileSync(
        windows ? 'cmd.exe' : 'pnpm',
        windows ? ['/d', '/c', 'pnpm install --frozen-lockfile'] : ['install', '--frozen-lockfile'],
        { cwd: runtime, stdio: 'inherit', windowsHide: true, timeout: 15 * 60_000 },
      );
    } catch (error) {
      if (error.code === 'ENOENT' || (windows && error.status === 9009))
        throw Error('检视 Skill 首次运行需要 pnpm，请安装并将其加入 PATH 后重试。', { cause: error });
      throw error;
    }
    await writeFile(ready, fingerprint);
  }
  process.chdir(runtime);
  await import(pathToFileURL(join(runtime, 'scripts/run.mjs')).href);
  await atomicJson(stateFile, {
    ...job,
    phase: (await readJson(join(dir, 'published.json')))
      ? 'published'
      : (await readJson(join(dir, 'outcome.json'))).phase,
  });
} catch (error) {
  console.error(error);
  await atomicJson(stateFile, {
    ...job,
    phase: (await readJson(join(dir, 'outcome.json')))?.phase === 'ready' ? 'ready' : 'failed',
    error: String(error.message).split('\n')[0].slice(0, 500),
  });
  process.exitCode = 1;
}
