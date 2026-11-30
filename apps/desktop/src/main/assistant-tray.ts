import { basename } from 'node:path';
import { app, dialog, Menu, nativeImage, Tray } from 'electron';
import { configureMember } from '@superwiki/curator';
import trayIcon from './superwiki-tray.png?inline';
import trayIconRetina from './superwiki-tray@2x.png?inline';

const active = new Map<string, string>();
let tray: Tray | undefined;
let pending = Promise.resolve();

export function hasAssistantTray() {
  return Boolean(tray);
}

async function assistantTrayImage() {
  if (process.platform === 'win32') return app.getFileIcon(process.execPath, { size: 'small' });

  const image = nativeImage.createFromDataURL(trayIcon);
  image.addRepresentation({ scaleFactor: 2, dataURL: trayIconRetina });
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

export function updateAssistantTray(dir: string, repo: string, enabled: boolean, open: () => Promise<void>) {
  if (enabled) active.set(dir, repo);
  else active.delete(dir);
  pending = pending
    .catch(() => {})
    .then(async () => {
      if (!active.size) {
        tray?.destroy();
        tray = undefined;
        return;
      }
      if (!tray) {
        tray = new Tray(await assistantTrayImage());
        tray.setToolTip('SuperWiki 个人助手');
      }
      const projects = Array.from(active, ([dir, repo]) => ({ dir, repo, folder: basename(dir) }));
      tray.setContextMenu(
        Menu.buildFromTemplate([
          { label: '打开 SuperWiki', click: () => void open() },
          { type: 'separator' },
          ...projects.map((project) => {
            const sameRepo = projects.filter(({ repo }) => repo === project.repo);
            const sameFolder = sameRepo.filter(({ folder }) => folder === project.folder);
            let name = project.repo;
            if (sameRepo.length > 1) {
              name += ' · ' + (sameFolder.length > 1 ? project.dir : project.folder);
            }
            return {
              label: '关闭个人助手 · ' + name,
              toolTip: project.dir,
              click: async () => {
                try {
                  await configureMember(project.dir, false);
                  await updateAssistantTray(project.dir, project.repo, false, open);
                  if (!active.size) await open();
                } catch (e) {
                  dialog.showErrorBox('助手未关闭', String(e));
                }
              },
            };
          }),
        ]),
      );
    });
  return pending;
}
