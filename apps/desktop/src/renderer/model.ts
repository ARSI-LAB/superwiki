import type { DesktopApi } from '../shared';

export const api = window.superwiki;
export const when = (t?: string | null) =>
  t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '尚无记录';
export const base = (dir: string) => dir.split(/[/\\]/).filter(Boolean).at(-1) || dir;
export const labels = {
  home: '首页',
  assistant: '个人助手',
  tasks: '我的待办',
  drafts: '待分享',
  submissions: '我的投稿',
  editor: '编辑知识库',
  knowledge: '知识库',
  bounties: '团队求证',
  reviews: '审阅投稿',
  curator: '团队助手',
  settings: '项目设置',
};
export const curatorOwnerHint = '建议每个项目只由一位维护者在一台电脑上启用团队助手，避免重复处理同一份投稿或提问。';
export const states: Record<string, string> = {
  submitted: '已提交',
  processing: '整理中',
  'changes-requested': '需要修改',
  review: '待审阅',
  merged: '已合并',
  closed: '已关闭',
  assigned: '已分派',
  answered: '已回答',
  clarification: '等待补充',
  related: '已关联',
  reviewed: '已复核',
  maintainer: '待确认',
  unclaimed: '待认领',
  open: '已开启',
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
