import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Notification, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import * as core from '@superwiki/core';
import { configureMember, memberStatus, memberReply, requestMemberTask, resumeMember, startCurator, curatorStatus, configureCurator, controlCurator } from '@superwiki/curator';
import { activityRefreshMs, type ActivitySnapshot, type ActivitySource, type PublishedPreview, type ProjectSelection, type ShareStatus } from '../shared.js';
import { hasAssistantTray, updateAssistantTray } from './assistant-tray.js';
import { emptySettings, findTeam, readSettings, remember, removeProject, select, workspace, type Settings } from './settings.js';

const dist = path.dirname(fileURLToPath(import.meta.url));
const backgroundTest = process.env.SUPERWIKI_TEST_BACKGROUND === '1';
if (backgroundTest && process.platform === 'darwin') app.setActivationPolicy('accessory');
const page = path.join(dist, '../renderer', 'index.html');
const devServer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL) : null;
if (devServer && (devServer.protocol !== 'http:' || devServer.hostname !== '127.0.0.1'))
  throw Error('开发窗口只允许连接本机 Vite 服务。');
const pageUrl = devServer?.href ?? pathToFileURL(page).href;
process.env.SUPERWIKI_CLI_ROOT ??= path.join(dist, 'cli');
process.env.SUPERWIKI_ASSETS_DIR ??= path.join(dist, 'cli/dist/assets');
process.env.SUPERWIKI_CURATOR_ENTRY ??= path.join(dist, 'cli/dist/curator.js');
if (process.env.SUPERWIKI_DESKTOP_DATA)
  app.setPath('userData', path.resolve(process.env.SUPERWIKI_DESKTOP_DATA));
app.setName('SuperWiki');
if (process.platform === 'win32') app.setAppUserModelId(process.execPath);
// Finder starts applications without the user's terminal PATH.
if (process.platform === 'darwin') {
  try {
    const loginPath =
      execFileSync(process.env.SHELL || '/bin/zsh', ['-ilc', 'printenv PATH'], {
        encoding: 'utf8',
        timeout: 4_000,
        stdio: ['ignore', 'pipe', 'ignore']
      })
        .trim()
        .split('\n')
        .at(-1) || '';
    process.env.PATH = [
      ...new Set(
        [
          ...(process.env.PATH || '').split(':'),
          ...loginPath.split(':'),
          '/opt/homebrew/bin',
          '/usr/local/bin',
          path.join(homedir(), '.local/bin')
        ].filter(Boolean)
      )
    ].join(':');
  } catch {
    /* Existing PATH is available to adapters even if a login shell cannot start. */
  }
}

const storeFile = path.join(app.getPath('userData'), 'workspaces.json');
let settings = emptySettings();
let session = randomUUID();
let pendingSettings = Promise.resolve();
let window: BrowserWindow | null = null;
let guardClose = false;
const previews = new Map<string, PublishedPreview>();
const shares = new Map<string, ShareStatus & { dir: string; repo: string }>();
const reminders = new Map<string, { message: Notification; attemptedAt: number }>();
function currentShares() {
  return [...shares.values()].filter(s => s.dir === settings.active?.dir && s.repo === settings.active?.repo);
}
function notifyShares() {
  if (window && !window.webContents.isDestroyed())
    window.webContents.send('superwiki:shares', session, currentShares());
}
function submitShare(token: string) {
  const preview = previews.get(token);
  if (!preview || preview.projectDir !== current()) throw Error('预览已过期，请重新预览草稿。');
  const previous = currentShares().find(s => s.file === preview.file);
  if (previous && !previous.error && !previous.result) throw Error('这篇草稿正在投稿。');
  if (previous) shares.delete(previous.token);
  const share = { token, file: preview.file, title: preview.title, dir: preview.projectDir, repo: preview.repo, progress: '正在核对草稿' };
  shares.set(token, share);
  notifyShares();
  const update = (change: Partial<ShareStatus>) => {
    Object.assign(share, change);
    notifyShares();
  };
  return core.publish(preview, undefined, progress => update({ progress })).then(result => {
    previews.delete(token);
    update({ result: { url: result.url, number: result.number } });
    return result;
  }, err => {
    update({ error: err instanceof Error ? err.message : String(err) });
    throw err;
  });
}

