import updaterPackage from 'electron-updater';
import type { UpdateOffer } from './update-controller.js';

export async function checkWindowsUpdate(): Promise<UpdateOffer | undefined> {
  const updater = updaterPackage.autoUpdater;
  // The controller starts the download after attaching its progress listener.
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  const result = await updater.checkForUpdates();
  if (!result) throw Error('当前安装版无法检查更新。');
  if (!result.isUpdateAvailable) return;
  return {
    version: result.updateInfo.version,
    async download(progress) {
      const report = ({ percent }: { percent: number }) => progress(percent);
      updater.on('download-progress', report);
      try {
        await updater.downloadUpdate();
      } finally {
        updater.off('download-progress', report);
      }
      return {
        phase: 'ready',
        install(onError) {
          // quitAndInstall reports installer launch errors via an event, including after this call returns.
          updater.once('error', onError);
          try {
            updater.quitAndInstall(true, true);
          } catch (error) {
            updater.off('error', onError);
            throw error;
          }
        },
      };
    },
  };
}
