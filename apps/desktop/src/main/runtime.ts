import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const dist = path.dirname(fileURLToPath(import.meta.url));
export const backgroundTest = process.env.SUPERWIKI_TEST_BACKGROUND === '1';
if (backgroundTest && process.platform === 'darwin') app.setActivationPolicy('accessory');
const page = path.join(dist, '../renderer', 'index.html');
const devServer =
  !app.isPackaged && process.env.ELECTRON_RENDERER_URL ? new URL(process.env.ELECTRON_RENDERER_URL) : null;
if (devServer && (devServer.protocol !== 'http:' || devServer.hostname !== '127.0.0.1'))
  throw Error('开发窗口只允许连接本机 Vite 服务。');
export const pageUrl = devServer?.href ?? pathToFileURL(page).href;
process.env.SUPERWIKI_CLI_ROOT ??= path.join(dist, 'cli');
process.env.SUPERWIKI_ASSETS_DIR ??= path.join(dist, 'cli/dist/assets');
process.env.SUPERWIKI_CURATOR_ENTRY ??= path.join(dist, 'cli/dist/curator.js');
if (process.env.SUPERWIKI_DESKTOP_DATA)
  app.setPath('userData', path.resolve(process.env.SUPERWIKI_DESKTOP_DATA));
app.setName('SuperWiki');
if (process.platform === 'win32') app.setAppUserModelId(process.execPath);
// Finder starts applications without the user's terminal PATH.
if (process.platform === 'darwin') {
  try {
    const loginPath =
      execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printenv PATH'], {
        encoding: 'utf8',
        timeout: 4_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .trim()
        .split('\n')
        .at(-1) || '';
    process.env.PATH = [
      ...new Set(
        [
          ...(process.env.PATH || '').split(':'),
          ...loginPath.split(':'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.join(homedir(), '.local/bin'),
        ].filter(Boolean),
      ),
    ].join(':');
  } catch {
    /* Existing PATH is available to adapters even if a login shell cannot start. */
  }
}
