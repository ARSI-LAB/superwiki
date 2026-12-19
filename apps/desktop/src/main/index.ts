import { app, clipboard, dialog, Menu, nativeTheme, powerMonitor, shell } from 'electron';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import * as personal from '@superwiki/collector';
import * as core from '@superwiki/core';
import { resumeCurator, resumeMember } from '@superwiki/curator';
import { activityRefreshMs, type ProjectSelection } from '../shared.js';
import { createActivityFeed } from './activity-feed.js';
import { agentEdits } from './agent-edits.js';
import { appIcon } from './app-icon.js';
import { assistantRequests } from './assistant-requests.js';
import { assistantTray } from './assistant-tray.js';
import { draftFileDiffs } from './draft-diff.js';
import { DraftShares } from './draft-shares.js';
import { environmentDiagnostics, ensureToolPath } from './environment.js';
import { githubUrl } from './github-url.js';
import { registerDesktopRequests } from './ipc.js';
import { projectRequests, verifySelection } from './project-requests.js';
import { readAppearance } from './settings.js';
import { pageUrl } from './runtime.js';
import { desktopUpdates } from './updates.js';
import { createWorkbenchWindow } from './workbench-window.js';
import { createWorkspaceSession } from './workspace-session.js';

const storeFile = path.join(app.getPath('userData'), 'project-workspaces.json');
const session = createWorkspaceSession(storeFile, () => {
  feed.reset();
  shares.invalidatePreview();
  edits.clear();
});
const { current, checkSession, withSettings } = session;
const workbench = createWorkbenchWindow();
const tray = assistantTray(() => session.settings, workbench.open);
const refreshTray = () => tray.refresh().catch((error) => console.warn('菜单栏状态未更新', String(error)));
async function persist(next: typeof session.settings, memberLogin?: string) {
  await session.persist(next, memberLogin);
  await refreshTray();
}
const feed = createActivityFeed(path.dirname(storeFile), session, (activity) => {
  const window = workbench.current();
  if (window && !window.webContents.isDestroyed())
    window.webContents.send('superwiki:personal-activity', session.id, activity);
});
const shares = new DraftShares(
  () => session.selection,
  () => {
    const window = workbench.current();
    if (window && !window.webContents.isDestroyed())
      window.webContents.send('superwiki:shares', session.id, shares.list());
  },
);
const edits = agentEdits(session);

