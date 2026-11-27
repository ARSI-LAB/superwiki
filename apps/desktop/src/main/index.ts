import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, shell } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import * as core from '@superwiki/core';
import { startCurator, curatorStatus } from '@superwiki/curator';
import type { PublishedPreview, WorkspaceHistory } from '../shared.js';

const dist = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(dist, 'renderer', 'index.html');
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

interface Settings extends WorkspaceHistory {
  notified: string[];
}
const storeFile = path.join(app.getPath('userData'), 'workspaces.json');
let settings: Settings = {
  projects: [],
  teams: [],
  activeProject: null,
  activeTeam: null,
  notified: []
};
let writer = Promise.resolve();
let window: BrowserWindow | null = null;
let guardClose = false;
const previews = new Map<string, PublishedPreview>();

async function persist() {
  const content = JSON.stringify(settings, null, 2);
  const save = writer.then(async () => {
    await mkdir(path.dirname(storeFile), { recursive: true });
    const temp = storeFile + '.' + randomUUID();
    await writeFile(temp, content, { mode: 0o600 });
    await rename(temp, storeFile);
  });
  writer = save.catch(() => {});
  await save;
}
function current() {
  if (!settings.activeProject) throw Error('请先选择本地代码项目。');
  return settings.activeProject;
}
function allowedTeam(repo: string) {
  if (!settings.teams.some((t) => t.repo === repo) && !settings.projects.some((p) => p.repo === repo))
    throw Error('请先创建或加入这个团队知识库。');
  return repo;
}
async function rememberTeam(result: { repo: string; prompt: string; url: string }) {
  settings.teams = [result, ...settings.teams.filter((t) => t.repo !== result.repo)];
  settings.activeTeam = result.repo;
  settings.activeProject = null;
  previews.clear();
  await persist();
  return result;
}
async function getActivity(notify: boolean) {
  const dir = current();
  const result = await core.listActivity(dir);
  if (result.stale || settings.activeProject !== dir) return result;
  const repo = settings.projects.find((p) => p.dir === dir)?.repo;
  for (const item of result.items) {
    if (item.kind !== 'bounty' || item.state === 'closed') continue;
    const key = repo + '#' + item.number;
    if (settings.notified.includes(key)) continue;
    settings.notified.push(key);
    if (notify && Notification.isSupported()) {
      const message = new Notification({ title: '有新 Bounty 分派给你', body: item.title });
      message.on('click', () => {
        void shell.openExternal(githubUrl(item.url));
      });
      message.show();
    }
  }
  await persist();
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
      event.senderFrame.url !== pathToFileURL(page).href
    )
      throw Error('未知页面。');
    return fn(...args);
  });
}
function register() {
  bind('home', () => ({
    projects: settings.projects,
    teams: settings.teams,
    activeProject: settings.activeProject,
    activeTeam: settings.activeTeam
  }));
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
    )
      throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
    return rememberTeam(await core.createWiki(owner + '/' + name, visibility));
  });
  bind('initialize', async (repo) => rememberTeam(await core.init(repo)));
  bind('join', async (dir, repo) => {
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择本地代码项目的绝对路径。');
    const result = await core.join(dir, repo);
    settings.projects = [
      { dir: result.projectDir, repo: result.repo },
      ...settings.projects.filter((p) => p.dir !== result.projectDir)
    ];
    settings.activeProject = result.projectDir;
    settings.activeTeam = result.repo;
    previews.clear();
    await persist();
    return result;
  });
  bind('select', async (dir) => {
    if (!settings.projects.some((p) => p.dir === dir)) throw Error('请先加入该项目。');
    const result = await core.getProject(dir);
    settings.activeProject = dir;
    settings.activeTeam = result.repo;
    previews.clear();
    await persist();
    return result;
  });
  bind('select-team', async (repo) => {
    settings.activeTeam = allowedTeam(repo);
    settings.activeProject = null;
    previews.clear();
    await persist();
  });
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
  bind('activity', () => getActivity(true));
  bind('start', (repo) => startCurator(allowedTeam(repo)));
  bind('status', (repo) => curatorStatus(allowedTeam(repo)));
  bind('copy-prompt', async (repo) => {
    allowedTeam(repo);
    const initialized = settings.teams.find((item) => item.repo === repo);
    const project = settings.projects.find((item) => item.repo === repo);
    const prompt =
      initialized?.prompt ||
      (project ? await core.projectPrompt(project.dir) : core.memberPrompt(repo));
    clipboard.writeText(prompt);
  });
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
      preload: path.join(dist, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (url !== pathToFileURL(page).href) event.preventDefault();
  });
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
  await window.loadFile(page);
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    window?.show();
    window?.focus();
  });
  app.whenReady().then(async () => {
    try {
      const file = JSON.parse(await readFile(storeFile, 'utf8'));
      settings = { ...settings, ...file };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.error('无法读取工作台历史', err);
    }
    register();
    await createWindow();
    let polling = false;
    setInterval(async () => {
      if (!settings.activeProject || polling) return;
      polling = true;
      try {
        await getActivity(true);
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
