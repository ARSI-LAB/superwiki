import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared.js';

function call(name: string, ...args: unknown[]) {
  return ipcRenderer.invoke(`superwiki:${name}`, ...args);
}
const api: DesktopApi = {
  home: () => call('home'),
  login: () => call('login'),
  chooseDirectory: () => call('choose-directory'),
  create: (owner, name, visibility) => call('create', owner, name, visibility),
  initialize: (repo) => call('initialize', repo),
  join: (dir, repo) => call('join', dir, repo),
  select: (dir) => call('select', dir),
  selectTeam: (repo) => call('select-team', repo),
  project: () => call('project'),
  drafts: () => call('drafts'),
  draft: (file) => call('draft', file),
  save: (file, body, previous) => call('save', file, body, previous),
  preview: (file) => call('preview', file),
  publish: (token) => call('publish', token),
  sync: () => call('sync'),
  knowledge: (query) => call('knowledge', query),
  activity: () => call('activity'),
  start: (repo) => call('start', repo),
  status: (repo) => call('status', repo),
  copyPrompt: (repo) => call('copy-prompt', repo),
  copyDraftText: (body) => call('copy-draft-text', body),
  open: (url) => call('open', url),
  onClosing(flush) {
    ipcRenderer.on('superwiki:flush-before-close', async () => {
      try {
        await flush();
        await call('close-after-save');
      } catch {
        /* Renderer presents a save failure and keeps the editor open. */
      }
    });
    void call('enable-close-guard');
  }
};
contextBridge.exposeInMainWorld('superwiki', api);
