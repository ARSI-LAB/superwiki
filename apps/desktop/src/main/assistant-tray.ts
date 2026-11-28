import { app, dialog, Menu, Tray } from 'electron';
import { configureMember } from '@superwiki/curator';

const active = new Map<string, string>();
let tray: Tray | undefined;
let pending = Promise.resolve();

export function hasAssistantTray() { return Boolean(tray); }

export function updateAssistantTray(dir: string, repo: string, enabled: boolean, open: () => Promise<void>) {
  if (enabled) active.set(dir, repo);
  else active.delete(dir);
  pending = pending.catch(() => {}).then(async () => {
    if (!active.size) {
      tray?.destroy(); tray = undefined;
      return;
    }
    if (!tray) {
      tray = new Tray(await app.getFileIcon(process.execPath, {size:'small'}));
      tray.setToolTip('SuperWiki · 项目自动化');
    }
    tray.setContextMenu(Menu.buildFromTemplate([
      { label:'打开 SuperWiki', click: () => void open() },
      { type:'separator' },
      ...Array.from(active, ([project, team]) => ({
        label:'关闭助手 · ' + team + ' · ' + project,
        click: async () => {
          try {
            await configureMember(project, false);
            await updateAssistantTray(project, team, false, open);
            if (!active.size) await open();
          } catch (e) { dialog.showErrorBox('助手未关闭', String(e)); }
        },
      })),
    ]));
  });
  return pending;
}
