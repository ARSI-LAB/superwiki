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
export async function verifySelection(selection: ProjectSelection) {
  await ensureGitPath();
  const project = await core.findBinding(selection.dir);
  if (!project?.memberLogin || !core.matchesSelection(project, selection))
    throw Error('本地目录的绑定已更改，请重新添加项目。');
  return project.memberLogin;
}

export function projectRequests(session: WorkspaceSession, persist: WorkspaceSession['persist']) {
  return {
    home: async () => {
      const home = workspace(session.settings, session.selection);
      if (home.project) {
        await ensureGitPath();
        const binding = await core.findBinding(home.project.dir).catch(() => null);
        if (!binding?.memberLogin || !core.matchesSelection(binding, home.project)) {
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
    inspectWikiRepository: core.inspectWikiConnection,
    addWikiProject: async (repo, input) => {
      const { id, title } = namedProject(input);
      return core.addWikiProject(repo, id, title);
    },
    draftImportChoices: () => core.draftImportChoices(session.current()),
    previewDraftImport: (name) => core.previewDraftImport(session.current(), name),
    importDraft: (name, hash) => core.importDraft(session.current(), name, hash),
    projectSkillStatus: () => core.projectSkillStatus(session.current()),
    installProjectSkill: (replace) => core.installProjectSkill(session.current(), replace),
    join: async (dir, input, projectId, expectedLogin) => {
      const result = await core.join(
        absoluteDirectory(dir),
        core.repoSlug(input),
        projectId,
        'skip',
        expectedLogin,
      );
      await persist(
        remember(session.settings, result.repo, result.projectId, result.projectDir, {
          title: result.snapshot.title,
        }),
        result.memberLogin,
      );
      return result;
    },
    inspectDirectory: (dir) => core.inspectDirectory(absoluteDirectory(dir)),
    openDirectory: async (dir, repo, projectId, previousDir) => {
      const p = await core.findBinding(absoluteDirectory(dir));
      if (!p || p.repo.toLowerCase() !== core.repoSlug(repo).toLowerCase() || p.projectId !== projectId)
        throw Error('主仓绑定已更改，请重新选择目录。');
      if (!p.memberLogin) throw Error('绑定缺少成员身份，请重新连接项目。');
      const { snapshot } = await core.getProject(p.projectDir).catch(() => ({ snapshot: null }));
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
        p.memberLogin,
      );
    },
    switchProject: async ({ repo, projectId, dir }) => {
      const next = select(session.settings, repo, projectId, dir);
      const memberLogin = await verifySelection({ repo, projectId, dir });
      await persist(next, memberLogin);
    },
    removeProject: async (selection) => {
      const target = !selection || selection.dir === session.selection?.dir ? session.selection : selection;
      const next = removeProject(session.settings, selection);
      if (target?.dir) {
        const binding = await core.findBinding(target.dir).catch(() => null);
        if (binding?.memberLogin && core.matchesSelection(binding, target))
          await core.withProjectSelection({ ...target, memberLogin: binding.memberLogin }, async () => {
            if ((await memberStatus(target.dir)).config.enabled) await configureMember(target.dir, false);
          });
      }
      await persist(next);
    },
    project: () => core.getProject(session.current()),
    wikiUsage: () => core.wikiUsage(session.current()),
    memberPrompt: async () => {
      const dir = session.current();
      await verifySelection({ ...session.activeTeam(), dir });
      return core.projectPrompt(dir);
    },
  } satisfies Partial<DesktopHandlers>;
}
