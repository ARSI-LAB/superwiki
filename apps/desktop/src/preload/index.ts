import { contextBridge, ipcRenderer, webFrame } from 'electron';
import type { DesktopApi, DesktopRequests } from '../shared.js';

// The native traffic lights keep their size when the document zoom changes.
if (process.platform === 'darwin') {
  const syncWindowScale = () =>
    document.documentElement.style.setProperty('--window-scale', String(webFrame.getZoomFactor()));
  window.addEventListener('DOMContentLoaded', syncWindowScale, { once: true });
  window.addEventListener('resize', syncWindowScale);
}

// Each renderer document keeps its original project session. A delayed editor
// callback from an old document cannot act on the next selection.
const session: Promise<string> = ipcRenderer.invoke('superwiki:session');
async function call<K extends keyof DesktopRequests>(
  name: K,
  ...args: Parameters<DesktopRequests[K]>
): Promise<Awaited<ReturnType<DesktopRequests[K]>>> {
  return ipcRenderer.invoke(`superwiki:${name}`, await session, ...args);
}
function request<K extends keyof DesktopRequests>(name: K) {
  return (...args: Parameters<DesktopRequests[K]>) => call(name, ...args);
}
// The document owns the close listener even while React remounts the workbench.
let flushEditor: (() => Promise<void>) | undefined;
ipcRenderer.on('superwiki:flush-before-close', async () => {
  try {
    await flushEditor?.();
  } catch {
    // The editor displays the save error and stays open.
    await call('cancelClose');
    return;
  }
  await call('closeAfterSave');
});
const api: DesktopApi = {
  appearance: request('appearance'),
  setAppearance: request('setAppearance'),
  desktopUpdate: request('desktopUpdate'),
  onDesktopUpdate(listener) {
    const receive = (_event: Electron.IpcRendererEvent, update: Parameters<typeof listener>[0]) =>
      listener(update);
    ipcRenderer.on('superwiki:desktop-update', receive);
    return () => {
      ipcRenderer.off('superwiki:desktop-update', receive);
    };
  },
  checkDesktopUpdate: request('checkDesktopUpdate'),
  downloadDesktopUpdate: request('downloadDesktopUpdate'),
  revealDesktopUpdate: request('revealDesktopUpdate'),
  installDesktopUpdate: request('installDesktopUpdate'),
  home: request('home'),
  diagnostics: request('diagnostics'),
  login: request('login'),
  collectorSettings: request('collectorSettings'),
  saveCollectorSettings: request('saveCollectorSettings'),
  chooseDirectory: request('chooseDirectory'),
  create: request('create'),
  initialize: request('initialize'),
  inspectWikiRepository: request('inspectWikiRepository'),
  addWikiProject: request('addWikiProject'),
  join: request('join'),
  projectSkillStatus: request('projectSkillStatus'),
  installProjectSkill: request('installProjectSkill'),
  inspectDirectory: request('inspectDirectory'),
  openDirectory: request('openDirectory'),
  switchProject: request('switchProject'),
  removeProject: request('removeProject'),
  project: request('project'),
  draftImportChoices: request('draftImportChoices'),
  previewDraftImport: request('previewDraftImport'),
  importDraft: request('importDraft'),
  openArticleLink: request('openArticleLink'),
  draftListing: request('draftListing'),
  createExampleDraft: request('createExampleDraft'),
  publishAgentEdit: request('publishAgentEdit'),
  draft: request('draft'),
  save: request('save'),
  trashDraft: request('trashDraft'),
  draftDiff: request('draftDiff'),
  preview: request('preview'),
  startShare: request('startShare'),
  dismissShare: request('dismissShare'),
  onShares(listener) {
    let received = false;
    let active = true;
    const update = async (
      _event: Electron.IpcRendererEvent,
      origin: string,
      shares: Parameters<typeof listener>[0],
    ) => {
      if (active && origin === (await session)) {
        received = true;
        listener(shares);
      }
    };
    ipcRenderer.on('superwiki:shares', update);
    void call('shares')
      .then((shares) => {
        if (active && !received) listener(shares);
      })
      .catch(() => {});
    return () => {
      active = false;
      ipcRenderer.off('superwiki:shares', update);
    };
  },
  openKnowledgeFolder: request('openKnowledgeFolder'),
  sync: request('sync'),
  stopAgentTurn: request('stopAgentTurn'),
  agentTurn: request('agentTurn'),
  snapshotImage: request('snapshotImage'),
  submissionDiff: request('submissionDiff'),
  wikiRemoteCommit: request('wikiRemoteCommit'),
  knowledge: request('knowledge'),
  wikiUsage: request('wikiUsage'),
  wikiEditor: request('wikiEditor'),
  wikiFile: request('wikiFile'),
  changeWikiFile: request('changeWikiFile'),
  wikiDiff: request('wikiDiff'),
  publishWikiEdit: request('publishWikiEdit'),
  changeTask: request('changeTask'),
  activityCache: request('activityCache'),
  refreshActivity: request('refreshActivity'),
  getBounty: request('getBounty'),
  createBounty: request('createBounty'),
  onPersonalActivity(listener) {
    const update = async (
      _event: Electron.IpcRendererEvent,
      origin: string,
      activity: Parameters<typeof listener>[0],
    ) => {
      if (origin === (await session)) listener(activity);
    };
    ipcRenderer.on('superwiki:personal-activity', update);
    return () => {
      ipcRenderer.off('superwiki:personal-activity', update);
    };
  },
  start: request('start'),
  configureCurator: request('configureCurator'),
  setCuratorTask: request('setCuratorTask'),
  controlCurator: request('controlCurator'),
  status: request('status'),
  reviewSkillStatus: request('reviewSkillStatus'),
  assistant: request('assistant'),
  configureAssistant: request('configureAssistant'),
  recentSessions: request('recentSessions'),
  chooseSessionFile: request('chooseSessionFile'),
  summarizeSession: request('summarizeSession'),
  requestAssistant: request('requestAssistant'),
  memberPrompt: request('memberPrompt'),
  copyDraftText: request('copyDraftText'),
  open: request('open'),
  onClosing(flush) {
    flushEditor = flush;
    void call('enableCloseGuard');
    return () => {
      if (flushEditor === flush) flushEditor = undefined;
    };
  },
};
contextBridge.exposeInMainWorld('superwiki', api);
