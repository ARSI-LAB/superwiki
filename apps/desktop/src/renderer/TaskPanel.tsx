import { useId, useState, type ReactNode } from 'react';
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
  changeTime(time: string): Promise<boolean>;
  changeMinutes(minutes: string): Promise<boolean>;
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
        <ScheduleInput label="本机时间" type="time" value={time} disabled={disabled} commit={changeTime} />
      )}
      {mode === 'poll' && (
        <ScheduleInput
          label={intervalLabel}
          type="number"
          value={String(minutes)}
          disabled={disabled}
          commit={changeMinutes}
        />
      )}
      {mode === 'webhook' && children}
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
  commit(value: string): Promise<boolean>;
}) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  const errorId = useId();
  return (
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
            setError(type === 'time' ? '请填写有效的本机时间。' : '请输入 1 到 10080 的整数分钟。');
            return;
          }
          if (await commit(draft)) setDraft((current) => (current === draft ? undefined : current));
        }}
      />
      {error && (
        <span id={errorId} className="assistant-setting-error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

type WebhookPatch = { port?: number; publicUrl?: string; secret?: string };

export function WebhookSettings({
  port,
  publicUrl,
  hasSecret,
  disabled,
  commit,
}: {
  port: number;
  publicUrl?: string;
  hasSecret: boolean;
  disabled: boolean;
  commit(patch: WebhookPatch): Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ port?: string; publicUrl?: string; secret?: string }>({});
  const [error, setError] = useState('');
  const team = publicUrl !== undefined;
  const edit = (patch: typeof draft) => {
    setDraft({ ...draft, ...patch });
    setError('');
  };
  async function save() {
    const patch: WebhookPatch = {};
    if (draft.port !== undefined && Number(draft.port) !== port) {
      const value = Number(draft.port);
      if (!Number.isInteger(value) || value < 1 || value > 65535) {
        setError('监听端口须为 1 到 65535 的整数。');
        return;
      }
      patch.port = value;
    }
    if (draft.publicUrl !== undefined && draft.publicUrl.trim() !== publicUrl) {
      const value = draft.publicUrl.trim();
      const url = URL.parse(value);
      if (value && (url?.protocol !== 'https:' || url.username || url.password || url.hash)) {
        setError('请填写有效的公网 HTTPS 回调地址。');
        return;
      }
      patch.publicUrl = value;
    }
    if (draft.secret?.trim()) patch.secret = draft.secret;
    if ((!hasSecret && !patch.secret) || !Object.keys(patch).length) return;
    if (await commit(patch)) setDraft((current) => (current === draft ? {} : current));
  }

  return (
    <div
      className="assistant-webhook-fields"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) void save();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) event.target.blur();
      }}
    >
      {team && (
        <label>
          公网 HTTPS 回调地址
          <input
            data-save-setting
            type="url"
            disabled={disabled}
            value={draft.publicUrl ?? publicUrl}
            onChange={(event) => edit({ publicUrl: event.currentTarget.value })}
          />
        </label>
      )}
      <label>
        {team ? '本机监听端口' : '监听端口'}
        <input
          data-save-setting
          type="number"
          min={1}
          max={65535}
          disabled={disabled}
          value={draft.port ?? port}
          onChange={(event) => edit({ port: event.currentTarget.value })}
        />
      </label>
      <label>
        {team ? '签名密钥' : 'Webhook 密钥'}
        <input
          data-save-setting
          type="password"
          autoComplete="new-password"
          disabled={disabled}
          placeholder={hasSecret ? '已设置，留空沿用' : ''}
          value={draft.secret ?? ''}
          onChange={(event) => edit({ secret: event.currentTarget.value })}
        />
      </label>
      {error ? (
        <span className="assistant-setting-error" role="alert">
          {error}
        </span>
      ) : (
        !hasSecret && <p>填写签名密钥后将自动保存 Webhook 设置。</p>
      )}
    </div>
  );
}
