import type { ReactNode } from 'react';
import { TriggerModes } from './ui';
import { Icon } from './Icon';
import { when } from './model';
import './assistant.css';

export function TaskPanel({
  id,
  title,
  icon,
  enabled,
  switchLabel,
  toggle,
  disabled,
  lastManualAt,
  error,
  detail,
  children,
  actions,
}: {
  id: string;
  title: string;
  icon: string;
  enabled: boolean;
  switchLabel: string;
  toggle(): void;
  disabled: boolean;
  lastManualAt?: string | null;
  error?: string;
  detail: string;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section className="assistant-task" aria-labelledby={id + '-heading'} data-task={id}>
      <header className="assistant-task-heading">
        <span className="assistant-task-icon">
          <Icon name={icon} />
        </span>
        <h2 id={id + '-heading'}>{title}</h2>
        <button
          type="button"
          className="assistant-switch"
          role="switch"
          aria-checked={enabled}
          aria-label={switchLabel}
          disabled={disabled}
          onClick={toggle}
        >
          <span>{switchLabel}</span>
          <span className="assistant-switch-track" aria-hidden="true" />
        </button>
      </header>
      <div className="assistant-once">
        <p>{detail}</p>
        <div className="actions">{actions}</div>
        {lastManualAt !== undefined && (
          <p>
            上次手动启动　
            {lastManualAt ? <time dateTime={lastManualAt}>{when(lastManualAt)}</time> : '尚无记录'}
          </p>
        )}
        {error && (
          <details className="assistant-task-error">
            <summary>上次运行失败，查看详情</summary>
            <p>{error}</p>
          </details>
        )}
      </div>
      {children && <div className="assistant-task-form">{children}</div>}
    </section>
  );
}

export function ScheduleFields({
  label,
  webhook = true,
  intervalLabel = '轮询间隔（分钟）',
  mode,
  time,
  minutes,
  disabled,
  changeMode,
  changeTime,
  changeMinutes,
  children,
}: {
  label: string;
  webhook?: boolean;
  intervalLabel?: string;
  mode: 'daily' | 'poll' | 'webhook';
  time: string;
  minutes: number | string;
  disabled: boolean;
  changeMode(mode: 'daily' | 'poll' | 'webhook'): void;
  changeTime(time: string): void;
  changeMinutes(minutes: string): void;
  children?: ReactNode;
}) {
  return (
    <div className="assistant-fields">
      <TriggerModes
        label={label}
        value={mode}
        disabled={disabled}
        choices={[
          ['daily', '每天'],
          ['poll', '定时任务'],
          ...(webhook ? [['webhook', 'GitHub Webhook'] as const] : []),
        ]}
        change={changeMode}
      />
      {mode === 'daily' && (
        <label>
          本机时间
          <input type="time" disabled={disabled} value={time} onChange={(e) => changeTime(e.target.value)} />
        </label>
      )}
      {mode === 'poll' && (
        <label>
          {intervalLabel}
          <input
            type="number"
            min={1}
            max={10080}
            disabled={disabled}
            value={minutes}
            onChange={(e) => changeMinutes(e.target.value)}
          />
        </label>
      )}
      {mode === 'webhook' && children}
    </div>
  );
}
