import { createContext, useContext, type RefObject } from 'react';
import type { ShareStatus, Workspace } from '../shared';

import type { useInbox } from './inbox';

export interface Workbench {
  shares: ShareStatus[];
  inbox: ReturnType<typeof useInbox>;
  home: Workspace;
  busy: boolean;
  error: string;
  report(message: string): void;
  go(path: string): void;
  run(task: () => Promise<unknown>, saveFirst?: boolean): void;
  reader: RefObject<{ article: string; expanded: Map<string, boolean> }>;
  save: RefObject<(() => Promise<void>) | null>;
  tools: HTMLDivElement | null;
}
export const WorkbenchContext = createContext<Workbench | null>(null);
export function useWorkbench() {
  const value = useContext(WorkbenchContext);
  if (!value) throw Error('工作台尚未加载');
  return value;
}
