import path from 'node:path';
import { createHash } from 'node:crypto';
import * as core from '@superwiki/core';
import { collectorSettings, saveCollectorSettings } from '@superwiki/collector';
import { configureMember, memberStatus } from '@superwiki/curator';
import type { DesktopHandlers, ProjectSelection } from '../shared.js';
import { ensureGitPath } from './environment.js';
import { remember, removeProject, select, workspace } from './settings.js';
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
  await ensureGitPath();
  const project = await core.findBinding(dir);
  if (
    !project?.memberLogin ||
    project.projectDir !== dir ||
    project.projectId !== projectId ||
    project.repo.toLowerCase() !== repo.toLowerCase()
  )
    throw Error('本地目录的绑定已更改，请重新添加项目。');
}

export function projectRequests(session: WorkspaceSession, persist: WorkspaceSession['persist']) {
  return {
    home: async () => {
      const home = workspace(session.settings);
      if (home.project) {
        await ensureGitPath();
        const binding = await core.findBinding(home.project.dir).catch(() => null);
        if (
          !binding?.memberLogin ||
          binding.projectDir !== home.project.dir ||
          binding.projectId !== home.project.projectId ||
          binding.repo.toLowerCase() !== home.project.repo.toLowerCase()
        ) {
          home.unavailableProject = { ...home.project, title: home.team!.title };
          home.project = null;
          home.team = null;
        }
      }
      return home;
    },
    login: core.currentLogin,
    collectorSettings,
    saveCollectorSettings,
    create: async (owner, name, visibility) => {
      if (
        ![owner, name].every((v) => typeof v === 'string' && /^[a-z\d][a-z\d._-]*$/i.test(v)) ||
        !['private', 'public'].includes(visibility)
      )
        throw Error('请填写有效的 GitHub 账号或组织、仓库名及可见性。');
      const repo = core.repoSlug(owner + '/' + name);
      await core.createWiki(repo, visibility);
      return { repo };
    },
    initialize: async (input) => {
      const repo = core.repoSlug(input);
      await core.init(repo);
      return { repo };
    },
    inspectWikiRepository: core.inspectWikiRepository,
    addWikiProject: async (repo, input) => {
      const { id, title } = namedProject(input);
      return core.addWikiProject(repo, id, title);
    },
    draftImportChoices: () => core.draftImportChoices(session.current()),
    previewDraftImport: (name) => core.previewDraftImport(session.current(), name),
    importDraft: (name, hash) => core.importDraft(session.current(), name, hash),
    projectSkillStatus: () => core.projectSkillStatus(session.current()),
    installProjectSkill: (replace) => core.installProjectSkill(session.current(), replace),
    join: async (dir, input, projectId) => {
      const result = await core.join(absoluteDirectory(dir), core.repoSlug(input), projectId, 'skip');
      await persist(
        remember(session.settings, result.repo, result.projectId, result.projectDir, {
          title: result.snapshot.title,
        }),
      );
      return result;
    },
    inspectDirectory: (dir) => core.inspectDirectory(absoluteDirectory(dir)),
    openDirectory: async (dir, repo, projectId, previousDir) => {
      const p = await core.findBinding(absoluteDirectory(dir));
      if (!p || p.repo.toLowerCase() !== core.repoSlug(repo).toLowerCase() || p.projectId !== projectId)
        throw Error('主仓绑定已更改，请重新选择目录。');
      // Complete an interrupted join before registering it in the desktop.
      const { snapshot } = p.memberLogin
        ? await core.getProject(p.projectDir).catch(() => ({ snapshot: null }))
        : await core.join(p.projectDir, p.repo, p.projectId, 'skip');
      const next = remember(
        session.settings,
        p.repo,
        p.projectId,
        p.projectDir,
        snapshot ? { title: snapshot.title } : {},
      );
      await persist(
        previousDir && previousDir !== p.projectDir
          ? removeProject(next, { repo, projectId, dir: previousDir })
          : next,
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
      const dir = session.current();
      await verifySelection({ ...session.activeTeam(), dir });
      return core.projectPrompt(dir);
    },
  } satisfies Partial<DesktopHandlers>;
}
