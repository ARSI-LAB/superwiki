import { useState } from 'react';
import { ActivityDetail } from './Activity';
import { api, states, when } from './model';
import { Button, Empty, Heading, Status } from './ui';
import { useWorkbench } from './workbench';

export function Messages() {
  const { inbox, run } = useWorkbench();
  const [selected, setSelected] = useState<string | null>(null);
  const { activity, items } = inbox;
  const detail = items.find(item => item.url === selected);
  const error = inbox.error || activity?.error;
  return <>
    <Heading title="消息" desc="我的投稿和团队问答，每个事项显示最近一次更新。">
      <div className="actions">
        {inbox.count > 0 && <Button action={() => run(async () => inbox.markRead(items))}>全部标为已读</Button>}
        <Button icon="refresh" action={() => run(() => api.refreshActivity('personal'))}>刷新</Button>
      </div>
    </Heading>
    {activity?.refreshedAt && <p className="meta">
      {activity.stale ? '上次刷新 ' : '最近刷新 '}{when(activity.refreshedAt)}
    </p>}
    {error && <p className="error" role="status">{error}</p>}
    {items.length ? <div className="item-list">
      {items.map(item => <button type="button" key={item.url} className="row-action" onClick={() => {
        run(async () => { inbox.markRead([item]); setSelected(item.url); });
      }}>
        <span>
          <strong>{item.title}</strong>
          <small>{item.kind === 'submission' ? '投稿' : '团队提问'} #{item.number} · {states[item.state] ?? item.state} · {when(item.updatedAt)}</small>
          <small>{item.myAction || item.recentReply?.split('\n')[0] || item.next}</small>
        </span>
        {inbox.unread(item) && <Status>未读</Status>}
      </button>)}
    </div> : activity || error
      ? <Empty icon="messages" title={error ? '暂时无法加载消息' : '暂无消息'} hint={error ? '请检查 GitHub 连接后刷新。' : '投稿和团队问题有动态时，可以在这里查看。'} />
      : <p role="status">正在加载消息…</p>}
    {detail && <ActivityDetail item={detail} review={false} close={() => setSelected(null)} />}
  </>;
}
