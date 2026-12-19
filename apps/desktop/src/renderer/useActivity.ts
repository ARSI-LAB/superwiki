import { useCallback, useEffect, useRef, useState } from 'react';
import { activityRefreshMs, type ActivitySnapshot, type ActivitySource } from '../shared';
import { api, errorText } from './model';

export function useActivity(source: ActivitySource, cached: ActivitySnapshot | null, linked: boolean) {
  const [activity, setActivity] = useState(cached);
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(true);
  const latest = useRef(0);

  const accept = useCallback((result: ActivitySnapshot) => {
    setActivity(result);
    setRefreshError('');
  }, []);
  const refresh = useCallback(
    async (afterPending = false) => {
      // A mutation can queue a second refresh behind a pending read.
      const request = ++latest.current;
      setRefreshing(true);
      try {
        const result = await api.refreshActivity(source, afterPending);
        if (request === latest.current) accept(result);
      } catch (err) {
        if (request === latest.current) setRefreshError(errorText(err));
      } finally {
        if (request === latest.current) setRefreshing(false);
      }
    },
    [source, accept],
  );

  useEffect(() => {
    const unsubscribe = source === 'personal' ? api.onPersonalActivity(accept) : undefined;
    void refresh(linked);
    const resume = () => void refresh(true);
    window.addEventListener('focus', resume);
    return () => {
      unsubscribe?.();
      window.removeEventListener('focus', resume);
    };
  }, [source, accept, refresh, linked]);

  useEffect(() => {
    if (source === 'personal' || refreshing) return;
    const timer = setTimeout(() => void refresh(), activityRefreshMs);
    return () => clearTimeout(timer);
  }, [source, refresh, refreshing]);

  return {
    activity,
    refresh,
    refreshing,
    error: refreshError || activity?.error,
    stale: !!refreshError || !!activity?.stale,
  };
}