function withSettings<T>(action: () => T | Promise<T>): Promise<T> {
  const result = pendingSettings.then(action);
  pendingSettings = result.then(() => {}, () => {});
  return result;
}
async function persist(next: Settings) {
  await core.writeJson(storeFile, next);
  if (settings.active?.repo !== next.active?.repo || settings.active?.dir !== next.active?.dir) {
    session = randomUUID();
    app.dock?.setBadge('');
    reminders.clear();
    previews.clear();
  }
  settings = next;
}
function current() {
  if (!settings.active?.dir) throw Error('请先加入本地代码项目。');
  return settings.active.dir;
}
function activeTeam() {
  const team = settings.active && findTeam(settings, settings.active.repo);
  if (!team) throw Error('请先选择团队知识库。');
  return team;
}
function allowedTeam(input: string) {
  const team = activeTeam();
  if (team.repo.toLowerCase() !== core.repoSlug(input).toLowerCase())
    throw Error('操作目标与当前已绑定团队知识库不符。');
  return team.repo;
}
async function currentPrompt() {
  const team = activeTeam();
  return team.prompt ?? (settings.active?.dir ? core.projectPrompt(current()) : core.memberPrompt(team.repo));
}
async function rememberTeam(result: { repo: string; prompt: string; url: string }) {
  await persist(remember(settings, result.repo, null, result.prompt));
  return result;
}
function teamActivityFile(source: 'bounties' | 'reviews') {
  if (source !== 'bounties' && source !== 'reviews') throw Error('未知的活动列表。');
  return path.join(path.dirname(storeFile), 'activity', activeTeam().repo.toLowerCase(), source === 'bounties' ? 'bounties-v2.json' : 'reviews-v1.json');
}
async function readActivityCache(source: ActivitySource): Promise<ActivitySnapshot | null> {
  if (source === 'personal') return core.readCachedActivity(current());
  const file = teamActivityFile(source);
  const repo = activeTeam().repo;
  const saved = await readFile(file, 'utf8').catch(err => {
    if (err.code !== 'ENOENT' || source === 'bounties') throw err;
    return readFile(path.join(path.dirname(storeFile), source + '-v1.json'), 'utf8');
  }).then(raw => JSON.parse(raw) as {
    repo: string;
    activity: ActivitySnapshot;
  }).catch(() => null);
  return saved?.repo === repo && Array.isArray(saved.activity?.items) ? saved.activity : null;
}
const pendingActivity = new Map<string, Promise<ActivitySnapshot>>();
function getActivity(source: ActivitySource, afterPending = false): Promise<ActivitySnapshot> {
  const started = session;
  const key = started + ':' + source;
  const pending = pendingActivity.get(key);
  if (pending) {
    if (!afterPending) return pending;
    return pending.catch(() => {}).then(() => {
      checkSession(started);
      return getActivity(source);
    });
  }
  const refresh = source === 'personal' ? refreshPersonalActivity() : refreshTeamActivity(source);
  const result = refresh.finally(() => pendingActivity.delete(key));
  pendingActivity.set(key, result);
  return result;
}
async function refreshTeamActivity(source: 'bounties' | 'reviews'): Promise<ActivitySnapshot> {
  const file = teamActivityFile(source);
  const repo = activeTeam().repo;
  const list = await (source === 'bounties' ? core.listBounties(current()) : core.listReviews(repo));
  const activity = { ...list, refreshedAt: new Date().toISOString(), stale: false };
  await core.writeJson(file, { repo, activity }).catch(() => {
    // A failed cache write should not suppress a successful refresh.
  });
  return activity;
}
// Called under withSettings so notification callbacks and project changes share one write queue.
async function saveNotified(notified: string[]) {
  const team = activeTeam();
  if (notified.length === team.notified.length && notified.every((key, i) => key === team.notified[i])) return;
  await persist({ ...settings, teams: settings.teams.map(t => t === team ? { ...t, notified } : t) });
}