function register() {
  registerDesktopRequests(
    {
      window: workbench.current,
      pageUrl,
      session: () => session.id,
      selection: () => session.selection,
      checkSession,
      withSettings,
    },
    {
      ...workbench.requests,
      ...projectRequests(session, persist),
      ...assistantRequests(session, refreshTray, workbench.current),
      ...edits.requests,
      appearance: () => session.settings.appearance,
      setAppearance: async (value) => {
        const appearance = readAppearance(value);
        await session.persist({ ...session.settings, appearance });
        nativeTheme.themeSource = appearance;
      },
      desktopUpdate: desktopUpdates.status,
      checkDesktopUpdate: desktopUpdates.check,
      downloadDesktopUpdate: desktopUpdates.download,
      revealDesktopUpdate: desktopUpdates.reveal,
      installDesktopUpdate: desktopUpdates.install,
      diagnostics: environmentDiagnostics,
      draftListing: () => personal.draftListing(current()),
      createExampleDraft: async () => {
        const draft = await personal.saveDraft(
          current(),
          'experience-' + randomUUID(),
          core.exampleDraftBody,
        );
        return draft.file;
      },
      draft: (file) => personal.readDraft(current(), file),
      save: async (file, body, previous) => {
        if (typeof previous !== 'string') throw Error('缺少草稿的原始版本，请重新载入草稿。');
        await personal.saveDraft(current(), file, body, previous);
      },
      trashDraft: (file, previous, attachments) =>
        personal.trashDraft(current(), file, previous, (target) => shell.trashItem(target), attachments),
      draftDiff: async (file) => draftFileDiffs(await personal.localDraftPreview(current(), file)),
      preview: async (file) => {
        const started = session.id;
        const result = await personal.preview(current(), file);
        const diff = await draftFileDiffs(result);
        checkSession(started);
        return { ...shares.remember(result), diff };
      },
      startShare: (token) => shares.start(token),
      shares: () => shares.list(),
      dismissShare: (token) => shares.dismiss(token),
      openKnowledgeFolder: async () => {
        const { snapshot } = await core.getProject(current());
        if (!snapshot) throw Error('请先同步知识库。');
        const error = await shell.openPath(snapshot.root);
        if (error) throw Error('无法打开知识库目录：' + error);
      },
      sync: () => core.sync(current()),
      snapshotImage: (commit, path) => core.snapshotImage(current(), commit, path),
      submissionDiff: (number, head) => core.submissionDiff(current(), number, head),
      wikiRemoteCommit: () => core.wikiRemoteCommit(current()),
      knowledge: (query) => core.listKnowledge(current(), query),
      wikiEditor: () => core.wikiEditor(current()),
      wikiFile: (revision, path) => core.wikiFile(current(), revision, path),
      changeWikiFile: (revision, change) => core.changeWikiFile(current(), revision, change),
      wikiDiff: (revision) => core.wikiDiff(current(), revision),
      publishWikiEdit: (revision, title, target) => core.publishWikiEdit(current(), revision, title, target),
      changeTask: (number, action, recipient, expectedUpdate) =>
        core.changeTask(current(), number, action, recipient, expectedUpdate),
      activityCache: feed.readCache,
      refreshActivity: feed.refresh,
      getBounty: (number) => core.getBounty(current(), number),
      createBounty: (draft) => core.createBounty(current(), draft),
      copyDraftText: (body: string) => clipboard.writeText(body),
      openArticleLink: async (value) => {
        const url = new URL(value);
        if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password)
          throw Error('请选择有效的 HTTP 或 HTTPS 资料链接。');
        await shell.openExternal(url.href);
      },
      open: (url) => shell.openExternal(githubUrl(url)),
    },
  );
}
if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
  process.once('SIGTERM', () => app.quit());
  if (process.platform === 'win32' && process.send) {
    process.on('message', (message) => {
      if (message === 'superwiki:restart') app.quit();
    });
    process.once('disconnect', () => app.quit());
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    void workbench.open();
  });
  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'win32') Menu.setApplicationMenu(null);
      app.dock?.setBadge('');
      if (!app.isPackaged) app.dock?.setIcon(appIcon);
      try {
        await session.load();
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          dialog.showErrorBox('无法读取工作台配置', storeFile + '\n' + String(err));
          app.quit();
          return;
        }
      }
      async function restoreMember(selection: ProjectSelection) {
        const memberLogin = await verifySelection(selection);
        const resumed = await core.withProjectSelection({ ...selection, memberLogin }, () =>
          resumeMember(selection.dir, ensureToolPath),
        );
        if (resumed) await refreshTray();
      }
      function restoreAutomation() {
        for (const team of session.settings.teams) {
          void resumeCurator(team.repo, team, ensureToolPath).catch((error) =>
            console.warn('团队自动化未恢复', String(error)),
          );
          for (const dir of team.dirs) {
            const selection =
              session.selection?.dir === dir
                ? session.selection
                : { repo: team.repo, projectId: team.projectId, dir };
            void restoreMember(selection).catch((error) => console.warn('个人自动化未恢复', String(error)));
          }
        }
      }
      nativeTheme.themeSource = session.settings.appearance;
      restoreAutomation();
      powerMonitor.on('resume', restoreAutomation);
      await refreshTray();
      setInterval(refreshTray, 15000).unref();
      register();
      desktopUpdates.start((update) => {
        const window = workbench.current();
        if (window && !window.isDestroyed()) window.webContents.send('superwiki:desktop-update', update);
      });
      await workbench.create();
      setInterval(() => {
        const dir = session.settings.active?.dir;
        const started = session.id;
        if (dir)
          void core
            .findBinding(dir)
            .then((p) => {
              if (p?.memberLogin && started === session.id) return feed.refresh('personal');
            })
            .catch(() => {});
      }, activityRefreshMs).unref();
      app.on('activate', () => void workbench.open());
    })
    .catch((error) => {
      dialog.showErrorBox('SuperWiki 启动失败', String(error));
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (workbench.quitting || !tray.active()) app.quit();
  });
}
