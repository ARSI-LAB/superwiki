import { basename } from 'node:path';
import { app, dialog, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import { reviewScope, type Settings } from './settings.js';
import trayWindows from './superwiki-tray-win.png?inline';
import { ensureToolPath } from './environment.js';
import { findBinding, matchesSelection, withProjectSelection } from '@superwiki/core';
import {
  configureMember,
  memberStatus,
  curatorStatus,
  startCurator,
  controlCurator,
  toggleCuratorTask,
} from '@superwiki/curator';
import trayIcon from './superwiki-tray.png?inline';
import trayIconRetina from './superwiki-tray@2x.png?inline';

export const keepWindowInTray = process.platform === 'win32' || process.platform === 'darwin';

function assistantTrayImage() {
  if (process.platform === 'win32') return nativeImage.createFromDataURL(trayWindows);

  const image = nativeImage.createFromDataURL(trayIcon);
  image.addRepresentation({ scaleFactor: 2, dataURL: trayIconRetina });
  if (process.platform === 'darwin') image.setTemplateImage(true);
  return image;
}

type Team = { repo: string; projectId: string; dirs: string[] };

export function assistantTray(settings: () => Settings, open: () => Promise<void>) {
  let tray: Tray | undefined;
  let contextMenu: Menu;
  let signature = '';
  let refreshing: Promise<void> | undefined;
  let again = false;
  let active = false;

  function action(team: Team, fn: () => Promise<unknown>) {
    return async () => {
      try {
        if (!settings().teams.some((t) => t.repo === team.repo && t.projectId === team.projectId))
          throw Error('该 Wiki 已从工作台移除');
        await ensureToolPath();
        await fn();
      } catch (error) {
        signature = '';
        dialog.showErrorBox('自动化操作失败', String(error));
      } finally {
        await refresh();
      }
    };
  }
  async function update() {
    const rows = await Promise.all(
      settings().teams.map(async (team) => {
        const state = await curatorStatus(team.repo, team).catch(() => null);
        const members = (
          await Promise.all(
            team.dirs.map(async (dir) => {
              try {
                const binding = await findBinding(dir);
                if (!binding?.memberLogin || !matchesSelection(binding, { ...team, dir })) return;
                const selection = { ...team, dir, memberLogin: binding.memberLogin };
                const { config } = await withProjectSelection(selection, () => memberStatus(dir));
                return { dir, memberLogin: binding.memberLogin, enabled: config.enabled };
              } catch {
                return;
              }
            }),
          )
        ).filter((member) => member !== undefined);
        return {
          team,
          members,
          running: state?.running,
          stopping: Boolean(state?.stopping),
          once: Boolean(state?.scanningOnce),
          tasks: state?.tasks,
        };
      }),
    );
    active = rows.some((row) => row.running || row.members.some((member) => member.enabled));
    const next = JSON.stringify(rows);
    if (next === signature) return;
    if (!keepWindowInTray && !rows.length) {
      tray?.destroy();
      tray = undefined;
      signature = next;
      return;
    }
    if (!tray) {
      tray = new Tray(assistantTrayImage());
      tray.on('click', () => void open());
      if (process.platform === 'darwin') tray.on('right-click', () => tray?.popUpContextMenu(contextMenu));
    }
    tray.setToolTip('SuperWiki 自动化');
    const menu: MenuItemConstructorOptions[] = [{ label: '打开 SuperWiki', click: () => void open() }];
    for (const { team, members, running, stopping, once, tasks } of rows) {
      menu.push({ type: 'separator' }, { label: team.repo + ' / ' + team.projectId, enabled: false });
      for (const { dir, memberLogin, enabled } of members) {
        const folder = basename(dir);
        const suffix =
          members.length > 1
            ? ' · ' + (members.filter((m) => basename(m.dir) === folder).length > 1 ? dir : folder)
            : '';
        menu.push({
          label: '个人自动化' + suffix,
          type: 'checkbox',
          checked: enabled,
          toolTip: dir,
          click: action(team, async () => {
            if (
              !settings()
                .teams.find((t) => t.repo === team.repo && t.projectId === team.projectId)
                ?.dirs.includes(dir)
            )
              throw Error('本地目录的绑定已更改');
            await withProjectSelection({ ...team, dir, memberLogin }, () => configureMember(dir, !enabled));
          }),
        });
      }
      if (!tasks) {
        menu.push({ label: '团队自动化 · 状态不可用', enabled: false });
        continue;
      }
      menu.push({
        label: '团队自动化 · ' + (stopping ? '正在停止' : running ? '运行中' : '已关闭'),
        submenu: [
          {
            label: running ? '关闭团队自动化' : '开启团队自动化',
            enabled: !stopping && !once && (running || Object.values(tasks).some(Boolean)),
            click: action(team, async () => {
              if (running) await controlCurator(team.repo, 'stop', team);
              else await startCurator(team.repo, team);
            }),
          },
          { type: 'separator' },
          ...(['submission', 'dreaming', 'bounty', 'reviewSkill'] as const).map((kind) => ({
            type: 'checkbox' as const,
            label:
              kind === 'reviewSkill'
                ? '自动改进代码审查规则'
                : kind === 'submission'
                  ? '自动合入成员 PR'
                  : kind === 'dreaming'
                    ? '自动整理团队知识库'
                    : '自动跟进提问',
            checked: running && tasks[kind],
            enabled: !stopping && !once,
            click: action(team, async () => {
              await toggleCuratorTask(
                team.repo,
                kind,
                !(running && tasks[kind]),
                reviewScope(settings(), team.repo, team.projectId),
              );
            }),
          })),
        ],
      });
    }
    menu.push({ type: 'separator' }, { label: '退出', click: () => app.quit() });
    contextMenu = Menu.buildFromTemplate(menu);
    if (process.platform !== 'darwin') tray.setContextMenu(contextMenu);
    signature = next;
  }
  function refresh(): Promise<void> {
    again = true;
    refreshing ??= (async () => {
      do {
        again = false;
        await update();
      } while (again);
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }
  return { refresh, active: () => active };
}
