import { repoSlug } from '@superwiki/core';
import {
  configureCurator,
  configureMember,
  controlCurator,
  curatorStatus,
  memberReply,
  memberStatus,
  publishReviewSkill,
  rememberReviewProject,
  requestMemberTask,
  reviewSkillStatus,
  setCuratorTask,
  startCurator,
} from '@superwiki/curator';
import type { DesktopHandlers } from '../shared.js';
import type { WorkspaceSession } from './workspace-session.js';

export function assistantRequests(session: WorkspaceSession, refreshTray: () => Promise<void>) {
  const { activeTeam, current } = session;
  function allowedTeam(input: string) {
    const team = activeTeam();
    if (team.repo.toLowerCase() !== repoSlug(input).toLowerCase())
      throw Error('操作目标与当前已绑定团队知识库不符。');
    return team.repo;
  }
  function reviewScope() {
    const team = activeTeam();
    return { repo: team.repo, projectDir: session.settings.active?.dir ?? team.dirs[0] };
  }

  return {
    start: async (repo) => {
      const state = await startCurator(allowedTeam(repo));
      await refreshTray();
      return state;
    },
    setCuratorTask: async (repo, kind, enabled) => {
      const team = allowedTeam(repo);
      if (kind === 'reviewSkill' && enabled) await rememberReviewProject(reviewScope());
      const state = await setCuratorTask(team, kind, enabled);
      await refreshTray();
      return state;
    },
    configureCurator: (repo, config) => configureCurator(allowedTeam(repo), config),
    controlCurator: async (repo, command, kind) => {
      const team = allowedTeam(repo);
      if (command === 'scan' && kind === 'reviewSkill') await rememberReviewProject(reviewScope());
      if (command === 'scan') await startCurator(team, { once: true, kind });
      else await controlCurator(team, command);
      await refreshTray();
    },
    status: (repo) => curatorStatus(allowedTeam(repo)),
    reviewSkillStatus: () => reviewSkillStatus(reviewScope()),
    publishReviewSkill: (id) => publishReviewSkill(reviewScope(), id),
    assistant: () => memberStatus(current()),
    configureAssistant: async (enabled, options) => {
      const dir = current();
      const state = await configureMember(dir, enabled, options);
      await refreshTray();
      return state;
    },
    requestAssistant: (task) => requestMemberTask(current(), task),
    assistantReply: (number, version, body, action) => memberReply(current(), number, version, body, action),
  } satisfies Partial<DesktopHandlers>;
}