function showReminder(key: string, item: core.ActivityItem) {
  const previous = reminders.get(key);
  // Some platforms can silently drop a request. Give it a poll interval to acknowledge.
  if (previous && Date.now() - previous.attemptedAt < activityRefreshMs) return;
  try {
    const url = githubUrl(item.url);
    const message = new Notification({ title: item.title, body: item.myAction });
    reminders.set(key, { message, attemptedAt: Date.now() });
    const acknowledge = (shown: boolean) => {
      void withSettings(async () => {
        if (reminders.get(key)?.message !== message) return;
        const { notified } = activeTeam();
        if (shown) {
          if (!notified.includes(key)) await saveNotified([...notified, key]);
        } else {
          await saveNotified(notified.filter(receipt => receipt !== key));
          reminders.delete(key);
        }
      }).catch(err => console.warn('无法保存通知回执', err));
    };
    message.once('show', () => acknowledge(true));
    message.once('failed', () => acknowledge(false));
    message.once('click', () => {
      void shell.openExternal(url).catch(err => console.warn('无法打开通知链接', err));
    });
    message.show();
  } catch (err) {
    reminders.delete(key);
    console.warn('无法发送待办通知', err);
  }
}

async function refreshPersonalActivity() {
  const started = session;
  const result = await core.listActivity(current());
  if (session === started && window && !window.webContents.isDestroyed()) {
    window.webContents.send('superwiki:personal-activity', session, result);
  }
  if (result.stale) return result;
  await withSettings(async () => {
    if (session !== started) return;
    const team = activeTeam();
    const repo = team.repo;
    if (!result.login) return;
    const prefix = repo + '#user:' + result.login.toLowerCase() + ':';
    const actions = result.items.filter(item => item.myAction).map(item => ({
      item, key: prefix + item.number + ':' + item.state
    }));
    app.dock?.setBadge(actions.length ? String(actions.length) : '');
    const activeKeys = new Set(actions.map(action => action.key));
    for (const key of reminders.keys()) {
      if (!activeKeys.has(key)) reminders.delete(key);
    }
    const notified = new Set(team.notified.filter(key => !key.startsWith(prefix) || activeKeys.has(key)));
    // Consume pre-account assignment receipts when their original task is observed.
    for (const { item, key } of actions) {
      if (item.kind === 'bounty' && item.state === 'assigned' && notified.delete(repo + '#' + item.number))
        notified.add(key);
    }
    await saveNotified([...notified]);
    if (!Notification.isSupported()) return;
    for (const { item, key } of actions) {
      if (!notified.has(key)) showReminder(key, item);
    }
  });
  return result;
}
function githubUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' ||
    url.hostname !== 'github.com' ||
    url.username ||
    url.password ||
    url.port
  )
    throw Error('只可从工作台打开 GitHub HTTPS 链接。');
  return url.toString();
}
function checkSession(expected: unknown) {
  if (expected !== session) throw Error('当前项目已切换，请重新打开该操作。');
}
function handle(name: string, fn: (...args: any[]) => unknown) {
  ipcMain.handle('superwiki:' + name, async (event, ...args) => {
    if (
      !window ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      event.senderFrame.url !== pageUrl
    )
      throw Error('未知页面。');
    return fn(...args);
  });
}
function bind(name: string, fn: (...args: any[]) => unknown, serialize = false) {
  handle(name, (expected, ...args) => {
    const invoke = () => {
      checkSession(expected);
      return fn(...args);
    };
    return serialize ? withSettings(invoke) : invoke();
  });
}
function absoluteDirectory(dir: unknown): string {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择本地代码项目的绝对路径。');
  return dir;
}
async function verifySelection({ repo, dir }: ProjectSelection) {
  if (!dir) return;
  const project = await core.findBinding(dir);
  if (project?.projectDir !== dir || project.repo.toLowerCase() !== repo.toLowerCase())
    throw Error('本地目录的绑定已更改，请重新添加项目。');
}
function register() {
  handle('session', () => session);
  bind('home', async () => {
    const home = workspace(settings);
    if (home.project) {
      // Keep the project switcher accessible when a registered checkout was moved.
      const binding = await core.findBinding(home.project.dir).catch(() => null);
      home.project.personal = !!binding?.memberLogin && binding.repo.toLowerCase() === home.project.repo.toLowerCase();
    }
    return home;
  });
  bind('login', core.currentLogin);
  bind('choose-directory', async () => {
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, {
      title: '选择本地代码项目',
      properties: ['openDirectory']
    });
    return result.canceled ? null : result.filePaths[0];
  });
  bind('create', async (owner, name, visibility) => {
    if (
      ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
      !['private', 'public'].includes(visibility)
    ) throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
    const repo = core.repoSlug(owner + '/' + name);
    if (findTeam(settings, repo)) throw Error('工作台中已有这个知识库，请从项目列表打开。');
    return rememberTeam(await core.createWiki(repo, visibility));
  }, true);
  bind('initialize', async input => {
    const repo = core.repoSlug(input);
    const known = findTeam(settings, repo);
    if (!known) return rememberTeam(await core.init(repo));
    const dir = settings.active?.repo === known.repo ? settings.active.dir : known.dirs[0] ?? null;
    await verifySelection({ repo, dir });
    const prompt = known.prompt ?? (dir ? await core.projectPrompt(dir) : core.memberPrompt(repo));
    await persist(select(settings, repo, dir));
    return { repo: known.repo, url: core.repoURL(repo), prompt };
  }, true);
  bind('join', async (dir, input, readOnly) => {
    const result = await core.join(absoluteDirectory(dir), core.repoSlug(input), readOnly === true);
    await persist(remember(settings, result.repo, result.projectDir));
    return result;
  }, true);
  bind('open-directory', async dir => {
    const p = await core.findBinding(absoluteDirectory(dir));
    if (!p) return false;
    // Complete an interrupted join before registering it in the desktop.
    if (!p.memberLogin) await core.join(p.projectDir, p.repo, true);
    await persist(remember(settings, p.repo, p.projectDir));
    return true;
  }, true);
  bind('switch-project', async ({ repo, dir }) => {
    const next = select(settings, repo, dir);
    await verifySelection({ repo, dir });
    await persist(next);
  }, true);
  bind('remove-project', async selection => {
    const target = selection ?? settings.active;
    const next = removeProject(settings, selection);
    if (target?.dir) {
      const binding = await core.findBinding(target.dir).catch(() => null);
      if (binding && binding.repo === target.repo && binding.memberLogin && (await memberStatus(target.dir)).config.enabled)
        await configureMember(target.dir, false);
    }
    if (target?.dir) await updateAssistantTray(target.dir, target.repo, false, openWindow);
    await persist(next);
  }, true);
  bind('project', () => core.getProject(current()));
  bind('drafts', () => core.listDrafts(current()));
  bind('create-example-draft', async () => {
    const draft = await core.saveDraft(current(), 'demo-' + randomUUID(), [
      '# 示例经验：从检查点恢复采样任务',
      '',
      '> 演示用模拟记录。以下批次和结果均为示例数据。',
      '',
      '## 适用场景',
      '采样任务按批次保存进度，运行中断后需要接着计算。',
      '',
      '## 做法',
      '查看原工作目录中的检查点，确认任务标识和采样参数，再用相同的目录与参数重新启动。',
      '',
      '## 模拟观察',
      '任务共 10 批，在第 3 批保存后中断。恢复日志从第 4 批开始，最终记录了全部 10 批。',
      ''
    ].join('\n'));
    return draft.file;
  });
  bind('draft', (file) => core.readDraft(current(), file));
  bind('save', async (file, body, previous) => {
    if (typeof previous !== 'string') throw Error('缺少草稿的原始版本，请重新载入草稿。');
    await core.saveDraft(current(), file, body, previous);
  });
  bind('preview', async (file) => {
    const started = session;
    const result = await core.preview(current(), file);
    checkSession(started);
    const token = randomUUID();
    previews.clear();
    previews.set(token, result);
    return { ...result, token };
  });
  bind('publish', submitShare);
  bind('start-share', token => {
    // The job records asynchronous failures for the status panel.
    void submitShare(token).catch(() => {});
  });
  bind('shares', currentShares);
  bind('dismiss-share', token => {
    const share = currentShares().find(s => s.token === token);
    if (share && (share.result || share.error)) {
      shares.delete(token);
      notifyShares();
    }
  });
  bind('sync', () => core.sync(current()));
  bind('knowledge', (query) => core.listKnowledge(current(), query));
  bind('wiki-editor', () => core.wikiEditor(current()));
  bind('wiki-file', (revision, path) => core.wikiFile(current(), revision, path));
  bind('wiki-change', (revision, change) => core.changeWikiFile(current(), revision, change));
  bind('wiki-diff', (revision) => core.wikiDiff(current(), revision));
  bind('wiki-publish', (revision, title, target) => core.publishWikiEdit(current(), revision, title, target));
  bind('activity-cache', readActivityCache);
  bind('refresh-activity', getActivity);
  bind('get-bounty', number => core.getBounty(current(), number));
  bind('create-bounty', (draft) => core.createBounty(current(), draft));
  bind('start', (repo) => startCurator(allowedTeam(repo)));
  bind('configure-curator', (repo, config) => configureCurator(allowedTeam(repo), config));
  bind('control-curator', (repo, command) => controlCurator(allowedTeam(repo), command));
  bind('status', (repo) => curatorStatus(allowedTeam(repo)));
  bind('assistant', () => memberStatus(current()));
  bind('configure-assistant', async (enabled, options) => {
    const dir = current(), repo = activeTeam().repo;
    const state = await configureMember(dir, enabled, options);
    await updateAssistantTray(dir, repo, state.config.enabled, openWindow);
    return state;
  });
  bind('request-assistant', task => requestMemberTask(current(), task));
  bind('assistant-reply', (number, version, body, action) => memberReply(current(), number, version, body, action));
  bind('member-prompt', currentPrompt);
  bind('copy-draft-text', (body: string) => clipboard.writeText(body));
  bind('open', (url) => shell.openExternal(githubUrl(url)));
  bind('enable-close-guard', () => {
    guardClose = true;
  });
  bind('close-after-save', () => {
    guardClose = false;
    setImmediate(() => window?.close());
  });
}
async function openWindow() {
  if (!window) await createWindow();
  if (backgroundTest) return;
  window?.show(); window?.focus();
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
    titleBarStyle: process.platform === 'win32' ? 'hidden' : process.platform === 'darwin' ? 'hiddenInset' : 'default',
    titleBarOverlay: process.platform === 'win32' && { color: '#eef0f5', symbolColor: '#222936', height: 40 },
    webPreferences: {
      backgroundThrottling: !backgroundTest,
      preload: path.join(dist, '../preload/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== pageUrl) event.preventDefault();
  });
  // A full reload discards the previous document's close listener.
  window.webContents.on('did-navigate', () => { guardClose = false; });
  window.on('close', (event) => {
    if (guardClose && !window?.webContents.isCrashed()) {
      event.preventDefault();
      window?.webContents.send('superwiki:flush-before-close');
    }
  });
  window.on('closed', () => {
    guardClose = false;
    window = null;
  });
  await window.loadURL(pageUrl);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    void openWindow();
  });
  app.whenReady().then(async () => {
    if (process.platform === 'win32') Menu.setApplicationMenu(null);
    app.dock?.setBadge('');
    try {
      const stored = JSON.parse(await readFile(storeFile, 'utf8'));
      settings = readSettings(stored);
      if (settings.active) {
        try { await verifySelection(settings.active); }
        catch {
          // A checkout can be moved or rebound while the app is closed. Keep its
          // entry available in the picker for retry or removal.
          await persist({ ...settings, active: null });
        }
      }
      if (stored.version === undefined) await persist(settings);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        dialog.showErrorBox('无法读取工作台配置', storeFile + '\n' + String(err));
        app.quit();
        return;
      }
    }
    for (const team of settings.teams) for (const dir of team.dirs)
      void verifySelection({ repo: team.repo, dir }).then(async () => {
        if ((await core.findBinding(dir))?.memberLogin && (await memberStatus(dir)).config.enabled) {
          const enabled = await resumeMember(dir);
          await updateAssistantTray(dir, team.repo, enabled, openWindow);
        }
      }).catch(error => console.warn('助手未恢复', String(error)));
    register();
    await createWindow();
    setInterval(() => {
      const dir = settings.active?.dir;
      const started = session;
      if (dir) void core.findBinding(dir).then(p => {
        if (p?.memberLogin && started === session) return getActivity('personal');
      }).catch(() => {});
    }, activityRefreshMs).unref();
    app.on('activate', () => {
      if (!window) void createWindow();
    });
  });
  app.on('window-all-closed', () => { if (!hasAssistantTray()) app.quit(); });
}
