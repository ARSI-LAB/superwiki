import type * as core from '@superwiki/core';
import type { curatorStatus } from '@superwiki/curator';

export type PublishedPreview = Awaited<ReturnType<typeof core.preview>>;
export type ProjectInfo = Awaited<ReturnType<typeof core.getProject>>;
export interface WorkspaceHistory {
  projects: Array<{ dir: string; repo: string }>;
  teams: Array<{ repo: string; prompt: string }>;
  activeProject: string | null;
  activeTeam: string | null;
}
export interface DesktopApi {
  home(): Promise<WorkspaceHistory>;
  login(): Promise<string>;
  chooseDirectory(): Promise<string | null>;
  create(
    owner: string,
    name: string,
    visibility: 'private' | 'public'
  ): Promise<{ repo: string; prompt: string; url: string }>;
  initialize(repo: string): Promise<{ repo: string; prompt: string; url: string }>;
  join(projectDir: string, repo: string): ReturnType<typeof core.join>;
  select(projectDir: string): Promise<ProjectInfo>;
  project(): Promise<ProjectInfo>;
  selectTeam(repo: string): Promise<void>;
  drafts(): ReturnType<typeof core.listDrafts>;
  draft(file: string): ReturnType<typeof core.readDraft>;
  save(file: string, body: string, previous: string): Promise<void>;
  preview(file: string): Promise<PublishedPreview & { token: string }>;
  publish(token: string): Promise<{ url: string; number: number }>;
  sync(): ReturnType<typeof core.sync>;
  knowledge(query?: string): ReturnType<typeof core.listKnowledge>;
  activity(): ReturnType<typeof core.listActivity>;
  start(repo: string): ReturnType<typeof curatorStatus>;
  status(repo: string): ReturnType<typeof curatorStatus>;
  copyPrompt(repo: string): Promise<void>;
  copyDraftText(body: string): Promise<void>;
  open(url: string): Promise<void>;
  onClosing(flush: () => Promise<void>): void;
}
declare global {
  interface Window {
    superwiki: DesktopApi;
  }
}
