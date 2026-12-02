import { app } from 'electron';
import type { DesktopUpdate, DesktopUpdateStatus } from '../shared.js';
import { checkMacUpdate } from './mac-updates.js';
import { checkWindowsUpdate } from './windows-updates.js';
import { createUpdateController, type FindUpdate } from './update-controller.js';

declare const SUPERWIKI_RELEASE_REPO: string;

const version = app.getVersion();
const platforms: Partial<Record<NodeJS.Platform, FindUpdate>> = {
  darwin: checkMacUpdate,
  win32: checkWindowsUpdate,
};
const findUpdate = app.isPackaged ? platforms[process.platform] : undefined;
let notify: ((update: DesktopUpdate) => void) | undefined;
const controller = createUpdateController(version, findUpdate, {
  autoDownload: process.platform === 'win32',
  changed: (update) => notify?.(update),
});

export const desktopUpdates = {
  ...controller,
  start(onUpdate: (update: DesktopUpdate) => void) {
    if (!findUpdate || notify) return;
    notify = onUpdate;
    const check = () => void controller.check();
    const initial = setTimeout(check, 5_000).unref();
    const periodic = setInterval(check, 60 * 60_000).unref();
    app.once('will-quit', () => {
      clearTimeout(initial);
      clearInterval(periodic);
    });
  },
  status(): DesktopUpdateStatus {
    if (findUpdate) return controller.status();
    return {
      version,
      phase: 'unavailable',
      reason: app.isPackaged ? '当前平台请手动更新' : '源码运行 · 请在安装版中检查更新',
      releasesUrl: `https://github.com/${SUPERWIKI_RELEASE_REPO}/releases`,
    };
  },
};
