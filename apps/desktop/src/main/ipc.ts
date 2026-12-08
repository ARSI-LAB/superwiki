import { withProjectSelection } from '@superwiki/core';
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import { ensureToolPath } from './environment.js';
import type { DesktopHandlers, DesktopRequests, ProjectSelection } from '../shared.js';

type Channel = keyof DesktopRequests;
const workspaceChanges = new Set<Channel>([
  'setAppearance',
  'create',
  'initialize',
  'addWikiProject',
  'join',
  'openDirectory',
  'switchProject',
  'removeProject',
]);

interface ProjectSession {
  window(): BrowserWindow | null;
  pageUrl: string;
  session(): string;
  selection(): ProjectSelection | null;
  checkSession(expected: unknown): void;
  withSettings<T>(action: () => T | Promise<T>): Promise<T>;
}

export function registerDesktopRequests(project: ProjectSession, handlers: DesktopHandlers) {
  function checkSender(event: IpcMainInvokeEvent) {
    const contents = project.window()?.webContents;
    if (
      !contents ||
      event.sender !== contents ||
      event.senderFrame !== contents.mainFrame ||
      event.senderFrame.url !== project.pageUrl
    )
      throw Error('未知页面。');
  }
  ipcMain.handle('superwiki:session', (event) => {
    checkSender(event);
    return project.session();
  });
  function register<K extends Channel>(channel: K) {
    ipcMain.handle(
      'superwiki:' + channel,
      async (event, expected: unknown, ...args: Parameters<DesktopRequests[K]>) => {
        checkSender(event);
        if (
          channel !== 'home' &&
          channel !== 'appearance' &&
          channel !== 'setAppearance' &&
          channel !== 'enableCloseGuard' &&
          channel !== 'closeAfterSave' &&
          channel !== 'cancelClose'
        )
          await ensureToolPath();
        const invoke = () => {
          project.checkSession(expected);
          const bound = project.selection();
          const call = () => handlers[channel](...args);
          return bound && !workspaceChanges.has(channel) ? withProjectSelection(bound, call) : call();
        };
        return workspaceChanges.has(channel) ? project.withSettings<unknown>(invoke) : invoke();
      },
    );
  }
  for (const channel of Object.keys(handlers) as Channel[]) register(channel);
}
