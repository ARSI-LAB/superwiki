import { createContext, useContext, type Context, type RefObject } from 'react';
import type { DesktopUpdateStatus, SessionDraftSource, ShareStatus, Workspace } from '../shared';
import type { useAutomationStatus } from './useAutomationStatus';
import type { useChatSession } from './useChatSession';

export interface SummaryTask {
  pending: boolean;
  message: string;
  targets: { file: string; label: string }[];
}
export interface DraftSummary {
  file: string;
  id: string;
  title: string;
}

export interface Workbench {
  pending: {
    drafts?: DraftSummary[];
    draftWarning: boolean;
    tasks?: import('./activity-list').ActivityItem[];
    stale: boolean;
  };

  summary: SummaryTask | null;
  summarize(source: SessionDraftSource): void;
  dismissSummary(): void;
  chat: ReturnType<typeof useChatSession>;
  automation: ReturnType<typeof useAutomationStatus>['feeds'];
  shares: ShareStatus[];
  desktopUpdate: DesktopUpdateStatus | null;
  home: Workspace;
  busy: boolean;
  error: string;
  report(message: string): void;
  go(path: string): void;
  run(task: () => Promise<unknown>, saveFirst?: boolean): void;
  reader: RefObject<{
    selection: { article: string; query: string; browsingResults: boolean };
    position: { key: string; top: number };
    preview?: Partial<Record<'narrow' | 'wide', boolean>>;
    folders: Map<string, boolean>;
    visible: boolean;
    width: number;
  }>;
  save: RefObject<(() => Promise<void>) | null>;
}
// React Refresh can replace consumers before the existing provider remounts.
export const WorkbenchContext: Context<Workbench | null> =
  import.meta.hot?.data.workbenchContext ?? createContext<Workbench | null>(null);
if (import.meta.hot) import.meta.hot.data.workbenchContext = WorkbenchContext;
export function useWorkbench() {
  const value = useContext(WorkbenchContext);
  if (!value) throw Error('工作台尚未加载');
  return value;
}
