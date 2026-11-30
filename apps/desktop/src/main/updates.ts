import { macUpdates } from './mac-updates.js';
import { app } from 'electron';
import updaterPackage from 'electron-updater';
import type { AppUpdater } from 'electron-updater';
import type { DesktopUpdate, DesktopUpdateStatus } from '../shared.js';

declare const SUPERWIKI_RELEASE_REPO: string;

let updater: AppUpdater | undefined;
let state: DesktopUpdate = { version: app.getVersion(), phase: 'idle' };
function supported() {
  return app.isPackaged && process.platform === 'win32';
}
function failed(error: unknown) {
  state = {
    version: state.version,
    phase: 'error',
    error: error instanceof Error ? error.message : String(error),
  };
}
function client() {
  if (!supported()) throw Error('请在 Windows 安装版中检查更新。');
  if (updater) return updater;
  updater = updaterPackage.autoUpdater;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.on('error', failed);
  updater.on('download-progress', ({ percent }) => {
    if (state.phase === 'downloading') state = { ...state, percent: Math.round(percent) };
  });
  return updater;
}
const windowsUpdates = {
  status: () => (supported() ? state : null),
  async check() {
    if (!['idle', 'current', 'error'].includes(state.phase)) return state;
    state = { version: state.version, phase: 'checking' };
    try {
      const result = await client().checkForUpdates();
      if (!result) throw Error('当前安装版无法检查更新。');
      state = result.isUpdateAvailable
        ? { version: state.version, phase: 'available', nextVersion: result.updateInfo.version }
        : { version: state.version, phase: 'current' };
    } catch (error) {
      failed(error);
    }
    return state;
  },
  async download() {
    if (state.phase !== 'available') return state;
    state = { ...state, phase: 'downloading', percent: 0 };
    try {
      await client().downloadUpdate();
      state = { ...state, phase: 'ready' };
    } catch (error) {
      failed(error);
    }
    return state;
  },
  install() {
    if (state.phase !== 'ready') throw Error('请先下载更新。');
    state = { ...state, phase: 'installing' };
    client().quitAndInstall(true, true);
  },
};

const platformUpdates = process.platform === 'darwin' ? macUpdates : windowsUpdates;
export const desktopUpdates = {
  ...platformUpdates,
  status(): DesktopUpdateStatus {
    return (
      platformUpdates.status() ?? {
        version: app.getVersion(),
        phase: 'unavailable',
        reason: app.isPackaged ? '当前平台请手动更新' : '源码运行 · 请在安装版中检查更新',
        releasesUrl: `https://github.com/${SUPERWIKI_RELEASE_REPO}/releases`,
      }
    );
  },
  install: windowsUpdates.install,
  reveal: macUpdates.reveal,
};
