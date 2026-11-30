import { app } from 'electron';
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
const cliRoot = path.join(app.isPackaged ? process.resourcesPath : dist, 'cli');
process.env.SUPERWIKI_CLI_ROOT ??= cliRoot;
process.env.SUPERWIKI_ASSETS_DIR ??= path.join(cliRoot, 'dist/assets');
process.env.SUPERWIKI_CURATOR_ENTRY ??= path.join(cliRoot, 'dist/curator.js');
if (process.env.SUPERWIKI_DESKTOP_DATA)
  app.setPath('userData', path.resolve(process.env.SUPERWIKI_DESKTOP_DATA));
declare const SUPERWIKI_PRODUCT_NAME: string;
declare const SUPERWIKI_APP_ID: string;
app.setName(SUPERWIKI_PRODUCT_NAME);
if (process.platform === 'win32') app.setAppUserModelId(SUPERWIKI_APP_ID);
