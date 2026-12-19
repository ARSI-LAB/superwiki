import { useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';
import { when } from './model';
import { Button, CompactTime, Heading } from './ui';
import book from './automation-book.svg';
import './assistant.css';

export function AutomationHeader({
  title,
  active,
  running = active,
  warning,
  state,
  lastEnabledAt,
  pending,
  disabled,
  startLabel,
  onToggle,
  children,
}: {
  title: string;
  active: boolean;
  running?: boolean;
  warning?: boolean;
  state: string;
  lastEnabledAt?: string;
  pending?: string;
  disabled: boolean;
  startLabel: string;
  onToggle(): void;
  children?: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  return (
    <Heading title={title}>
      <div className="automation-controls">
        {!pending && (
          <span
            className="automation-state"
            data-running={running}
            data-warning={warning || undefined}
            role="status"
          >
            {state}
          </span>
        )}
        {active && !pending ? (
          <>
            <button
              type="button"
              className="automation-more"
              aria-label={title + '更多操作'}
              popoverTarget={id}
            >
              <Icon name="more" />
            </button>
            <div popover="auto" ref={menu} id={id} className="automation-menu">
              <p>上次开启　{when(lastEnabledAt)}</p>
              {children}
              <Button
                kind="link"
                disabled={disabled}
                action={() => {
                  menu.current?.hidePopover();
                  onToggle();
                }}
              >
                关闭{title}
              </Button>
            </div>
          </>
        ) : (
          <Button
            kind={active ? 'secondary' : 'primary'}
            pending={!!pending}
            pendingLabel={pending || '正在启动…'}
            action={onToggle}
            disabled={disabled}
          >
            {startLabel}
          </Button>
        )}
      </div>
    </Heading>
  );
}

export function AutomationReport({
  title,
  at,
  metrics,
  hint,
  actions,
  children,
}: {
  title: string;
  at?: string;
  metrics?: Record<string, number>;
  hint?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <section className="automation-report" aria-label="整理概览">
      <div className="report-row">
        <div>
          <div className="report-time">
            {children ? '最近成果' : '开始使用'}
            {at && <CompactTime value={at} />}
          </div>
          <h2>{title}</h2>
          {metrics && (
            <dl className="report-numbers">
              {Object.entries(metrics).map(([name, value]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {hint && !open && <div className="report-hint">{hint}</div>}
          <div className="actions">
            {children && (
              <button
                type="button"
                className="link"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen(!open)}
              >
                {open ? '收起整理结果' : '查看整理结果'}
                <Icon name="arrow" />
              </button>
            )}
            {actions}
          </div>
        </div>
        <img src={book} alt="" width="328" height="218" />
      </div>
      {children && (
        <div id={id} className="report-detail" hidden={!open}>
          {open && children}
        </div>
      )}
    </section>
  );
}

export function AutomationTasks({
  selected,
  total,
  saving,
  lastEnabledAt,
  history,
  children,
}: {
  selected: number;
  total: number;
  saving: boolean;
  lastEnabledAt?: string;
  history: ReactNode;
  children: ReactNode;
}) {
  const [show, setShow] = useState(false);
  const id = useId();
  return (
    <div className="automation-tasks">
      <div className="automation-bar">
        <h2>自动化任务</h2>
        <span role="status">{saving ? '正在保存设置…' : '已启用 ' + selected + ' / ' + total}</span>
        <button
          type="button"
          className="link"
          aria-expanded={show}
          aria-controls={id}
          onClick={() => setShow(!show)}
        >
          <Icon name="history" />
          {show ? '收起记录' : '运行记录'}
        </button>
      </div>
      <div className="automation-history" id={id} hidden={!show}>
        {lastEnabledAt && (
          <p className="assistant-notice">
            上次开启 <CompactTime value={lastEnabledAt} />
          </p>
        )}
        {show && history}
      </div>
      <div className="automation-list">{children}</div>
    </div>
  );
}

export function AutomationNotice({
  error,
  context,
  children,
}: {
  error: string;
  context: string;
  children?: ReactNode;
}) {
  const problem = /Bad credentials|HTTP 401/i.test(error)
    ? '请检查 GitHub 登录状态'
    : /github\.com/i.test(error) &&
        /EOF|timed out|connection|resolve host|connect to|network|TLS handshake/i.test(error)
      ? '暂时无法连接 GitHub'
      : error.startsWith('检视 Skill')
        ? error.split('。')[0]
        : '查看详情';
  return (
    <div className="assistant-feedback">
      <details className="automation-error" role="alert">
        <summary>
          <Icon name="warning" />
          {context}，{problem}
          <Icon name="right" />
        </summary>
        <p>{error}</p>
      </details>
      {children && <div className="actions">{children}</div>}
    </div>
  );
}
