import type * as core from '@superwiki/core';
import type { CuratorConfig, curatorStatus } from '@superwiki/curator';

export type PublishedPreview = Awaited<ReturnType<typeof core.preview>>;
export type ProjectInfo = Awaited<ReturnType<typeof core.getProject>>;
export interface Workspace {
  adminMode: boolean;
  project: { dir: string; repo: string } | null;
  team: { repo: string; prompt?: string } | null;
}
export interface DesktopApi {
  home(): Promise<Workspace>;
  login(): Promise<string>;
  chooseDirectory(): Promise<string | null>;
  create(
    owner: string,
    name: string,
    visibility: 'private' | 'public'
  ): Promise<{ repo: string; prompt: string; url: string }>;
  initialize(repo: string): Promise<{ repo: string; prompt: string; url: string }>;
  join(projectDir: string, repo: string): ReturnType<typeof core.join>;
  project(): Promise<ProjectInfo>;
  drafts(): ReturnType<typeof core.listDrafts>;
  draft(file: string): ReturnType<typeof core.readDraft>;
  save(file: string, body: string, previous: string): Promise<void>;
  preview(file: string): Promise<PublishedPreview & { token: string }>;
  publish(token: string): Promise<{ url: string; number: number }>;
  sync(): ReturnType<typeof core.sync>;
  knowledge(query?: string): ReturnType<typeof core.listKnowledge>;
  wikiEditor(): ReturnType<typeof core.wikiEditor>;
  wikiFile(revision: string, path: string): ReturnType<typeof core.wikiFile>;
  changeWikiFile(revision: string, change: core.WikiChange): ReturnType<typeof core.changeWikiFile>;
  wikiDiff(revision: string): ReturnType<typeof core.wikiDiff>;
  publishWikiEdit(revision: string, title: string, pushRepo: string): ReturnType<typeof core.publishWikiEdit>;
  activity(): ReturnType<typeof core.listActivity>;
  createBounty(draft: core.TeamQuestion): Promise<string>;
  bounties(): ReturnType<typeof core.listBounties>;
  setAdminMode(enabled: boolean): Promise<void>;
  reviews(): ReturnType<typeof core.listReviews>;
  onTasksUpdated(listener: (count: number, stale: boolean) => void): () => void;
  start(repo: string): ReturnType<typeof curatorStatus>;
  configureCurator(repo: string, config: CuratorConfig): Promise<void>;
  controlCurator(repo: string, command: 'scan' | 'stop'): Promise<void>;
  status(repo: string): ReturnType<typeof curatorStatus>;
  memberPrompt(): Promise<string>;
  copyDraftText(body: string): Promise<void>;
  open(url: string): Promise<void>;
  onClosing(flush: () => Promise<void>): () => void;
}
declare global {
  interface Window {
    superwiki: DesktopApi;
  }
}
