import { app, Notification, shell } from 'electron';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as core from '@superwiki/core';
import { activityRefreshMs, type ActivitySnapshot, type ActivitySource } from '../shared.js';
import type { WorkspaceSession } from './workspace-session.js';
import { githubUrl } from './github-url.js';

export function createActivityFeed(
  dataDir: string,
  session: WorkspaceSession,
  onActivity: (activity: core.Activity) => void,
) {
  const { current, activeTeam, checkSession, persist, withSettings } = session;
  const reminders = new Map<string, { message: Notification; attemptedAt: number }>();
  function teamActivityFile(source: 'bounties' | 'reviews') {
    if (source !== 'bounties' && source !== 'reviews') throw Error('未知的活动列表。');
    return path.join(
      dataDir,
      'activity',
      activeTeam().repo.toLowerCase(),
      activeTeam().projectId,
      source === 'bounties' ? 'bounties-v3.json' : 'reviews-v1.json',
    );
  }
  async function readActivityCache(source: ActivitySource): Promise<ActivitySnapshot | null> {
    if (source === 'personal') return core.readCachedActivity(current());
    const file = teamActivityFile(source);
    const repo = activeTeam().repo;
    const saved = await readFile(file, 'utf8')
      .then(
        (raw) =>
          JSON.parse(raw) as {
            repo: string;
            activity: ActivitySnapshot;
          },
      )
      .catch(() => null);
    return saved?.repo === repo && Array.isArray(saved.activity?.items) ? saved.activity : null;
  }
  const pendingActivity = new Map<string, Promise<ActivitySnapshot>>();
  function getActivity(source: ActivitySource, afterPending = false): Promise<ActivitySnapshot> {
    const started = session.id;
    const key = started + ':' + source;
    const pending = pendingActivity.get(key);
    if (pending) {
      if (!afterPending) return pending;
      return pending
        .catch(() => {})
        .then(() => {
          checkSession(started);
          return getActivity(source);
        });
    }
    const refresh = source === 'personal' ? refreshPersonalActivity() : refreshTeamActivity(source);
    const result = refresh.finally(() => pendingActivity.delete(key));
    pendingActivity.set(key, result);
    return result;
  }
  async function refreshTeamActivity(source: 'bounties' | 'reviews'): Promise<ActivitySnapshot> {
    const file = teamActivityFile(source);
    const repo = activeTeam().repo;
    const list = await (source === 'bounties'
      ? core.listBounties(current())
      : core.listReviews(repo, activeTeam().projectId));
    const activity = { ...list, refreshedAt: new Date().toISOString(), stale: false };
    await core.writeJson(file, { repo, activity }).catch(() => {
      // A failed cache write should not suppress a successful refresh.
    });
    return activity;
  }
  // Called under withSettings so notification callbacks and project changes share one write queue.
  async function saveNotified(notified: string[]) {
    const team = activeTeam();
    if (notified.length === team.notified.length && notified.every((key, i) => key === team.notified[i]))
      return;
    await persist({
      ...session.settings,
      teams: session.settings.teams.map((t) => (t === team ? { ...t, notified } : t)),
    });
  }

  function retireReminder(key: string) {
    const previous = reminders.get(key);
    if (!previous) return;
    reminders.delete(key);
    if (process.platform === 'darwin') previous.message.close();
  }

  function showReminder(key: string, item: core.ActivityItem) {
    const previous = reminders.get(key);
    // Some platforms can silently drop a request. Give it a poll interval to acknowledge.
    if (previous && Date.now() - previous.attemptedAt < activityRefreshMs) return;
    retireReminder(key);
    try {
      const url = githubUrl(item.url);
      const message = new Notification({
        title: item.title,
        body: item.myAction,
        ...(process.platform === 'darwin' && { id: key }),
      });
      reminders.set(key, { message, attemptedAt: Date.now() });
      const acknowledge = (shown: boolean) => {
        void withSettings(async () => {
          if (reminders.get(key)?.message !== message) return;
          const { notified } = activeTeam();
          if (shown) {
            if (!notified.includes(key)) await saveNotified([...notified, key]);
          } else {
            await saveNotified(notified.filter((receipt) => receipt !== key));
            reminders.delete(key);
          }
        }).catch((err) => console.warn('无法保存通知回执', err));
      };
      message.once('show', () => acknowledge(true));
      message.once('failed', () => acknowledge(false));
      message.once('click', () => {
        if (process.platform === 'darwin' && reminders.get(key)?.message !== message) return;
        void shell.openExternal(url).catch((err) => console.warn('无法打开通知链接', err));
      });
      message.show();
    } catch (err) {
      reminders.delete(key);
      console.warn('无法发送待办通知', err);
    }
  }

  async function refreshPersonalActivity() {
    const started = session.id;
    const dir = current();
    const { repo, projectId } = activeTeam();
    const result = await core.withProjectSelection({ repo, projectId, dir }, () => core.listActivity(dir));
    if (session.id === started) {
      onActivity(result);
    }
    if (result.stale) return result;
    await withSettings(async () => {
      if (session.id !== started) return;
      const team = activeTeam();
      const repo = team.repo;
      if (!result.login) return;
      const prefix = repo + '#user:' + result.login.toLowerCase() + ':';
      const actions = result.items
        .filter((item) => item.myAction)
        .map((item) => ({
          item,
          key: prefix + item.number + ':' + item.state + (item.assignmentId ? ':' + item.assignmentId : ''),
        }));
      app.dock?.setBadge(actions.length ? String(actions.length) : '');
      const activeKeys = new Set(actions.map((action) => action.key));
      // Receipts can outlive the Electron process that posted the notification.
      const expired = team.notified.filter((key) => key.startsWith(prefix) && !activeKeys.has(key));
      if (process.platform === 'darwin' && expired.length) Notification.remove(expired);
      for (const key of reminders.keys()) {
        if (!activeKeys.has(key)) retireReminder(key);
      }
      const notified = new Set(team.notified);
      for (const key of expired) notified.delete(key);
      // Consume pre-account assignment receipts when their original task is observed.
      for (const { item, key } of actions) {
        if (item.kind === 'bounty' && item.state === 'assigned' && notified.delete(repo + '#' + item.number))
          notified.add(key);
      }
      await saveNotified([...notified]);
      if (!Notification.isSupported()) return;
      for (const { item, key } of actions) {
        if (!notified.has(key)) showReminder(key, item);
      }
    });
    return result;
  }
  return {
    readCache: readActivityCache,
    refresh: getActivity,
    reset() {
      for (const key of reminders.keys()) retireReminder(key);
      app.dock?.setBadge('');
    },
  };
}
