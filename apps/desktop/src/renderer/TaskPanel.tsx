import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { CompactTime, TriggerModes } from './ui';
import { Icon } from './Icon';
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
  controlLabel,
  toggle,
  disabled,
  lastManualAt,
  detail,
  children,
  actions,
  frequency,
  result,
  note,
}: {
  id: string;
  title: string;
  icon: string;
  enabled: boolean;
  controlLabel: string;
  toggle(): void;
  disabled: boolean;
  lastManualAt?: string | null;
  detail: string;
  frequency: string;
  result?: ReactNode;
  note?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const panel = useId();
  const task = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!expanded || !task.current) return;
    const row = task.current;
    const height = row.closest('main')?.clientHeight ?? window.innerHeight;
    row.scrollIntoView({ block: row.offsetHeight > height ? 'start' : 'nearest' });
  }, [expanded]);
  function changeTask() {
    if (enabled || validSchedule(task.current)) toggle();
  }
  return (
    <section ref={task} className="assistant-task" aria-labelledby={id + '-heading'} data-task={id}>
      <header className="assistant-task-heading">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={panel}
          className="task-toggle"
          onClick={(event) => {
            if (!expanded || validSchedule(event.currentTarget.closest('section'))) setExpanded(!expanded);
          }}
        >
          <span className="assistant-task-icon">
            <Icon name={icon} />
          </span>
          <span className="task-name">
            <span id={id + '-heading'}>{title}</span>
            {note && <small>{note}</small>}
          </span>
          <span className="task-frequency">
            <Icon name="clock" />
            {frequency}
          </span>
          <Icon name="right" />
        </button>
        <button
          type="button"
          className="assistant-switch"
          role="switch"
          aria-checked={enabled}
          aria-label={controlLabel}
          title={controlLabel}
          disabled={disabled}
          onClick={changeTask}
        >
          <span className="assistant-switch-track" aria-hidden="true" />
        </button>
      </header>
      <div className="assistant-task-form" hidden={!expanded} id={panel}>
        {result && <div className="task-result">{result}</div>}
        <p>{detail}</p>
        {actions && <div className="actions">{actions}</div>}
        {children}
        {lastManualAt !== undefined && (
          <p>
            上次手动启动　
            {lastManualAt ? <CompactTime value={lastManualAt} /> : '尚无记录'}
          </p>
        )}
      </div>
    </section>
  );
}

export function frequencyLabel(mode: 'daily' | 'poll', time: string, minutes: number | string) {
  return mode === 'daily' ? '每天 ' + time : '每 ' + minutes + ' 分钟';
}

export function ScheduleFields({
  mode,
  time,
  minutes,
  disabled,
  changeMode,
  changeTime,
  changeMinutes,
  runLabel = '运行一次',
  runOnce,
  runDisabled = disabled,
  runPending = false,
}: {
  runLabel?: string;
  runOnce(): void;
  runDisabled?: boolean;
  runPending?: boolean;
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
        <Icon name="play" />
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
