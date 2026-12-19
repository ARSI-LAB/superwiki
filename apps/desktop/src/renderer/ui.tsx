import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import { api, when } from './model';

function mediaQuery(query: string) {
  const media = window.matchMedia(query);
  function subscribe(listener: () => void) {
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }
  return function useMediaQuery() {
    return useSyncExternalStore(subscribe, () => media.matches);
  };
}

export const useNarrowWindow = mediaQuery('(max-width: 900px)');
export const useCompactWindow = mediaQuery('(max-width: 700px)');
export const useWideEditor = mediaQuery('(min-width: 1050px)');

export function isSearchShortcut(event: globalThis.KeyboardEvent, key: 'k' | 'p') {
  return (
    !event.defaultPrevented &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.altKey &&
    !event.shiftKey &&
    (navigator.platform.startsWith('Mac') ? event.metaKey : event.ctrlKey) &&
    event.key.toLowerCase() === key &&
    !document.querySelector('dialog[open], :popover-open')
  );
}

export function moveSearchFocus(
  event: KeyboardEvent<HTMLElement>,
  input: HTMLInputElement | null,
  selector: string,
) {
  if (!input || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const results = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(selector)];
  const items = [input, ...results];
  const index = items.findIndex((node) => node === event.target);
  if (index < 0 || (index === 0 && event.key === 'ArrowUp')) return;
  event.preventDefault();
  items[index + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
}

export function useTabs(count: number, marker?: (node: HTMLElement) => (() => void) | undefined) {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useLayoutEffect(() => {
    const current = tabs.current[active];
    if (current) return marker?.(current);
  }, [active, marker]);

  function tabProps(index: number) {
    return {
      role: 'tab',
      'aria-selected': active === index,
      tabIndex: active === index ? 0 : -1,
      ref: (node: HTMLButtonElement | null) => {
        tabs.current[index] = node;
      },
      onClick: () => setActive(index),
      onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
        let next;
        switch (event.key) {
          case 'ArrowRight':
            next = (index + 1) % count;
            break;
          case 'ArrowLeft':
            next = (index + count - 1) % count;
            break;
          case 'Home':
            next = 0;
            break;
          case 'End':
            next = count - 1;
            break;
          default:
            return;
        }
        event.preventDefault();
        setActive(next);
        tabs.current[next]?.focus();
      },
    };
  }

  return { active, tabProps };
}

