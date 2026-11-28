import { useRef } from 'react';
import { useLocation, useRevalidator } from 'react-router-dom';
import type { ShareStatus } from '../shared';
import { api } from './model';
import { Button, External } from './ui';
import { useWorkbench } from './workbench';

function label(share: ShareStatus) {
  if (share.error) return '投稿失败';
  if (share.result) return '已提交 PR #' + share.result.number;
  return share.progress + '…';
}

export function ShareIndicator() {
  const { shares, go, run } = useWorkbench();
  const { revalidate } = useRevalidator();
  const { pathname } = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const pending = shares.filter(s => !s.result && !s.error);
  const current = pending.at(-1) ?? shares.at(-1);
  if (!current) return null;
  const summary = pending.length > 1 ? pending.length + ' 篇草稿正在投稿…' : label(current);
  return (
    <div className="share-indicator">
      <button type="button" className="secondary" popoverTarget="share-panel" title="查看投稿状态" aria-label={summary}>
        <span role="status">{summary}</span>
      </button>
      <div id="share-panel" ref={panel} popover="auto" aria-label="投稿状态">
        {shares.map(share => <section key={share.token}>
          <strong>{share.title}</strong>
          <p className="meta">{label(share)}</p>
          {share.error && <p role="alert" className="error">{share.error}</p>}
          <div className="actions">
            {share.result && <External url={share.result.url}>打开投稿 PR</External>}
            {share.result && <Button action={() => {
              panel.current?.hidePopover();
              go('/submissions?item=' + share.result!.number);
            }}>查看我的投稿</Button>}
            {share.error && <Button action={() => {
              panel.current?.hidePopover();
              go('/drafts?file=' + encodeURIComponent(share.file));
            }}>返回草稿</Button>}
            {(share.result || share.error) && <Button action={() => run(async () => {
              if (pathname === '/drafts') await revalidate();
              await api.dismissShare(share.token);
            })}>关闭提示</Button>}
          </div>
        </section>)}
      </div>
    </div>
  );
}
