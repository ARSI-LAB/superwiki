import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { findBinding, writeJson } from '@superwiki/core';
import { ensureGitPath } from './environment.js';
import { emptySettings, findTeam, readSettings, type Settings } from './settings.js';

export function createWorkspaceSession(storeFile: string, onSwitch: () => void) {
  let settings = emptySettings();
  let selection: Settings['active'] = null;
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
  // Pin the member when opening a project. Saving appearance or notification
  // receipts must never adopt a different binding from the filesystem.
  async function pin(active: Settings['active'], memberLogin?: string) {
    if (!active) return null;
    if (!memberLogin) {
      await ensureGitPath();
      memberLogin = (await findBinding(active.dir).catch(() => null))?.memberLogin;
    }
    return { ...active, memberLogin: memberLogin ?? null };
  }
  async function persist(next: Settings, memberLogin?: string) {
    const selected = next.active === settings.active ? selection : await pin(next.active, memberLogin);
    await writeJson(storeFile, next);
    const switched =
      selection?.repo !== selected?.repo ||
      selection?.dir !== selected?.dir ||
      selection?.projectId !== selected?.projectId ||
      selection?.memberLogin !== selected?.memberLogin;
    settings = next;
    selection = selected;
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
    get selection() {
      return selection;
    },
    get id() {
      return session;
    },
    async load() {
      settings = readSettings(JSON.parse(await readFile(storeFile, 'utf8')));
      selection = await pin(settings.active);
    },
    current,
    activeTeam,
    persist,
    withSettings,
    checkSession,
  };
}
export type WorkspaceSession = ReturnType<typeof createWorkspaceSession>;
