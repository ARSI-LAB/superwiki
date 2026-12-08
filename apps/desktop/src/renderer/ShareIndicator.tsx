import { useRef, useState } from 'react';
import { useLocation, useRevalidator } from 'react-router-dom';
import type { ShareStatus } from '../shared';
import { api } from './model';
import { Button, External } from './ui';
import { Icon } from './Icon';
import { useWorkbench } from './workbench';

function label(share: ShareStatus) {
  if (share.error) return '分享失败';
  if (share.result)
    return (share.result.kind === 'issue' ? '已提交 Issue #' : '已提交 PR #') + share.result.number;
  return share.progress + '…';
}

export function ShareIndicator() {
  const { shares, go, run } = useWorkbench();
  const { revalidate } = useRevalidator();
  const { pathname } = useLocation();
  const panel = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<string[]>([]);
  const visible = shares.filter((share) => !share.notificationExpired || reading.includes(share.token));
  const pending = visible.filter((s) => !s.result && !s.error);
  const current = pending.at(-1) ?? visible.at(-1);
  if (!current) return null;
  const summary = pending.length > 1 ? pending.length + ' 篇草稿正在分享…' : label(current);
  const state = current.error ? 'failed' : current.result ? 'sent' : 'pending';
  return (
    <div className="share-toast" data-state={state}>
      <button
        type="button"
        className="share-toast-trigger"
        popoverTarget="share-panel"
        title="查看分享状态"
        aria-label={summary}
      >
        <span className="share-toast-symbol" aria-hidden="true">
          {state === 'pending' ? (
            <span className="share-spinner" />
          ) : (
            <Icon name={state === 'sent' ? 'check' : 'alert'} />
          )}
        </span>
        <span className="share-toast-text">
          <span role="status">{summary}</span>
          <small>{current.title}</small>
        </span>
        <span className="share-toast-chevron">
          <Icon name="right" />
        </span>
      </button>
      <div
        id="share-panel"
        ref={panel}
        popover="auto"
        aria-label="分享状态"
        onToggle={(event) => setReading(event.newState === 'open' ? visible.map((share) => share.token) : [])}
      >
        {visible.map((share) => (
          <section key={share.token}>
            <strong>{share.title}</strong>
            <p className="meta">{label(share)}</p>
            {share.error && (
              <p role="alert" className="error">
                {share.error}
              </p>
            )}
            <div className="actions">
              {share.result && (
                <External url={share.result.url}>
                  {share.result.kind === 'issue' ? '打开争议 Issue' : '打开分享 PR'}
                </External>
              )}
              {share.result && share.result.kind !== 'issue' && (
                <Button
                  action={() => {
                    panel.current?.hidePopover();
                    go('/submissions?item=' + share.result!.number);
                  }}
                >
                  查看我的分享
                </Button>
              )}
              {share.error && (
                <Button
                  action={() => {
                    panel.current?.hidePopover();
                    go('/drafts?file=' + encodeURIComponent(share.file));
                  }}
                >
                  返回草稿
                </Button>
              )}
              {(share.result || share.error) && (
                <Button
                  action={() =>
                    run(async () => {
                      if (pathname === '/drafts') await revalidate();
                      await api.dismissShare(share.token);
                    })
                  }
                >
                  关闭提示
                </Button>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
