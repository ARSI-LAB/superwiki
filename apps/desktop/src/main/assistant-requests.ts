import { recentProjectSessions, summarizeProjectSession } from '@superwiki/collector';
import { repoSlug } from '@superwiki/core';
import {
  configureCurator,
  configureMember,
  controlCurator,
  curatorStatus,
  memberReply,
  memberStatus,
  rememberReviewProject,
  requestMemberTask,
  reviewSkillStatus,
  setCuratorTask,
  startCurator,
} from '@superwiki/curator';
import type { DesktopHandlers } from '../shared.js';
import { reviewScope } from './settings.js';
import type { WorkspaceSession } from './workspace-session.js';

export function assistantRequests(session: WorkspaceSession, refreshTray: () => Promise<void>) {
  const { activeTeam, current } = session;
  function allowedTeam(input: string) {
    const team = activeTeam();
    if (team.repo.toLowerCase() !== repoSlug(input).toLowerCase())
      throw Error('操作目标与当前已绑定团队知识库不符。');
    return team.repo;
  }
  return {
    start: async (repo) => {
      const state = await startCurator(allowedTeam(repo), activeTeam());
      await refreshTray();
      return state;
    },
    setCuratorTask: async (repo, kind, enabled) => {
      const team = allowedTeam(repo);
      const state = await setCuratorTask(
        team,
        kind,
        enabled,
        reviewScope(session.settings, team, activeTeam().projectId),
      );
      await refreshTray();
      return state;
    },
    configureCurator: (repo, config) => configureCurator(allowedTeam(repo), config, activeTeam()),
    controlCurator: async (repo, command, kind) => {
      const team = allowedTeam(repo);
      if (command === 'scan' && kind === 'reviewSkill')
        await rememberReviewProject(reviewScope(session.settings, team, activeTeam().projectId));
      if (command === 'scan')
        await startCurator(team, { projectId: activeTeam().projectId, once: true, kind });
      else await controlCurator(team, command, activeTeam());
      await refreshTray();
    },
    status: (repo) => curatorStatus(allowedTeam(repo), activeTeam()),
    reviewSkillStatus: () => reviewSkillStatus(activeTeam()),
    assistant: () => memberStatus(current()),
    configureAssistant: async (enabled, options) => {
      const dir = current();
      const state = await configureMember(dir, enabled, options);
      await refreshTray();
      return state;
    },
    recentSessions: (limit) => recentProjectSessions(current(), limit),
    summarizeSession: (id) => summarizeProjectSession(current(), id),
    requestAssistant: (task) => requestMemberTask(current(), task),
    assistantReply: (number, version, body, action) => memberReply(current(), number, version, body, action),
  } satisfies Partial<DesktopHandlers>;
}
