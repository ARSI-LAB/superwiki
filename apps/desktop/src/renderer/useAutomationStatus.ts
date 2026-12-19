import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { Workspace } from '../shared';
import { api, errorText } from './model';
import { createAutomationFeed, type AutomationFeed } from './automation-feed';

export const runningLabel = '本机运行中';
export const unavailableLabel = '暂无法读取本机状态';

export function teamFailures(status: Awaited<ReturnType<typeof api.status>>) {
  return status.lastError ? [...new Set(status.failedTasks)] : [];
}

export function useAutomationStatus(home: Workspace) {
  const dir = home.project?.dir;
  const repo = home.team?.repo;
  const [feeds] = useState(() => ({
    assistant: createAutomationFeed<Awaited<ReturnType<typeof api.assistant>>>(),
    curator: createAutomationFeed<Awaited<ReturnType<typeof api.status>>>(),
  }));
  const { assistant, curator } = feeds;
  useEffect(() => {
    if (dir) return assistant.start(api.assistant);
  }, [dir, assistant]);
  useEffect(() => {
    if (repo) return curator.start(() => api.status(repo));
  }, [repo, curator]);

  // Only changes to navigation labels or the draft count should rerender the shell.
  const assistantLabel = useSyncExternalStore(assistant.subscribe, () => {
    if (!dir) return '未设置个人目录';
    const { value, error } = assistant.snapshot();
    if (error) return unavailableLabel;
    if (!value) return;
    if (value.running) return runningLabel;
    return value.config.enabled ? '个人自动化等待启动' : '个人自动化已关闭';
  });
  const curatorLabel = useSyncExternalStore(curator.subscribe, () => {
    const { value, error } = curator.snapshot();
    if (error) return unavailableLabel;
    if (value) return value.running ? runningLabel : '团队自动化已关闭';
  });
  const curatorWarning = useSyncExternalStore(curator.subscribe, () => {
    const { value, error } = curator.snapshot();
    if (!value?.lastError || error) return;
    const count = teamFailures(value).length;
    return count ? count + ' 项失败' : '团队任务异常';
  });
  const lastReview = useSyncExternalStore(
    assistant.subscribe,
    () => assistant.snapshot().value?.progress.lastReview,
  );
  return { feeds, assistant: assistantLabel, curator: curatorLabel, curatorWarning, lastReview };
}

export function useAutomationPage<T>(feed: AutomationFeed<T>, initial: T) {
  // Render the route's fresh read on the first frame, even if the sidebar
  // already holds an older value from before the page opened.
  const [{ value, error }, setSnapshot] = useState<ReturnType<typeof feed.snapshot>>({ value: initial });
  useLayoutEffect(() => {
    const unsubscribe = feed.subscribe(() => setSnapshot(feed.snapshot()));
    feed.update(initial);
    return unsubscribe;
  }, [feed, initial]);
  return { status: value ?? initial, setStatus: feed.update, readError: error ? errorText(error) : '' };
}
