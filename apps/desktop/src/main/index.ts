import { environmentDiagnostics, ensureGitPath, ensureToolPath } from './environment.js';
import { createWorkspaceSession } from './workspace-session.js';
import { createActivityFeed } from './activity-feed.js';
import { desktopUpdates } from './updates.js';
import { githubUrl } from './github-url.js';
import { registerDesktopRequests } from './ipc.js';
import { DraftShares } from './draft-shares.js';
import { askKnowledge } from './knowledge-answer.js';
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, shell } from 'electron';
import path from 'node:path';
import { backgroundTest, dist, pageUrl } from './runtime.js';
import { randomUUID } from 'node:crypto';
import * as core from '@superwiki/core';
import {
  configureMember,
  memberStatus,
  memberReply,
  requestMemberTask,
  resumeMember,
  startCurator,
  setCuratorTask,
  curatorStatus,
  rememberReviewProject,
  publishReviewSkill,
  reviewSkillStatus,
  configureCurator,
  controlCurator,
} from '@superwiki/curator';
import { activityRefreshMs, type ProjectSelection } from '../shared.js';
import { assistantTray, keepWindowInTray } from './assistant-tray.js';
import { findTeam, remember, removeProject, select, workspace } from './settings.js';
import dockIcon from './superwiki-dock.png?inline';

const storeFile = path.join(app.getPath('userData'), 'workspaces.json');
let window: BrowserWindow | null = null;
let guardClose = false;
let quitAfterSave = false;
let waitingForSave = false;
app.on('before-quit', () => {
  quitAfterSave = true;
});
const session = createWorkspaceSession(storeFile, () => {
  feed.reset();
  shares.invalidatePreview();
});
const { current, activeTeam, checkSession, withSettings } = session;
const tray = assistantTray(() => session.settings.teams, openWindow);
const refreshTray = () => tray.refresh().catch((error) => console.warn('菜单栏状态未更新', String(error)));
async function persist(next: typeof session.settings) {
  await session.persist(next);
  await refreshTray();
}
const feed = createActivityFeed(path.dirname(storeFile), session, (activity) => {
  if (window && !window.webContents.isDestroyed())
    window.webContents.send('superwiki:personal-activity', session.id, activity);
});
const shares = new DraftShares(
  () => session.settings.active,
  () => {
    if (window && !window.webContents.isDestroyed())
      window.webContents.send('superwiki:shares', session.id, shares.list());
  },
);

