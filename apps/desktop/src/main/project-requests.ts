import path from 'node:path';
import { createHash } from 'node:crypto';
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

function namedProject(input: string) {
  if (typeof input !== 'string' || !input.trim() || /[\r\n]/.test(input)) throw Error('请填写单行项目名称。');
  const title = input.trim().normalize('NFC');
  const slug = title.toLowerCase().replace(/\s+/g, '-');
  try {
    return { title, id: core.projectId(slug) };
  } catch {
    // Paths and GitHub labels require a portable ID. Keep retries deterministic for every title.
    return { title, id: 'project-' + createHash('sha256').update(title).digest('hex').slice(0, 16) };
  }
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
    result: {
      repo: string;
      projectId: string;
      title: string;
      prompt: string;
      url: string;
    },
    dir: string | null,
  ) {
    const next = remember(session.settings, result.repo, result.projectId, null, {
      prompt: result.prompt,
      title: result.title,
    });
    next.active = session.settings.active;
    if (!next.active) next.pendingSetup = { repo: result.repo, projectId: result.projectId, dir };
    await persist(next);
    return result;
  }

  return {
    home: async () => {
      const home = workspace(session.settings);
      if (home.project) {
        await ensureGitPath();
        const binding = await core.findBinding(home.project.dir).catch(() => null);
        if (
          binding?.projectDir !== home.project.dir ||
          binding.projectId !== home.project.projectId ||
          binding.repo.toLowerCase() !== home.project.repo.toLowerCase()
        ) {
          home.unavailableProject = { ...home.project, title: home.team!.title };
          home.project = null;
          home.team = null;
        } else home.project.personal = !!binding.memberLogin;
      }
      return home;
    },
    login: core.currentLogin,
    create: async (owner, name, visibility, project, dir) => {
      const localDir = dir === undefined ? null : absoluteDirectory(dir);
      const { id, title } = namedProject(project);
      if (
        ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
        !['private', 'public'].includes(visibility)
      )
        throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
      const repo = core.repoSlug(owner + '/' + name);
      if (findTeam(session.settings, repo, id)) throw Error('工作台中已有这个知识库，请从项目列表打开。');
      return rememberTeam(await core.createWiki(repo, id, title, visibility), localDir);
    },
    initialize: async (input, project, localDir) => {
      const selectedDir = localDir === undefined ? null : absoluteDirectory(localDir);
      const { id: projectId, title } = namedProject(project);
      const repo = core.repoSlug(input);
      const known = findTeam(session.settings, repo, projectId);
      if (!known) return rememberTeam(await core.init(repo, projectId, title), selectedDir);
      const dir =
        session.settings.active?.repo === known.repo && session.settings.active.projectId === known.projectId
          ? session.settings.active.dir
          : (known.dirs[0] ?? null);
      const prompt = await teamPrompt(known, dir);
      if (!session.settings.active && !known.dirs.length)
        return rememberTeam(
          { repo: known.repo, projectId, title: known.title ?? title, url: core.repoURL(repo), prompt },
          selectedDir,
        );
      return { repo: known.repo, projectId, url: core.repoURL(repo), prompt };
    },
    listWikiProjects: core.listWikiProjects,
    manageWiki: async (input, projectId) => {
      const repo = core.repoSlug(input);
      const known = findTeam(session.settings, repo, projectId);
      if (known?.dirs.length) throw Error('这个项目已连接本地目录，请在项目列表中打开。');
      if (known) return persist(select(session.settings, repo, projectId, null));
      const projects = await core.listWikiProjects(repo);
      const project = projects.find((entry) => entry.id === projectId);
      if (!project) throw Error('知识库中找不到此项目，请刷新项目列表。');
      await persist(remember(session.settings, repo, projectId, null, { title: project.title }));
    },
    addWikiProject: (repo, input) => {
      const { id, title } = namedProject(input);
      return core.addWikiProject(repo, id, title);
    },
    join: async (dir, input, projectId, keepLocalSkill) => {
      const result = await core.join(absoluteDirectory(dir), core.repoSlug(input), projectId, keepLocalSkill);
      await persist(
        remember(session.settings, result.repo, result.projectId, result.projectDir, {
          title: result.snapshot.title,
        }),
      );
      return result;
    },
    wikiFromCheckout: (dir) => core.wikiFromCheckout(absoluteDirectory(dir)),
    inspectDirectory: (dir) => core.inspectDirectory(absoluteDirectory(dir)),
    openDirectory: async (dir, repo, projectId) => {
      const p = await core.findBinding(absoluteDirectory(dir));
      if (!p || p.repo.toLowerCase() !== core.repoSlug(repo).toLowerCase() || p.projectId !== projectId)
        throw Error('主仓绑定已更改，请重新选择目录。');
      // Complete an interrupted join before registering it in the desktop.
      const { snapshot } = p.memberLogin
        ? await core.getProject(p.projectDir).catch(() => ({ snapshot: null }))
        : await core.join(p.projectDir, p.repo, p.projectId);
      await persist(
        remember(
          session.settings,
          p.repo,
          p.projectId,
          p.projectDir,
          snapshot ? { title: snapshot.title } : {},
        ),
      );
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
          await persist(remember(session.settings, team.repo, team.projectId, dir, { prompt }));
        });
      }
      return prompt;
    },
  } satisfies Partial<DesktopHandlers>;
}
