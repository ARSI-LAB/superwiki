import { useId, useState, type FormEvent } from 'react';
import { useRevalidator } from 'react-router-dom';
import { Icon } from './Icon';
import './ask-team.css';
import { api } from './model';
import { Button, External, Modal } from './ui';
import { useWorkbench } from './workbench';

export function AskTeam({
  checked = '',
  question = '',
  kind,
  icon,
  onSubmitted,
}: {
  checked?: string;
  question?: string;
  kind?: string;
  icon?: string;
  onSubmitted?(): void;
}) {
  const { home, run, busy, go } = useWorkbench();
  const { revalidate } = useRevalidator();
  const [open, setOpen] = useState(false);
  const [receipt, setReceipt] = useState<{ url: string; title: string }>();
  const projectScope = [
    'question',
    home.team?.repo,
    home.team?.projectId,
    home.project?.dir,
    home.project?.memberLogin,
  ];
  const defaultKey = JSON.stringify([...projectScope, question, checked]);
  const [activeKey, setActiveKey] = useState(defaultKey);
  const storageKey = open ? activeKey : defaultKey;
  const prefix = JSON.stringify(projectScope).slice(0, -1) + ',';
  const otherDrafts = open
    ? Object.keys(sessionStorage).filter(
        (key) => key !== storageKey && (key.startsWith(prefix) || key === JSON.stringify(projectScope)),
      )
    : [];
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null') as {
    title: string;
    body: string;
  } | null;
  const issueUrl = receipt?.url;
  const formId = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    for (const field of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
      if (!field.value.trim()) {
        field.setCustomValidity('请填写这项内容。');
        field.reportValidity();
        return;
      }
    }
    const data = new FormData(form);
    const draft = { title: String(data.get('title')).trim(), body: String(data.get('body')) };
    run(async () => {
      const url = await api.createBounty(draft);
      sessionStorage.removeItem(storageKey);
      setReceipt({ url, title: draft.title });
      if (onSubmitted) onSubmitted();
      else void revalidate();
    });
  }

  return (
    <>
      <Button
        kind={kind}
        icon={icon}
        action={() =>
          run(async () => {
            setReceipt(undefined);
            setActiveKey(defaultKey);
            setOpen(true);
          })
        }
      >
        向团队提问
      </Button>
      {open && (
        <Modal
          title={issueUrl ? '问题已提交' : '向团队提问'}
          close={() => setOpen(false)}
          preventCancel={busy}
          actions={
            issueUrl ? (
              <>
                <Button action={() => setOpen(false)}>关闭</Button>
                <External url={issueUrl}>在 GitHub 中查看 Issue</External>
                <Button
                  kind="primary"
                  action={() => {
                    setOpen(false);
                    go('/bounties?filter=authored&item=' + issueUrl.split('/').at(-1));
                  }}
                >
                  在团队问答中查看
                </Button>
              </>
            ) : (
              <>
                <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>
                  取消
                </button>
                <Button
                  type="submit"
                  form={formId}
                  kind="primary"
                  disabled={busy}
                  pending={busy}
                  pendingLabel="正在提交…"
                >
                  提交团队问题
                </Button>
              </>
            )
          }
        >
          {receipt ? (
            <div className="ask-team-receipt" role="status">
              <span className="ask-team-destination">
                <Icon name="check" />
                {home.team?.repo} #{receipt.url.split('/').at(-1)}
              </span>
              <h3>{receipt.title}</h3>
              <p>
                在「团队问答 → 我发起的」查看分派和回复。开启团队跟进后，Curator
                会核对回复并关闭已解决的问题。
              </p>
            </div>
          ) : (
            <form
              key={storageKey}
              className="ask-team-form"
              id={formId}
              onSubmit={submit}
              onInput={(event) => {
                const data = new FormData(event.currentTarget);
                sessionStorage.setItem(
                  storageKey,
                  JSON.stringify({ title: data.get('title'), body: data.get('body') }),
                );
                const field = event.target;
                if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
                  field.setCustomValidity('');
              }}
            >
              {storageKey !== defaultKey && (
                <Button disabled={busy} action={() => setActiveKey(defaultKey)}>
                  返回本次提问
                </Button>
              )}
              {otherDrafts.length > 0 && (
                <label>
                  继续其他未提交的问题
                  <select value="" disabled={busy} onChange={(event) => setActiveKey(event.target.value)}>
                    <option value="" disabled>
                      选择已保留的草稿
                    </option>
                    {otherDrafts.map((key) => (
                      <option key={key} value={key}>
                        {JSON.parse(sessionStorage.getItem(key)!).title || '无标题草稿'}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="ask-team-destination">
                <Icon name="git" />
                提交到{' '}
                <strong>
                  {home.team?.repo} / {home.team?.title}
                </strong>
              </div>
              <label>
                问题标题
                <input
                  name="title"
                  readOnly={busy}
                  defaultValue={saved?.title ?? question.split('\n', 1)[0].slice(0, 247)}
                  required
                  maxLength={247}
                  placeholder="用一句话概括想请同事解决的问题"
                />
              </label>
              <label>
                问题正文
                <textarea
                  name="body"
                  readOnly={busy}
                  defaultValue={saved?.body ?? [question, checked].filter(Boolean).join('\n\n')}
                  required
                  rows={7}
                  ref={(field) => {
                    field?.toggleAttribute('autofocus', Boolean(question.trim()));
                  }}
                  placeholder="写下你想问的事，支持 Markdown"
                />
              </label>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
