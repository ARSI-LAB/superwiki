import { useId, useState, type ReactNode } from 'react';
import { TriggerModes } from './ui';
import { Icon } from './Icon';
import { when } from './model';
import './assistant.css';

// Invalid drafts never enter the save queue. Check them before starting work,
// while still letting the user stop a task or leave the page.
export function validSchedule(scope: ParentNode | null = document) {
  const invalid = scope?.querySelector<HTMLInputElement>('input[data-save-setting]:invalid');
  invalid?.focus();
  invalid?.closest('.assistant-fields')?.scrollIntoView({ block: 'nearest' });
  return !invalid;
}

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
  actions?: ReactNode;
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
          onClick={(event) => {
            if (enabled || validSchedule(event.currentTarget.closest('section'))) toggle();
          }}
        >
          <span>{switchLabel}</span>
          <span className="assistant-switch-track" aria-hidden="true" />
        </button>
      </header>
      <div className="assistant-once">
        <p>{detail}</p>
        {actions && <div className="actions">{actions}</div>}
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
  mode,
  time,
  minutes,
  disabled,
  changeMode,
  changeTime,
  changeMinutes,
  runOnce,
  runDisabled = disabled,
  runPending = false,
  runLabel = '运行一次',
}: {
  runOnce(): void;
  runDisabled?: boolean;
  runPending?: boolean;
  runLabel?: string;
  mode: 'daily' | 'poll';
  time: string;
  minutes: number | string;
  disabled: boolean;
  changeMode(mode: 'daily' | 'poll'): void;
  changeTime(time: string): Promise<void>;
  changeMinutes(minutes: string): Promise<void>;
}) {
  return (
    <div className="assistant-fields">
      <TriggerModes
        label="运行频率"
        value={mode}
        disabled={disabled}
        choices={[
          ['daily', '每天'],
          ['poll', '按间隔'],
        ]}
        change={changeMode}
      />
      {mode === 'daily' && (
        <ScheduleInput label="本机时间" type="time" value={time} disabled={disabled} commit={changeTime} />
      )}
      {mode === 'poll' && (
        <ScheduleInput
          label="间隔（分钟）"
          type="number"
          value={String(minutes)}
          disabled={disabled}
          commit={changeMinutes}
        />
      )}
      <button
        type="button"
        className="secondary run-once"
        disabled={runDisabled || runPending}
        aria-busy={runPending || undefined}
        onClick={(event) => {
          if (validSchedule(event.currentTarget.closest('section'))) runOnce();
        }}
      >
        {runPending ? '运行中…' : runLabel}
      </button>
    </div>
  );
}

function ScheduleInput({
  label,
  type,
  value,
  disabled,
  commit,
}: {
  label: string;
  type: 'time' | 'number';
  value: string;
  disabled: boolean;
  commit(value: string): Promise<void>;
}) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const errorId = useId();
  return (
    <>
      <label>
        <span>{label}</span>
        <input
          data-save-setting
          type={type}
          min={type === 'number' ? 1 : undefined}
          max={type === 'number' ? 10080 : undefined}
          required
          disabled={disabled}
          value={draft ?? value}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
            setError('');
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onBlur={async (event) => {
            if (draft === undefined) return;
            if (draft === value) {
              setDraft(undefined);
              return;
            }
            if (!event.currentTarget.validity.valid) {
              setError(type === 'time' ? '请选择每天运行的时间。' : '请输入 1 到 10080 的整数分钟。');
              return;
            }
            await commit(draft);
            // Show the confirmed value even when the save failed. Keep edits made while waiting.
            setDraft((current) => (current === draft ? undefined : current));
          }}
        />
      </label>
      {error && (
        <span id={errorId} className="assistant-setting-error" role="alert">
          {error}
        </span>
      )}
    </>
  );
}
