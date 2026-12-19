import type { DesktopApi, ShareStatus } from '../shared';

export const api = window.superwiki;
export function pendingDrafts<T extends { file: string }>(drafts: T[], shares: ShareStatus[]) {
  return drafts.filter((item) => !shares.some((s) => s.file === item.file && s.result));
}
export const when = (t?: string | null) =>
  t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '尚无记录';
export const base = (dir: string) => dir.split(/[/\\]/).filter(Boolean).at(-1) || dir;
export const labels = {
  home: '首页',
  assistant: '个人自动化',
  tasks: '我的待办',
  drafts: '待分享',
  submissions: '我的分享',
  editor: '编辑知识库',
  knowledge: '知识库',
  ask: 'Agent 助手',
  bounties: '团队问答',
  teamTasks: '团队待办',
  curator: '团队自动化',
  settings: '设置',
};
export const curatorOwnerHint =
  '建议每个项目只由一位维护者在一台电脑上启用团队自动化，避免重复处理同一份分享或提问。';
export const states: Record<string, string> = {
  approved: '已通过审阅',
  submitted: '已提交',
  open: '讨论中',
  processing: '整理中',
  'changes-requested': '需要修改',
  review: '待审阅',
  merged: '已合并',
  closed: '已关闭',
  unclaimed: '待认领',
  assigned: '已分派',
  unassigned: '未分派',
  unknown: '状态未知',
  organized: '已整理',
};
export type ProjectView = keyof typeof labels;
export const errorText = (message: unknown) =>
  (message instanceof Error ? message.message : String(message)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  );
export type Article = Awaited<ReturnType<DesktopApi['knowledge']>>['entries'][number];
