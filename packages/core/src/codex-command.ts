import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

export function codexCommand(): { file: string; prefix: string[] } {
  if (process.platform !== 'win32') return { file: 'codex', prefix: [] };
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(dir)) continue;
    const executable = join(dir, 'codex.exe');
    if (existsSync(executable)) return { file: executable, prefix: [] };
    const root = join(dir, 'node_modules', '@openai', 'codex');
    const script = join(root, 'bin', 'codex.js');
    if (!existsSync(join(dir, 'codex.cmd')) || !existsSync(script)) continue;
    // The npm launcher spawns a console process without windowsHide. Launch
    // the packaged executable directly so Windows applies our window flags.
    const arch = process.arch;
    if (arch === 'x64' || arch === 'arm64') {
      let vendor = join(root, 'vendor');
      try {
        const manifest = createRequire(script).resolve('@openai/codex-win32-' + arch + '/package.json');
        vendor = join(dirname(manifest), 'vendor');
      } catch {
        // Older releases bundle vendor in the launcher package.
      }
      const target = arch === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc';
      for (const folder of ['bin', 'codex']) {
        const binary = join(vendor, target, folder, 'codex.exe');
        if (existsSync(binary)) return { file: binary, prefix: [] };
      }
    }
    return { file: process.execPath, prefix: [script] };
  }
  throw new Error(
    '找不到 Agent CLI。请确认已安装项目使用的 Agent CLI，并将其可执行文件所在目录加入 PATH 后重试。',
  );
}