export function TriggerModes<T extends string>({
  label,
  value,
  choices,
  disabled,
  describedBy,
  change,
}: {
  describedBy?: string;
  label: string;
  value: T;
  choices: readonly (readonly [T, string])[];
  disabled: boolean;
  change(value: T): void;
}) {
  const groupName = useId();
  return (
    <fieldset className="assistant-modes" disabled={disabled} aria-describedby={describedBy}>
      <legend>{label}</legend>
      <div>
        {choices.map(([mode, title]) => (
          <label key={mode}>
            <input type="radio" name={groupName} checked={mode === value} onChange={() => change(mode)} />
            <span>{title}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CompactTime({ value }: { value: string }) {
  const date = new Date(value);
  const day = new Date();
  const localDay = (d: Date) => d.toDateString();
  const today = localDay(day);
  day.setDate(day.getDate() - 1);
  const label =
    localDay(date) === today
      ? '今天'
      : localDay(date) === localDay(day)
        ? '昨天'
        : date.toLocaleDateString('zh-CN');
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  return (
    <time dateTime={value} title={when(value)}>
      {label} {clock}
    </time>
  );
}

export function Heading({
  title,
  desc,
  count,
  besideTitle,
  children,
}: {
  title: ReactNode;
  desc?: string;
  count?: number;
  besideTitle?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className="heading">
      <div>
        <h1 tabIndex={-1}>{title}</h1>
        {count !== undefined && <span className="heading-count">{count}</span>}
        {besideTitle}
        {desc && <p className="heading-description">{desc}</p>}
      </div>
      {children}
    </header>
  );
}
export function Empty({
  title,
  hint,
  icon,
  children,
}: {
  title: string;
  hint: string;
  icon: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <span className="empty-symbol">
        <Icon name={icon} />
      </span>
      <h2>{title}</h2>
      <p>{hint}</p>
      {children && <div className="empty-actions actions">{children}</div>}
    </div>
  );
}
export function Status({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'warning' | 'danger';
}) {
  return (
    <span className="status" data-tone={tone}>
      {children}
    </span>
  );
}
export function CopyPrompt({
  text,
  kind = 'primary',
  label = '复制提示词',
  copiedLabel = '已复制提示词',
  describedBy,
  disabled = false,
  iconOnly = false,
}: {
  text: string;
  disabled?: boolean;
  kind?: 'primary' | 'secondary';
  label?: string;
  copiedLabel?: string;
  describedBy?: string;
  iconOnly?: boolean;
}) {
  const { run } = useWorkbench();
  const [copied, setCopied] = useState(false);
  const status = copied ? copiedLabel : label;
  function copy() {
    return run(async () => {
      await api.copyDraftText(text);
      setCopied(true);
    }, false);
  }
  if (iconOnly)
    return (
      <button
        type="button"
        className="copy-prompt-icon"
        title={status}
        aria-label={status}
        aria-describedby={describedBy}
        disabled={disabled}
        onClick={copy}
      >
        <Icon name={copied ? 'check' : 'copy'} />
      </button>
    );
  return (
    <Button kind={kind} describedBy={describedBy} disabled={disabled} action={copy}>
      <span className="copy-prompt-label" data-copied={copied || undefined}>
        <span aria-live="polite">{status}</span>
        <span aria-hidden="true">{copied ? label : copiedLabel}</span>
      </span>
    </Button>
  );
}
export function Button({
  children,
  action,
  icon,
  label,
  kind = 'secondary',
  value,
  disabled,
  describedBy,
  pending,
  pendingLabel,
  type = 'button',
  form,
}: {
  icon?: string;
  label?: string;
  kind?: string;
  value?: string;
  disabled?: boolean;
  describedBy?: string;
} & (
  { type?: 'button'; form?: never; action: () => void } | { type: 'submit'; form?: string; action?: never }
) &
  (
    | { pending: boolean; pendingLabel?: string; children: string }
    | { pending?: undefined; pendingLabel?: never; children: ReactNode }
  )) {
  return (
    <button
      type={type}
      form={form}
      className={kind}
      aria-label={label}
      title={label}
      disabled={disabled || pending}
      aria-busy={pending || undefined}
      onClick={action}
      data-value={value}
      aria-describedby={describedBy}
    >
      {pending !== undefined ? (
        <span className="async-button-content">
          <span className="async-button-face">
            {pending ? <span className="share-spinner" aria-hidden="true" /> : icon && <Icon name={icon} />}
            {pending && pendingLabel ? pendingLabel : children}
          </span>
          <span
            className="async-button-measure"
            aria-hidden="true"
            data-icon={!pending || !!icon || undefined}
            data-label={pending ? children : (pendingLabel ?? children)}
          />
        </span>
      ) : (
        <>
          {icon && <Icon name={icon} />}
          {children}
        </>
      )}
    </button>
  );
}
export function External({ url, children, kind }: { url: string; children: ReactNode; kind?: string }) {
  const { run } = useWorkbench();
  return (
    <Button value={url} action={() => run(() => api.open(url))} icon="external" kind={kind}>
      {children}
    </Button>
  );
}
export function Tool({
  label,
  icon,
  action,
  pressed,
  disabled,
  pending,
}: {
  label: string;
  icon: string;
  action: () => void;
  pressed?: boolean;
  disabled?: boolean;
  pending?: boolean;
}) {
  return (
    <button
      type="button"
      className="ide-tool"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      aria-busy={pending}
      disabled={disabled || pending}
      onClick={action}
    >
      {pending ? <span className="share-spinner" aria-hidden="true" /> : <Icon name={icon} />}
    </button>
  );
}

export function SyncKnowledgeButton({
  afterSync,
  toolbar = false,
  label = '刷新知识',
}: {
  afterSync(): void | Promise<void>;
  toolbar?: boolean;
  label?: string;
}) {
  const { run, report } = useWorkbench();
  const [syncing, setSyncing] = useState(false);
  const sync = () =>
    run(async () => {
      setSyncing(true);
      try {
        const snapshot = await api.sync();
        await afterSync();
        report(snapshot.stale ? '使用上次成功同步的版本' : '团队知识已刷新');
      } finally {
        setSyncing(false);
      }
    });
  return toolbar ? (
    <Tool label={syncing ? '正在更新团队知识…' : label} icon="refresh" pending={syncing} action={sync} />
  ) : (
    <Button
      icon="refresh"
      pendingLabel="正在更新团队知识…"
      pending={syncing}
      disabled={syncing}
      action={sync}
    >
      {label}
    </Button>
  );
}

export function Refresh({ to, compact }: { to: string; compact?: boolean }) {
  const { go } = useWorkbench();
  return (
    <Button
      action={() => go(to)}
      icon="refresh"
      kind={compact ? 'link' : undefined}
      label={compact ? '刷新' : undefined}
    >
      {!compact && '刷新'}
    </Button>
  );
}
// The real dialog must release focus immediately. Keep only a non-interactive
// visual copy for the fade, without duplicate IDs or an extra modal in the top layer.
function dismissDialog(node: HTMLDialogElement) {
  if (!node.open || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    node.close();
    return;
  }
  const overlay = document.createElement('div');
  overlay.className = 'modal-exit';
  overlay.inert = true;
  overlay.setAttribute('aria-hidden', 'true');
  const copy = node.querySelector('.modal')!.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[id]').forEach((item) => item.removeAttribute('id'));
  overlay.append(copy);
  const { top, left, width, height } = node.getBoundingClientRect();
  const opacity = getComputedStyle(node).opacity;
  Object.assign(copy.style, {
    opacity,
    top: top + 'px',
    left: left + 'px',
    width: width + 'px',
    height: height + 'px',
  });
  document.body.append(overlay);
  copy.querySelector('.modal-body')!.scrollTop = node.querySelector('.modal-body')!.scrollTop;
  node.close();
  const remove = () => overlay.remove();
  const [fade] = overlay.getAnimations();
  // Keep the target connected until the browser dispatches animation events,
  // even when the entire fade fits inside a single slow frame.
  if (fade) {
    fade.onfinish = remove;
    fade.oncancel = remove;
  } else remove();
}

export function Modal({
  title,
  children,
  actions,
  close,
  preventCancel,
  focusBody,
  container = document.body,
}: {
  title: string;
  children: ReactNode;
  actions: ReactNode;
  close(): void;
  preventCancel?: boolean;
  focusBody?: boolean;
  container?: HTMLElement;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const errorMessage = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const { error } = useWorkbench();
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node) return;
    const trigger = document.activeElement;
    const bounds =
      trigger instanceof HTMLElement && trigger !== document.body ? trigger.getBoundingClientRect() : null;
    // A rapid reopen supersedes the outgoing visual, including its form labels.
    document.querySelectorAll('.modal-exit').forEach((overlay) => overlay.remove());
    node.showModal();
    if (bounds && window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
      const box = node.getBoundingClientRect();
      const x = Math.max(0, Math.min(box.width, bounds.left + bounds.width / 2 - box.left));
      const y = Math.max(0, Math.min(box.height, bounds.top + bounds.height / 2 - box.top));
      node.style.setProperty('--dialog-origin', x + 'px ' + y + 'px');
    }
    return () => dismissDialog(node);
  }, []);
  useLayoutEffect(() => {
    // Disabling a pending action can leave focus on the document body.
    if (error && document.activeElement === document.body) errorMessage.current?.focus();
  }, [error]);
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby={headingId}
      onClose={(event) => {
        if (event.currentTarget.isConnected && !event.currentTarget.open) close();
      }}
      onCancel={(event) => {
        // Let React remove the dialog before the launcher can reopen it.
        // Native Escape otherwise hides it before the queued close event updates state.
        event.preventDefault();
        if (!preventCancel) close();
      }}
    >
      <div className="modal">
        <h2 id={headingId}>{title}</h2>
        <div className="modal-body" tabIndex={focusBody ? 0 : undefined}>
          {children}
        </div>
        <footer className="modal-footer">
          {error && (
            <div ref={errorMessage} className="message error" role="alert" tabIndex={-1}>
              {error}
            </div>
          )}
          <div className="actions end">{actions}</div>
        </footer>
      </div>
    </dialog>,
    container,
  );
}
