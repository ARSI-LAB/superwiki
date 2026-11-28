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
  project: () => call('project'),
  drafts: () => call('drafts'),
  draft: (file) => call('draft', file),
  save: (file, body, previous) => call('save', file, body, previous),
  preview: (file) => call('preview', file),
  publish: (token) => call('publish', token),
  sync: () => call('sync'),
  knowledge: (query) => call('knowledge', query),
  wikiEditor: () => call('wiki-editor'),
  wikiFile: (revision, path) => call('wiki-file', revision, path),
  changeWikiFile: (revision, change) => call('wiki-change', revision, change),
  wikiDiff: (revision) => call('wiki-diff', revision),
  publishWikiEdit: (revision, title, target) => call('wiki-publish', revision, title, target),
  activity: () => call('activity'),
  createBounty: (draft) => call('create-bounty', draft),
  bounties: () => call('bounties'),
  setAdminMode: (enabled) => call('set-admin-mode', enabled),
  reviews: () => call('reviews'),
  onTasksUpdated(listener) {
    const update = (_event: Electron.IpcRendererEvent, count: number, stale: boolean) => listener(count, stale);
    ipcRenderer.on('superwiki:tasks-updated', update);
    return () => { ipcRenderer.off('superwiki:tasks-updated', update); };
  },
  start: (repo) => call('start', repo),
  configureCurator: (repo, config) => call('configure-curator', repo, config),
  controlCurator: (repo, command) => call('control-curator', repo, command),
  status: (repo) => call('status', repo),
  memberPrompt: () => call('member-prompt'),
  copyDraftText: (body) => call('copy-draft-text', body),
  open: (url) => call('open', url),
  onClosing(flush) {
    const close = async () => {
      try {
        await flush();
        await call('close-after-save');
      } catch {
        /* Renderer presents a save failure and keeps the editor open. */
      }
    };
    ipcRenderer.on('superwiki:flush-before-close', close);
    void call('enable-close-guard');
    return () => { ipcRenderer.off('superwiki:flush-before-close', close); };
  }
};
contextBridge.exposeInMainWorld('superwiki', api);
