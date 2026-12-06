import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeJson } from '@superwiki/core';
import { emptySettings, findTeam, readSettings, type Settings } from './settings.js';

export function createWorkspaceSession(storeFile: string, onSwitch: () => void) {
  let settings = emptySettings();
  let session = randomUUID();
  let pendingSettings = Promise.resolve();
  function withSettings<T>(action: () => T | Promise<T>): Promise<T> {
    const result = pendingSettings.then(action);
    pendingSettings = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function persist(next: Settings) {
    await writeJson(storeFile, next);
    const switched =
      settings.active?.repo !== next.active?.repo ||
      settings.active?.dir !== next.active?.dir ||
      settings.active?.projectId !== next.active?.projectId;
    settings = next;
    if (switched) {
      session = randomUUID();
      onSwitch();
    }
  }
  function current() {
    if (!settings.active?.dir) throw Error('请先加入本地代码项目。');
    return settings.active.dir;
  }
  function activeTeam() {
    const team = settings.active && findTeam(settings, settings.active.repo, settings.active.projectId);
    if (!team) throw Error('请先选择团队知识库。');
    return team;
  }
  function checkSession(expected: unknown) {
    if (expected !== session) throw Error('当前项目已切换，请重新打开该操作。');
  }
  return {
    get settings() {
      return settings;
    },
    get id() {
      return session;
    },
    async load() {
      settings = readSettings(JSON.parse(await readFile(storeFile, 'utf8')));
    },
    current,
    activeTeam,
    persist,
    withSettings,
    checkSession,
  };
}
export type WorkspaceSession = ReturnType<typeof createWorkspaceSession>;
