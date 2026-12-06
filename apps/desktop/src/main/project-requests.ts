import path from 'node:path';
import * as core from '@superwiki/core';
import { configureMember, memberStatus } from '@superwiki/curator';
import type { DesktopHandlers, ProjectSelection } from '../shared.js';
import { ensureGitPath } from './environment.js';
import { findTeam, remember, removeProject, select, workspace } from './settings.js';
import type { WorkspaceSession } from './workspace-session.js';

function absoluteDirectory(dir: unknown): string {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw Error('请选择本地代码项目的绝对路径。');
  return dir;
}
export async function verifySelection({ repo, projectId, dir }: ProjectSelection) {
  if (!dir) return;
  await ensureGitPath();
  const project = await core.findBinding(dir);
  if (
    project?.projectDir !== dir ||
    project.projectId !== projectId ||
    project.repo.toLowerCase() !== repo.toLowerCase()
  )
    throw Error('本地目录的绑定已更改，请重新添加项目。');
}

export function projectRequests(session: WorkspaceSession, persist: WorkspaceSession['persist']) {
  const { activeTeam, withSettings, checkSession } = session;
  async function teamPrompt(team: { repo: string; projectId: string; prompt?: string }, dir: string | null) {
    if (dir) {
      await verifySelection({ repo: team.repo, projectId: team.projectId, dir });
      return core.projectPrompt(dir);
    }
    return core.publishedPrompt(team.repo).catch(() => core.memberPromptFromCache(team.repo, team.prompt));
  }
  async function rememberTeam(
    result: { repo: string; projectId: string; prompt: string; url: string },
    keepSelection = false,
  ) {
    const next = remember(session.settings, result.repo, result.projectId, null, result.prompt);
    if (keepSelection) next.active = session.settings.active;
    await persist(next);
    return result;
  }

  return {
    home: async () => {
      const home = workspace(session.settings);
      if (home.project) {
        // Keep the project switcher accessible when a registered checkout was moved.
        const binding = await core.findBinding(home.project.dir).catch(() => null);
        home.project.personal =
          !!binding?.memberLogin &&
          binding.projectId === home.project.projectId &&
          binding.repo.toLowerCase() === home.project.repo.toLowerCase();
      }
      return home;
    },
    login: core.currentLogin,
    create: async (owner, name, visibility, projectId, title, keepSelection) => {
      if (
        ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
        !['private', 'public'].includes(visibility)
      )
        throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
      const repo = core.repoSlug(owner + '/' + name);
      if (findTeam(session.settings, repo, projectId))
        throw Error('工作台中已有这个知识库，请从项目列表打开。');
      return rememberTeam(await core.createWiki(repo, projectId, title, visibility), keepSelection);
    },
    initialize: async (input, projectId, title, keepSelection) => {
      const repo = core.repoSlug(input);
      const known = findTeam(session.settings, repo, projectId);
      if (!known) return rememberTeam(await core.init(repo, projectId, title), keepSelection);
      const dir =
        session.settings.active?.repo === known.repo && session.settings.active.projectId === known.projectId
          ? session.settings.active.dir
          : (known.dirs[0] ?? null);
      const prompt = await teamPrompt(known, dir);
      if (!keepSelection) await persist(remember(session.settings, repo, projectId, dir, prompt));
      return { repo: known.repo, url: core.repoURL(repo), prompt };
    },
    listWikiProjects: core.listWikiProjects,
    addWikiProject: core.addWikiProject,
    join: async (dir, input, projectId) => {
      const result = await core.join(absoluteDirectory(dir), core.repoSlug(input), projectId);
      await persist(remember(session.settings, result.repo, result.projectId, result.projectDir));
      return result;
    },
    wikiFromCheckout: (dir) => core.wikiFromCheckout(absoluteDirectory(dir)),
    inspectDirectory: (dir) => core.inspectDirectory(absoluteDirectory(dir)),
    openDirectory: async (dir, repo) => {
      const p = await core.findBinding(absoluteDirectory(dir));
      if (!p || p.repo.toLowerCase() !== core.repoSlug(repo).toLowerCase())
        throw Error('主仓绑定已更改，请重新选择目录。');
      // Complete an interrupted join before registering it in the desktop.
      if (!p.memberLogin) await core.join(p.projectDir, p.repo, p.projectId);
      await persist(remember(session.settings, p.repo, p.projectId, p.projectDir));
    },
    switchProject: async ({ repo, projectId, dir }) => {
      const next = select(session.settings, repo, projectId, dir);
      await verifySelection({ repo, projectId, dir });
      await persist(next);
    },
    removeProject: async (selection) => {
      const target = selection ?? session.settings.active;
      const next = removeProject(session.settings, selection);
      if (target?.dir) {
        const binding = await core.findBinding(target.dir).catch(() => null);
        if (
          binding &&
          binding.repo === target.repo &&
          binding.projectId === target.projectId &&
          binding.memberLogin &&
          (await memberStatus(target.dir)).config.enabled
        )
          await configureMember(target.dir, false);
      }
      await persist(next);
    },
    project: () => core.getProject(session.current()),
    memberPrompt: async () => {
      const team = activeTeam();
      const dir = session.settings.active?.dir ?? null;
      const started = session.id;
      const prompt = await teamPrompt(team, dir);
      if (prompt !== team.prompt) {
        await withSettings(async () => {
          checkSession(started);
          await persist(remember(session.settings, team.repo, team.projectId, dir, prompt));
        });
      }
      return prompt;
    },
  } satisfies Partial<DesktopHandlers>;
}
