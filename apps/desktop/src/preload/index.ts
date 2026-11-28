import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi } from '../shared.js';

// Each renderer document keeps its original project session. A delayed editor
// callback from an old document cannot act on the next selection.
const session = ipcRenderer.invoke('superwiki:session');
async function call(name: string, ...args: unknown[]) {
  return ipcRenderer.invoke(`superwiki:${name}`, await session, ...args);
}
const api: DesktopApi = {
  home: () => call('home'),
  login: () => call('login'),
  chooseDirectory: () => call('choose-directory'),
  create: (owner, name, visibility) => call('create', owner, name, visibility),
  initialize: (repo) => call('initialize', repo),
  join: (dir, repo) => call('join', dir, repo),
  openDirectory: dir => call('open-directory', dir),
  switchProject: selection => call('switch-project', selection),
  removeProject: selection => call('remove-project', selection),
  project: () => call('project'),
  drafts: () => call('drafts'),
  createExampleDraft: () => call('create-example-draft'),
  draft: (file) => call('draft', file),
  save: (file, body, previous) => call('save', file, body, previous),
  preview: (file) => call('preview', file),
  publish: (token) => call('publish', token),
  startShare: token => call('start-share', token),
  dismissShare: token => call('dismiss-share', token),
  onShares(listener) {
    let received = false;
    let active = true;
    const update = async (_event: Electron.IpcRendererEvent, origin: string, shares: Parameters<typeof listener>[0]) => {
      if (active && origin === await session) {
        received = true;
        listener(shares);
      }
    };
    ipcRenderer.on('superwiki:shares', update);
    void call('shares').then(shares => {
      if (active && !received) listener(shares);
    }).catch(() => {});
    return () => { active = false; ipcRenderer.off('superwiki:shares', update); };
  },
  sync: () => call('sync'),
  knowledge: (query) => call('knowledge', query),
  wikiEditor: () => call('wiki-editor'),
  wikiFile: (revision, path) => call('wiki-file', revision, path),
  changeWikiFile: (revision, change) => call('wiki-change', revision, change),
  wikiDiff: (revision) => call('wiki-diff', revision),
  publishWikiEdit: (revision, title, target) => call('wiki-publish', revision, title, target),
  activityCache: (source) => call('activity-cache', source),
  refreshActivity: (source, afterPending) => call('refresh-activity', source, afterPending),
  getBounty: number => call('get-bounty', number),
  createBounty: (draft) => call('create-bounty', draft),
  setAdminMode: (enabled) => call('set-admin-mode', enabled),
  onPersonalActivity(listener) {
    const update = async (_event: Electron.IpcRendererEvent, origin: string, activity: Parameters<typeof listener>[0]) => {
      if (origin === await session) listener(activity);
    };
    ipcRenderer.on('superwiki:personal-activity', update);
    return () => { ipcRenderer.off('superwiki:personal-activity', update); };
  },
  start: (repo) => call('start', repo),
  configureCurator: (repo, config) => call('configure-curator', repo, config),
  controlCurator: (repo, command) => call('control-curator', repo, command),
  status: (repo) => call('status', repo),
  assistant: () => call('assistant'),
  configureAssistant: (enabled, options) => call('configure-assistant', enabled, options),
  requestAssistant: task => call('request-assistant', task),
  assistantReply: (number, version, body, action) => call('assistant-reply', number, version, body, action),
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
