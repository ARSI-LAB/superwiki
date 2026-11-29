import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const workspace = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const desktop = path.join(workspace, 'apps/desktop');
const require = createRequire(path.join(desktop, 'package.json'));
const { _electron: electron } = require('playwright-core');
const runtime = require('electron');

export async function launchDesktop({ data, executable, env = {} }) {
  if (!data || !path.isAbsolute(data)) throw Error('请指定独立 userData 的绝对路径。');
  const app = await electron.launch({
    executablePath: executable || runtime,
    args: executable ? [] : [desktop],
    env: { ...process.env, ...env, SUPERWIKI_DESKTOP_DATA: data },
    timeout: 35_000,
  });
  try {
    const page = await app.firstWindow({ timeout: 35_000 });
    page.setDefaultTimeout(40_000);
    await page.locator('#app h1').first().waitFor();
    return { app, page };
  } catch (error) {
    await app.close();
    throw error;
  }
}
