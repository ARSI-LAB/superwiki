import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function compileWindowsFixture(target, source) {
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework/v4.0.30319/csc.exe');
  execFileSync(compiler, ['/nologo', '/target:exe', '/out:' + target, fileURLToPath(source)], {
    windowsHide: true,
  });
}

// The same ESM fixture handles requests from CLI, Electron and detached workers.
export async function installGh(bin, source) {
  const windows = process.platform === 'win32';
  const script = source instanceof URL ? 'await import(' + JSON.stringify(source.href) + ');' : source;
  await writeFile(path.join(bin, windows ? 'gh.mjs' : 'gh'), '#!/usr/bin/env node\n' + script + '\n', {
    mode: 0o755,
  });
  if (windows) {
    compileWindowsFixture(path.join(bin, 'gh.exe'), new URL('./GhLauncher.cs', import.meta.url));
  }
}