function allowedTeam(input: string) {
  const team = activeTeam();
  if (team.repo.toLowerCase() !== core.repoSlug(input).toLowerCase())
    throw Error('操作目标与当前已绑定团队知识库不符。');
  return team.repo;
}
function reviewScope() {
  const team = activeTeam();
  return { repo: team.repo, projectDir: session.settings.active?.dir ?? team.dirs[0] };
}
async function teamPrompt(team: { repo: string; prompt?: string }, dir: string | null) {
  if (dir) {
    await verifySelection({ repo: team.repo, dir });
    return core.projectPrompt(dir);
  }
  return core.publishedPrompt(team.repo).catch(() => core.memberPromptFromCache(team.repo, team.prompt));
}
async function rememberTeam(result: { repo: string; prompt: string; url: string }) {
  await persist(remember(session.settings, result.repo, null, result.prompt));
  return result;
}
function absoluteDirectory(dir: unknown): string {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择本地代码项目的绝对路径。');
  return dir;
}
async function verifySelection({ repo, dir }: ProjectSelection) {
  if (!dir) return;
  await ensureGitPath();
  const project = await core.findBinding(dir);
  if (project?.projectDir !== dir || project.repo.toLowerCase() !== repo.toLowerCase())
    throw Error('本地目录的绑定已更改，请重新添加项目。');
}
function register() {
  registerDesktopRequests(
    {
      window: () => window,
      pageUrl,
      session: () => session.id,
      checkSession,
      withSettings,
    },
    {
      desktopUpdate: desktopUpdates.status,
      checkDesktopUpdate: desktopUpdates.check,
      downloadDesktopUpdate: desktopUpdates.download,
      revealDesktopUpdate: desktopUpdates.reveal,
      installDesktopUpdate: desktopUpdates.install,
      diagnostics: environmentDiagnostics,
      home: async () => {
        const home = workspace(session.settings);
        if (home.project) {
          // Keep the project switcher accessible when a registered checkout was moved.
          const binding = await core.findBinding(home.project.dir).catch(() => null);
          home.project.personal =
            !!binding?.memberLogin && binding.repo.toLowerCase() === home.project.repo.toLowerCase();
        }
        return home;
      },
      login: core.currentLogin,
      chooseDirectory: async () => {
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, {
          title: '选择本地代码项目',
          properties: ['openDirectory'],
        });
        return result.canceled ? null : result.filePaths[0];
      },
      create: async (owner, name, visibility) => {
        if (
          ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
          !['private', 'public'].includes(visibility)
        )
          throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
        const repo = core.repoSlug(owner + '/' + name);
        if (findTeam(session.settings, repo)) throw Error('工作台中已有这个知识库，请从项目列表打开。');
        return rememberTeam(await core.createWiki(repo, visibility));
      },
      initialize: async (input) => {
        const repo = core.repoSlug(input);
        const known = findTeam(session.settings, repo);
        if (!known) return rememberTeam(await core.init(repo));
        const dir =
          session.settings.active?.repo === known.repo
            ? session.settings.active.dir
            : (known.dirs[0] ?? null);
        const prompt = await teamPrompt(known, dir);
        await persist(remember(session.settings, repo, dir, prompt));
        return { repo: known.repo, url: core.repoURL(repo), prompt };
      },
      join: async (dir, input, readOnly) => {
        const result = await core.join(absoluteDirectory(dir), core.repoSlug(input), readOnly === true);
        await persist(remember(session.settings, result.repo, result.projectDir));
        return result;
      },
      openDirectory: async (dir) => {
        const p = await core.findBinding(absoluteDirectory(dir));
        if (!p) return false;
        // Complete an interrupted join before registering it in the desktop.
        if (!p.memberLogin) await core.join(p.projectDir, p.repo, true);
        await persist(remember(session.settings, p.repo, p.projectDir));
        return true;
      },
      switchProject: async ({ repo, dir }) => {
        const next = select(session.settings, repo, dir);
        await verifySelection({ repo, dir });
        await persist(next);
      },
      removeProject: async (selection) => {
        const target = selection ?? session.settings.active;
        const next = removeProject(session.settings, selection);
        if (target?.dir) {
          const binding = await core.findBinding(target.dir).catch(() => null);
          if (
            binding &&
            binding.repo === target.repo &&
            binding.memberLogin &&
            (await memberStatus(target.dir)).config.enabled
          )
            await configureMember(target.dir, false);
        }
        await persist(next);
      },
      project: () => core.getProject(current()),
      drafts: () => core.listDrafts(current()),
      createExampleDraft: async () => {
        const draft = await core.saveDraft(
          current(),
          'experience-' + randomUUID(),
          [
            '# 如何在［具体场景］下［达成目标］',
            '',
            '## 适用场景',
            '当［任务或环境］出现［可识别的现象］时，可以用这个方法。使用前先确认［必要条件］。',
            '',
            '## 关键步骤',
            '1. 检查［日志、配置或文件］。看到［判断依据］后，再继续。',
            '2. ［写下实际操作，保留复现所需的命令、路径或参数。］',
            '',
            '## 验证结果',
            '我用［测试命令或检查方法］验证，观察到［实际输出、指标变化或可见行为］。',
            '',
          ].join('\n'),
        );
        return draft.file;
      },
      draft: (file) => core.readDraft(current(), file),
      save: async (file, body, previous) => {
        if (typeof previous !== 'string') throw Error('缺少草稿的原始版本，请重新载入草稿。');
        await core.saveDraft(current(), file, body, previous);
      },
      preview: async (file) => {
        const started = session.id;
        const result = await core.preview(current(), file);
        checkSession(started);
        return shares.remember(result);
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
      askKnowledge: (question, context) => askKnowledge(current(), question, context),
      knowledge: (query) => core.listKnowledge(current(), query),
      wikiEditor: () => core.wikiEditor(current()),
      wikiFile: (revision, path) => core.wikiFile(current(), revision, path),
      changeWikiFile: (revision, change) => core.changeWikiFile(current(), revision, change),
      wikiDiff: (revision) => core.wikiDiff(current(), revision),
      publishWikiEdit: (revision, title, target) => core.publishWikiEdit(current(), revision, title, target),
      activityCache: feed.readCache,
      refreshActivity: feed.refresh,
      getBounty: (number) => core.getBounty(current(), number),
      createBounty: (draft) => core.createBounty(current(), draft),
      start: async (repo) => {
        const state = await startCurator(allowedTeam(repo));
        await refreshTray();
        return state;
      },
      setCuratorTask: async (repo, kind, enabled) => {
        const team = allowedTeam(repo);
        if (kind === 'reviewSkill' && enabled) await rememberReviewProject(reviewScope());
        const state = await setCuratorTask(team, kind, enabled);
        await refreshTray();
        return state;
      },
      configureCurator: (repo, config) => configureCurator(allowedTeam(repo), config),
      controlCurator: async (repo, command, kind) => {
        const team = allowedTeam(repo);
        if (command === 'scan' && kind === 'reviewSkill') await rememberReviewProject(reviewScope());
        if (command === 'scan') await startCurator(team, { once: true, kind });
        else await controlCurator(team, command);
        await refreshTray();
      },
      status: (repo) => curatorStatus(allowedTeam(repo)),
      reviewSkillStatus: () => reviewSkillStatus(reviewScope()),
      publishReviewSkill: (id) => publishReviewSkill(reviewScope(), id),
      assistant: () => memberStatus(current()),
      configureAssistant: async (enabled, options) => {
        const dir = current();
        const state = await configureMember(dir, enabled, options);
        await refreshTray();
        return state;
      },
      requestAssistant: (task) => requestMemberTask(current(), task),
      assistantReply: (number, version, body, action) =>
        memberReply(current(), number, version, body, action),
      memberPrompt: async () => {
        const team = activeTeam();
        const dir = session.settings.active?.dir ?? null;
        const started = session.id;
        const prompt = await teamPrompt(team, dir);
        if (prompt !== team.prompt) {
          await withSettings(async () => {
            checkSession(started);
            await persist(remember(session.settings, team.repo, dir, prompt));
          });
        }
        return prompt;
      },
      copyDraftText: (body: string) => clipboard.writeText(body),
      open: (url) => shell.openExternal(githubUrl(url)),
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
  );
}
async function openWindow() {
  if (!window) await createWindow();
  if (backgroundTest) return;
  if (window?.isMinimized()) window.restore();
  window?.show();
  window?.focus();
}
async function createWindow() {
  window = new BrowserWindow({
    show: !backgroundTest,
    focusable: !backgroundTest,
    width: 1150,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    title: 'SuperWiki',
    backgroundColor: '#fbfcfc',
    titleBarStyle:
      process.platform === 'win32' ? 'hidden' : process.platform === 'darwin' ? 'hiddenInset' : 'default',
    titleBarOverlay: process.platform === 'win32' && { color: '#eef0f5', symbolColor: '#222936', height: 40 },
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
  window.on('closed', () => {
    waitingForSave = false;
    guardClose = false;
    window = null;
  });
  await window.loadURL(pageUrl);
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
    void openWindow();
  });
  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'win32') Menu.setApplicationMenu(null);
      app.dock?.setBadge('');
      if (!app.isPackaged) app.dock?.setIcon(nativeImage.createFromDataURL(dockIcon));
      try {
        await session.load();
        if (session.settings.active) {
          try {
            await verifySelection(session.settings.active);
          } catch {
            // A checkout can be moved or rebound while the app is closed. Keep its
            // entry available in the picker for retry or removal.
            await persist({ ...session.settings, active: null });
          }
        }
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          dialog.showErrorBox('无法读取工作台配置', storeFile + '\n' + String(err));
          app.quit();
          return;
        }
      }
      for (const team of session.settings.teams)
        for (const dir of team.dirs)
          void verifySelection({ repo: team.repo, dir })
            .then(async () => {
              if ((await core.findBinding(dir))?.memberLogin && (await memberStatus(dir)).config.enabled) {
                await ensureToolPath();
                await resumeMember(dir);
                await refreshTray();
              }
            })
            .catch((error) => console.warn('助手未恢复', String(error)));
      await refreshTray();
      setInterval(refreshTray, 15000).unref();
      register();
      await createWindow();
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
      app.on('activate', () => void openWindow());
    })
    .catch((error) => {
      dialog.showErrorBox('SuperWiki 启动失败', String(error));
      app.quit();
    });
  app.on('window-all-closed', () => {
    if (quitAfterSave || !tray.active()) app.quit();
  });
}
