import { randomUUID } from 'node:crypto';
import { dialog, type BrowserWindow } from 'electron';
import {
  inspectProjectSessionFile,
  createProjectSessionList,
  summarizeProjectSession,
} from '@superwiki/collector';
import { repoSlug } from '@superwiki/core';
import {
  configureCurator,
  configureMember,
  controlCurator,
  curatorStatus,
  memberStatus,
  rememberReviewProject,
  requestMemberTask,
  reviewSkillStatus,
  toggleCuratorTask,
  startCurator,
} from '@superwiki/curator';
import type { DesktopHandlers } from '../shared.js';
import { reviewScope } from './settings.js';
import type { WorkspaceSession } from './workspace-session.js';

export function assistantRequests(
  session: WorkspaceSession,
  refreshTray: () => Promise<void>,
  currentWindow: () => BrowserWindow | null,
) {
  const { activeTeam, current } = session;
  let sessionList:
    | {
        id: string;
        workspace: string;
        read: ReturnType<typeof createProjectSessionList>;
      }
    | undefined;
  let selectedFile: { token: string; workspace: string; path: string; id: string } | undefined;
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
      const state = await toggleCuratorTask(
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
      const scope = activeTeam();
      if (command === 'scan' && kind === 'reviewSkill') {
        const workspace = session.id;
        await rememberReviewProject(reviewScope(session.settings, team, scope.projectId));
        session.checkSession(workspace);
      }
      if (command === 'scan') await startCurator(team, { projectId: scope.projectId, once: true, kind });
      else await controlCurator(team, command, scope);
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
    recentSessions: async (id) => {
      if (id === undefined) {
        sessionList = {
          id: randomUUID(),
          workspace: session.id,
          read: createProjectSessionList(current()),
        };
      }
      const list = sessionList;
      if (!list || list.workspace !== session.id || (id !== undefined && id !== list.id))
        throw Error('请重新打开会话列表。');
      return { id: list.id, ...(await list.read(id !== undefined)) };
    },
    chooseSessionFile: async () => {
      const window = currentWindow();
      if (!window) return null;
      const workspace = session.id;
      const dir = current();
      const result = await dialog.showOpenDialog(window, {
        title: '选择 Codex 会话文件',
        properties: ['openFile'],
        filters: [{ name: 'Codex 会话文件', extensions: ['jsonl', 'zst'] }],
      });
      const path = result.filePaths[0];
      if (result.canceled || !path) return null;
      session.checkSession(workspace);
      const file = await inspectProjectSessionFile(dir, path);
      session.checkSession(workspace);
      const token = randomUUID();
      selectedFile = { token, workspace, path: file.path, id: file.id };
      return { token, name: file.name };
    },
    summarizeSession: (source) => {
      const dir = current();
      if (source && 'id' in source && typeof source.id === 'string')
        return summarizeProjectSession(dir, source.id);
      if (
        !source ||
        !('fileToken' in source) ||
        !selectedFile ||
        selectedFile.workspace !== session.id ||
        selectedFile.token !== source.fileToken
      )
        throw Error('会话文件选择已失效，请重新选择。');
      return summarizeProjectSession(dir, selectedFile);
    },
    requestAssistant: (task) => requestMemberTask(current(), task),
  } satisfies Partial<DesktopHandlers>;
}
