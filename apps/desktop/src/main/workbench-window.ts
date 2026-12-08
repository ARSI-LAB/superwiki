import { app, BrowserWindow, dialog, nativeTheme } from 'electron';
import path from 'node:path';
import { appIcon } from './app-icon.js';
import { keepWindowInTray } from './assistant-tray.js';
import { backgroundTest, dist, pageUrl } from './runtime.js';
import { desktopUpdates } from './updates.js';

export function createWorkbenchWindow() {
  let window: BrowserWindow | null = null;
  let guardClose = false;
  let quitAfterSave = false;
  let waitingForSave = false;
  app.on('before-quit', () => {
    quitAfterSave = true;
  });

  async function openWindow() {
    if (!window) await createWindow();
    if (backgroundTest) return;
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
  }
  function titleBarColors() {
    return nativeTheme.shouldUseDarkColors
      ? { color: '#20252d', symbolColor: '#eef2f6' }
      : { color: '#eef0f5', symbolColor: '#222936' };
  }
  const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#191d23' : '#fbfcfc');
  async function createWindow() {
    window = new BrowserWindow({
      show: !backgroundTest,
      focusable: !backgroundTest,
      width: 1150,
      height: 800,
      minWidth: 760,
      minHeight: 520,
      title: 'SuperWiki',
      icon: appIcon,
      backgroundColor: backgroundColor(),
      titleBarStyle:
        process.platform === 'win32' ? 'hidden' : process.platform === 'darwin' ? 'hiddenInset' : 'default',
      titleBarOverlay: process.platform === 'win32' && {
        ...titleBarColors(),
        height: 40,
      },
      webPreferences: {
        backgroundThrottling: !backgroundTest,
        preload: path.join(dist, '../preload/preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
      window.webContents.on('console-message', (details) => {
        if (details.level === 'error') console.error('[renderer]', details.message);
      });
      // A concurrent preload rebuild replaces the document that was asked to flush.
      // Request a normal close again so the new document can run its own save guard.
      window.webContents.on('did-finish-load', () => {
        if (waitingForSave && quitAfterSave) window?.close();
      });
    }
    const contents = window.webContents;
    contents.on('before-input-event', (event, key) => {
      if (
        key.type !== 'keyDown' ||
        !(key.control || key.meta) ||
        key.alt ||
        !['+', '=', '-', '0'].includes(key.key)
      )
        return;
      event.preventDefault();
      contents.setZoomFactor(
        key.key === '0'
          ? 1
          : Math.min(1.6, Math.max(0.8, contents.getZoomFactor() + (key.key === '-' ? -0.1 : 0.1))),
      );
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== pageUrl) event.preventDefault();
    });
    // A full reload discards the previous document's close listener.
    window.webContents.on('did-navigate', () => {
      guardClose = false;
    });
    window.on('close', (event) => {
      if (desktopUpdates.status()?.phase === 'installing' || window?.webContents.isCrashed()) return;
      if (guardClose) {
        event.preventDefault();
        waitingForSave = true;
        window?.webContents.send('superwiki:flush-before-close');
      } else if (keepWindowInTray && !quitAfterSave) {
        event.preventDefault();
        window?.hide();
      }
    });
    function updateWindowColors() {
      window?.setBackgroundColor(backgroundColor());
      if (process.platform === 'win32') window?.setTitleBarOverlay(titleBarColors());
    }
    nativeTheme.on('updated', updateWindowColors);
    window.on('closed', () => {
      nativeTheme.off('updated', updateWindowColors);
      waitingForSave = false;
      guardClose = false;
      window = null;
    });
    await window.loadURL(pageUrl);
  }

  return {
    current: () => window,
    get quitting() {
      return quitAfterSave;
    },
    create: createWindow,
    open: openWindow,
    requests: {
      chooseDirectory: async () => {
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, {
          title: '选择本地代码项目',
          properties: ['openDirectory'],
        });
        return result.canceled ? null : result.filePaths[0];
      },
      enableCloseGuard: () => {
        guardClose = true;
      },
      cancelClose: () => {
        waitingForSave = false;
        quitAfterSave = false;
        void openWindow();
      },
      closeAfterSave: () => {
        if (!waitingForSave) return;
        waitingForSave = false;
        if (keepWindowInTray && !quitAfterSave) {
          window?.hide();
          return;
        }
        guardClose = false;
        setImmediate(() => (quitAfterSave ? app.quit() : window?.close()));
      },
    },
  };
}
