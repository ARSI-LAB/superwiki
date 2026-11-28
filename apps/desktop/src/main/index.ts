import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, shell } from 'electron';
import { mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import * as core from '@superwiki/core';
import { startCurator, curatorStatus, configureCurator, controlCurator } from '@superwiki/curator';
import type { PublishedPreview } from '../shared.js';
import { readSettings, type Settings } from './settings.js';

const dist = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(dist, '../renderer', 'index.html');
const devServer = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  ? new URL(process.env.ELECTRON_RENDERER_URL) : null;
if (devServer && (devServer.protocol !== 'http:' || devServer.hostname !== '127.0.0.1'))
  throw Error('开发窗口只允许连接本机 Vite 服务。');
const pageUrl = devServer?.href ?? pathToFileURL(page).href;
process.env.SUPERWIKI_CLI_ROOT ??= path.join(dist, 'cli');
process.env.SUPERWIKI_ASSETS_DIR ??= path.join(dist, 'assets');
process.env.SUPERWIKI_CURATOR_ENTRY ??= path.join(dist, 'curator.mjs');
if (process.env.SUPERWIKI_DESKTOP_DATA)
  app.setPath('userData', path.resolve(process.env.SUPERWIKI_DESKTOP_DATA));
app.setName('SuperWiki');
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
let settings: Settings = { project: null, team: null, adminMode: false, notified: [] };
let pendingSettings = Promise.resolve();
let window: BrowserWindow | null = null;
let guardClose = false;
const previews = new Map<string, PublishedPreview>();

function withSettings<T>(action: () => Promise<T>): Promise<T> {
  const result = pendingSettings.then(action);
  pendingSettings = result.then(() => {}, () => {});
  return result;
}
async function persist(next: Settings) {
  await mkdir(path.dirname(storeFile), { recursive: true });
  const temp = storeFile + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
    await rename(temp, storeFile);
    settings = next;
  } finally {
    await rm(temp, { force: true });
  }
}
function current() {
  if (!settings.project) throw Error('请先加入本地代码项目。');
  return settings.project.dir;
}
function configuredRepo(input: string) {
  const repo = core.repoSlug(input);
  if (settings.team && settings.team.repo.toLowerCase() !== repo.toLowerCase())
    throw Error('工作台已绑定团队知识库 ' + settings.team.repo + '，只能使用当前项目。');
  return settings.team?.repo ?? repo;
}
function allowedTeam(input: string) {
  if (!settings.team) throw Error('请先创建或加入团队知识库。');
  return configuredRepo(input);
}
async function currentPrompt() {
  if (!settings.team) throw Error('请先创建或加入团队知识库。');
  return settings.team.prompt ??
    (settings.project ? core.projectPrompt(settings.project.dir) : core.memberPrompt(settings.team.repo));
}
async function rememberTeam(result: { repo: string; prompt: string; url: string }) {
  await persist({ ...settings, team: { repo: result.repo, prompt: result.prompt } });
  return result;
}
let pendingActivity: ReturnType<typeof core.listActivity> | undefined;
function getActivity() {
  pendingActivity ??= refreshActivity().finally(() => { pendingActivity = undefined; });
  return pendingActivity;
}
async function refreshActivity() {
  const dir = current();
  const result = await core.listActivity(dir);
  if (window && !window.webContents.isDestroyed()) {
    window.webContents.send('superwiki:tasks-updated', result.items.filter(item => item.myAction).length, result.stale);
  }
  if (result.stale) return result;
  await withSettings(async () => {
    if (settings.project?.dir !== dir) return;
    const repo = settings.project.repo;
    const assigned = result.items.filter((item) =>
      item.kind === 'bounty' && item.assignedToMe && item.myAction &&
      ['assigned', 'maintainer'].includes(item.state) &&
      !settings.notified.includes(repo + '#' + item.number)
    );
    if (!assigned.length) return;
    const notified = [...settings.notified, ...assigned.map((item) => repo + '#' + item.number)];
    await persist({ ...settings, notified });
    if (!Notification.isSupported()) return;
    for (const item of assigned) {
      const message = new Notification({ title: '有新 Bounty 分派给你', body: item.title });
      message.on('click', () => {
        void shell.openExternal(githubUrl(item.url));
      });
      message.show();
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
function bind(name: string, fn: (...args: any[]) => unknown) {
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
function register() {
  bind('home', () => ({ project: settings.project, team: settings.team, adminMode: settings.adminMode }));
  bind('login', core.currentLogin);
  bind('choose-directory', async () => {
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, {
      title: '选择本地代码项目',
      properties: ['openDirectory']
    });
    return result.canceled ? null : result.filePaths[0];
  });
  bind('create', (owner, name, visibility) => withSettings(async () => {
    if (settings.team) throw Error('工作台已绑定团队知识库 ' + settings.team.repo + '。');
    if (
      ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
      !['private', 'public'].includes(visibility)
    )
      throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
    return rememberTeam(await core.createWiki(owner + '/' + name, visibility));
  }));
  bind('initialize', (input) => withSettings(async () => {
    const repo = configuredRepo(input);
    if (settings.team) return { repo, url: core.repoURL(repo), prompt: await currentPrompt() };
    return rememberTeam(await core.init(repo));
  }));
  bind('join', (dir, input) => withSettings(async () => {
    const repo = configuredRepo(input);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择本地代码项目的绝对路径。');
    if (settings.project) {
      const root = await realpath(await core.git(dir, ['rev-parse', '--show-toplevel']));
      if (root !== settings.project.dir)
        throw Error('工作台已绑定本地项目 ' + settings.project.dir + '，只能使用当前项目。');
    }
    const result = await core.join(dir, repo);
    await persist({
      ...settings,
      project: { dir: result.projectDir, repo: result.repo },
      team: { ...settings.team, repo: result.repo }
    });
    return result;
  }));
  bind('project', () => core.getProject(current()));
  bind('drafts', () => core.listDrafts(current()));
  bind('draft', (file) => core.readDraft(current(), file));
  bind('save', async (file, body, previous) => {
    const dir = current();
    const draft = await core.readDraft(dir, file);
    if (draft.body !== previous && draft.body !== body)
      throw Error('草稿已在其他位置更改。请保留你的编辑，重新载入草稿后再保存。');
    await core.saveDraft(dir, file, body);
  });
  bind('preview', async (file) => {
    const result = await core.preview(current(), file);
    const token = randomUUID();
    previews.clear();
    previews.set(token, result);
    return { ...result, token };
  });
  bind('publish', async (token) => {
    const preview = previews.get(token);
    if (!preview || preview.projectDir !== current()) throw Error('预览已过期，请重新预览草稿。');
    const result = await core.publish(preview);
    previews.delete(token);
    return result;
  });
  bind('sync', () => core.sync(current()));
  bind('knowledge', (query) => core.listKnowledge(current(), query));
  bind('wiki-editor', () => core.wikiEditor(current()));
  bind('wiki-file', (revision, path) => core.wikiFile(current(), revision, path));
  bind('wiki-change', (revision, change) => core.changeWikiFile(current(), revision, change));
  bind('wiki-diff', (revision) => core.wikiDiff(current(), revision));
  bind('wiki-publish', (revision, title, target) => core.publishWikiEdit(current(), revision, title, target));
  bind('activity', getActivity);
  bind('create-bounty', (draft) => core.createBounty(current(), draft));
  bind('bounties', () => core.listBounties(current()));
  bind('set-admin-mode', (enabled) => withSettings(async () => {
    if (!settings.team || typeof enabled !== 'boolean') throw Error('请在已绑定的团队知识库中切换管理员模式。');
    await persist({ ...settings, adminMode: enabled });
  }));
  bind('reviews', () => core.listReviews(allowedTeam(settings.team?.repo ?? '')));
  bind('start', (repo) => startCurator(allowedTeam(repo)));
  bind('configure-curator', (repo, config) => configureCurator(allowedTeam(repo), config));
  bind('control-curator', (repo, command) => controlCurator(allowedTeam(repo), command));
  bind('status', (repo) => curatorStatus(allowedTeam(repo)));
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
async function createWindow() {
  window = new BrowserWindow({
    width: 1150,
    height: 800,
    minWidth: 760,
    minHeight: 520,
    title: 'SuperWiki',
    backgroundColor: '#fbfcfc',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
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
    window?.show();
    window?.focus();
  });
  app.whenReady().then(async () => {
    try {
      settings = readSettings(JSON.parse(await readFile(storeFile, 'utf8')));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        dialog.showErrorBox('无法读取工作台配置', storeFile + '\n' + String(err));
        app.quit();
        return;
      }
    }
    register();
    await createWindow();
    let polling = false;
    setInterval(async () => {
      if (!settings.project || polling) return;
      polling = true;
      try {
        await getActivity();
      } catch {
        /* Activity view shows refresh failures. */
      } finally {
        polling = false;
      }
    }, 60_000).unref();
    app.on('activate', () => {
      if (!window) void createWindow();
    });
  });
  app.on('window-all-closed', () => app.quit());
}
