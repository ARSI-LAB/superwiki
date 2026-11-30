import { basename } from 'node:path';
import { app, dialog, Menu, nativeImage, Tray } from 'electron';
import { configureMember } from '@superwiki/curator';
import trayIcon from './superwiki-tray.png?inline';
import trayIconRetina from './superwiki-tray@2x.png?inline';

const active = new Map<string, string>();
let tray: Tray | undefined;
let menu: Menu;
let pending = Promise.resolve();
export const keepWindowInTray = process.platform === 'win32' || process.platform === 'darwin';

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
  return refreshTray(open);
}

export function refreshTray(open: () => Promise<void>) {
  pending = pending
    .catch(() => {})
    .then(async () => {
      if (!keepWindowInTray && !active.size) {
        tray?.destroy();
        tray = undefined;
        return;
      }
      if (!tray) {
        tray = new Tray(await assistantTrayImage());
        tray.setToolTip('SuperWiki');
        tray.on('click', () => void open());
        if (process.platform === 'darwin') {
          // A permanently attached macOS menu consumes the primary click.
          tray.on('right-click', () => tray?.popUpContextMenu(menu));
        }
      }
      const projects = Array.from(active, ([dir, repo]) => ({ dir, repo, folder: basename(dir) }));
      menu = Menu.buildFromTemplate([
        { label: '打开 SuperWiki', click: () => void open() },
        ...(projects.length ? [{ type: 'separator' as const }] : []),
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
                if (!keepWindowInTray && !active.size) await open();
              } catch (e) {
                dialog.showErrorBox('助手未关闭', String(e));
              }
            },
          };
        }),
        { type: 'separator' },
        { label: '退出', click: () => app.quit() },
      ]);
      if (process.platform !== 'darwin') tray.setContextMenu(menu);
    });
  return pending;
}
