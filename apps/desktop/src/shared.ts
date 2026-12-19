import type {
  collectorSettings,
  draftListing,
  createProjectSessionList,
  saveCollectorSettings,
  summarizeProjectSession,
} from '@superwiki/collector';
import type * as core from '@superwiki/core';
import type {
  configureMember,
  CuratorConfigChange,
  ReviewSkillStatus,
  curatorStatus,
  MemberOptions,
  KnowledgeAnswer,
  memberStatus,
  requestMemberTask,
} from '@superwiki/curator';

export type PublishedPreview = Awaited<ReturnType<typeof core.preview>>;
export type SessionDraftSource = { id: string } | { fileToken: string };
export interface DraftFileDiff {
  path: string;
  status: '新增' | '修改' | '删除';
  patch: string;
  text?: string;
  reason?: string;
  localBefore?: string;
  mode?: string;
}
export interface ShareStatus {
  token: string;
  file: string;
  title: string;
  progress: string;
  notificationExpired?: boolean;
  result?: { url: string; number: number; kind?: 'issue' };
  error?: string;
}
export type ProjectInfo = Awaited<ReturnType<typeof core.getProject>>;
export type ActivitySource = 'personal' | 'bounties';
export type ActivitySnapshot = core.Activity & { limited?: boolean };
export const activityRefreshMs = 60_000;
export interface ProjectSelection {
  projectId: string;
  repo: string;
  dir: string;
  memberLogin?: string | null;
}
export interface Workspace {
  wikis: string[];
  unavailableProject?: { dir: string; repo: string; projectId: string; title: string };
  parentLabels: Record<string, string>;
  teams: { repo: string; projectId: string; title: string; dirs: string[] }[];
  project: ProjectSelection | null;
  team: { repo: string; projectId: string; title: string } | null;
}
export interface ToolDiagnostic {
  tool: 'git' | 'gh' | 'codex';
  path?: string;
  version?: string;
  login?: string;
  detail?: string;
}
export interface DesktopUpdate {
  version: string;
  phase:
    | 'idle'
    | 'checking'
    | 'current'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'manual'
    | 'installing'
    | 'error';
  nextVersion?: string;
  percent?: number;
  error?: string;
}
export type DesktopUpdateStatus =
  DesktopUpdate | { version: string; phase: 'unavailable'; reason: string; releasesUrl: string };

export type AgentEditAction = 'share' | 'format' | 'question';
export interface AgentEditProposal {
  action: AgentEditAction;
  token: string;
  repo: string;
  projectId: string;
  content: string;
  path?: string;
}
export type ChatResult = KnowledgeAnswer & {
  proposals: AgentEditProposal[];
  operations: { title: string; url?: string; file?: string }[];
};

export type Appearance = 'system' | 'light' | 'dark';

