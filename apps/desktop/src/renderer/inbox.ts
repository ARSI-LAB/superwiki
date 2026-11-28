import { useEffect, useMemo, useState } from 'react';
import type { ActivitySnapshot, Workspace } from '../shared';
import { api, errorText } from './model';

type Item = ActivitySnapshot['items'][number];
function revision(item: Item) {
  return JSON.stringify([item.updatedAt, item.state, item.myAction]);
}

export function useInbox(project: Workspace['project']) {
  const [activity, setActivity] = useState<ActivitySnapshot | null>(null);
  const [error, setError] = useState('');
  const [readRevision, setReadRevision] = useState(0);
  const repo = project?.repo.toLowerCase();

  useEffect(() => {
    setActivity(null);
    setError('');
    if (!project) return;
    let active = true;
    let received = false;
    const unsubscribe = api.onPersonalActivity(snapshot => {
      if (!active) return;
      received = true;
      setActivity(snapshot);
      setError('');
    });
    void api.activityCache('personal').then(cached => {
      if (active && !received && cached) setActivity({ ...cached, stale: true });
    }).catch(() => {});
    void api.refreshActivity('personal').catch(err => {
      if (active) setError(errorText(err));
    });
    return () => { active = false; unsubscribe(); };
  }, [project?.dir, repo]);

  const storageKey = activity?.login && repo
    ? 'superwiki.read.v1/' + repo + '/' + activity.login.toLowerCase() : null;
  const read = useMemo((): Record<string, string> => {
    if (!storageKey) return {};
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch { return {}; }
  }, [storageKey, readRevision]);
  const items = activity?.items.filter(item => item.state !== 'unknown') ?? [];
  const unread = (item: Item) => read[item.url] !== revision(item);
  function markRead(selected: Item[]) {
    if (!storageKey || !selected.some(unread)) return;
    const next = { ...read };
    for (const item of selected) next[item.url] = revision(item);
    localStorage.setItem(storageKey, JSON.stringify(next));
    setReadRevision(value => value + 1);
  }
  return { activity, error, items, unread, markRead, count: items.filter(unread).length };
}