export interface DesktopApi {
  appearance(): Promise<Appearance>;
  setAppearance(value: Appearance): Promise<void>;
  desktopUpdate(): Promise<DesktopUpdateStatus>;
  onDesktopUpdate(listener: (update: DesktopUpdate) => void): () => void;
  checkDesktopUpdate(): Promise<DesktopUpdate>;
  downloadDesktopUpdate(): Promise<DesktopUpdate>;
  revealDesktopUpdate(): Promise<void>;
  installDesktopUpdate(): Promise<void>;
  diagnostics(): Promise<ToolDiagnostic[]>;
  stopAgentTurn(id: string): Promise<void>;
  agentTurn(
    turnId: string,
    question: string,
    context: { question: string; answer: string }[],
  ): Promise<ChatResult>;
  home(): Promise<Workspace>;
  login(): Promise<string>;
  collectorSettings: typeof collectorSettings;
  saveCollectorSettings: typeof saveCollectorSettings;
  chooseDirectory(): Promise<string | null>;
  create(owner: string, name: string, visibility: 'private' | 'public'): Promise<{ repo: string }>;
  initialize(repo: string): Promise<{ repo: string }>;
  inspectWikiRepository(repo: string): ReturnType<typeof core.inspectWikiConnection>;
  addWikiProject(repo: string, title: string): ReturnType<typeof core.addWikiProject>;
  join(
    projectDir: string,
    repo: string,
    projectId: string,
    expectedLogin?: string,
  ): ReturnType<typeof core.join>;
  projectSkillStatus(): ReturnType<typeof core.projectSkillStatus>;
  installProjectSkill(
    replacements?: { name: string; hash: string }[],
  ): ReturnType<typeof core.installProjectSkill>;
  inspectDirectory(dir: string): ReturnType<typeof core.inspectDirectory>;
  openDirectory(dir: string, repo: string, projectId: string, previousDir?: string): Promise<void>;
  switchProject(selection: ProjectSelection): Promise<void>;
  removeProject(selection?: ProjectSelection): Promise<void>;
  project(): Promise<ProjectInfo>;
  wikiUsage(): ReturnType<typeof core.wikiUsage>;
  draftImportChoices(): ReturnType<typeof core.draftImportChoices>;
  previewDraftImport(name: string): ReturnType<typeof core.previewDraftImport>;
  importDraft(name: string, hash: string): ReturnType<typeof core.importDraft>;
  openArticleLink(url: string): Promise<void>;
  draftListing(): ReturnType<typeof draftListing>;
  createExampleDraft(): Promise<string>;
  publishAgentEdit(token: string): Promise<{ url: string }>;
  draft(file: string): ReturnType<typeof core.readDraft>;
  save(file: string, body: string, previous: string): Promise<void>;
  trashDraft(file: string, previous: string, attachments?: string): Promise<void>;
  draftDiff(file: string): Promise<DraftFileDiff[]>;
  preview(file: string): Promise<PublishedPreview & { token: string; diff: DraftFileDiff[] }>;
  startShare(token: string): Promise<void>;
  onShares(listener: (shares: ShareStatus[]) => void): () => void;
  dismissShare(token: string): Promise<void>;
  snapshotImage(commit: string, path: string): Promise<string | null>;
  openKnowledgeFolder(): Promise<void>;
  sync(): ReturnType<typeof core.sync>;
  submissionDiff(number: number, head: string): ReturnType<typeof core.submissionDiff>;
  wikiRemoteCommit(): Promise<string>;
  knowledge(query?: string): ReturnType<typeof core.listKnowledge>;
  wikiEditor(): ReturnType<typeof core.wikiEditor>;
  wikiFile(revision: string, path: string): ReturnType<typeof core.wikiFile>;
  changeWikiFile(revision: string, change: core.WikiChange): ReturnType<typeof core.changeWikiFile>;
  wikiDiff(revision: string): ReturnType<typeof core.wikiDiff>;
  publishWikiEdit(revision: string, title: string, pushRepo: string): ReturnType<typeof core.publishWikiEdit>;
  changeTask(
    number: number,
    action: core.TaskAction,
    recipient?: string,
    expectedUpdate?: string,
  ): ReturnType<typeof core.changeTask>;
  activityCache(source: ActivitySource): Promise<ActivitySnapshot | null>;
  refreshActivity(source: ActivitySource, afterPending?: boolean): Promise<ActivitySnapshot>;
  onPersonalActivity(listener: (activity: ActivitySnapshot) => void): () => void;
  getBounty(number: number): ReturnType<typeof core.getBounty>;
  createBounty(draft: core.TeamQuestion): Promise<string>;
  start(repo: string): ReturnType<typeof curatorStatus>;
  configureCurator(repo: string, config: CuratorConfigChange): Promise<void>;
  setCuratorTask(
    repo: string,
    kind: 'submission' | 'bounty' | 'reviewSkill' | 'dreaming',
    enabled: boolean,
  ): ReturnType<typeof curatorStatus>;
  controlCurator(
    repo: string,
    command: 'scan' | 'stop',
    kind?: 'submission' | 'bounty' | 'reviewSkill' | 'dreaming',
  ): Promise<void>;
  status(repo: string): ReturnType<typeof curatorStatus>;
  reviewSkillStatus(): Promise<ReviewSkillStatus>;
  assistant(): ReturnType<typeof memberStatus>;
  configureAssistant(
    control: Parameters<typeof configureMember>[1],
    options: Partial<MemberOptions>,
  ): ReturnType<typeof memberStatus>;
  recentSessions(
    id?: string,
  ): Promise<Awaited<ReturnType<ReturnType<typeof createProjectSessionList>>> & { id: string }>;
  chooseSessionFile(): Promise<{ token: string; name: string } | null>;
  summarizeSession(source: SessionDraftSource): ReturnType<typeof summarizeProjectSession>;
  requestAssistant(task: Parameters<typeof requestMemberTask>[1]): Promise<void>;
  memberPrompt(): Promise<string>;
  copyDraftText(body: string): Promise<void>;
  open(url: string): Promise<void>;
  onClosing(flush: () => Promise<void>): () => void;
}
/** Requests travel through the project-session guard. Subscriptions stay in the preload. */
export type DesktopRequests = Omit<
  DesktopApi,
  'onClosing' | 'onPersonalActivity' | 'onShares' | 'onDesktopUpdate'
> & {
  shares(): Promise<ShareStatus[]>;
  enableCloseGuard(): Promise<void>;
  cancelClose(): Promise<void>;
  closeAfterSave(): Promise<void>;
};
export type DesktopHandlers = {
  [K in keyof DesktopRequests]: (
    ...args: Parameters<DesktopRequests[K]>
  ) => ReturnType<DesktopRequests[K]> | Awaited<ReturnType<DesktopRequests[K]>>;
};
declare global {
  interface Window {
    superwiki: DesktopApi;
  }
}
