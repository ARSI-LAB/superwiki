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
  onSubmitted,
  initiallyOpen = false,
}: {
  initiallyOpen?: boolean;
  checked?: string;
  question?: string;
  kind?: string;
  onSubmitted?(): void;
}) {
  const { home, run, busy, go } = useWorkbench();
  const { revalidate } = useRevalidator();
  const [open, setOpen] = useState(initiallyOpen);
  const [receipt, setReceipt] = useState<{ url: string; title: string }>();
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
      setReceipt({ url, title: draft.title });
      if (onSubmitted) onSubmitted();
      else void revalidate();
    });
  }

  return (
    <>
      <Button
        kind={kind}
        action={() =>
          run(async () => {
            setReceipt(undefined);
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
                  跟踪这个问题
                </Button>
              </>
            ) : (
              <>
                <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>
                  取消
                </button>
                <button type="submit" form={formId} className="primary" disabled={busy}>
                  {busy ? '正在提交…' : '提交团队问题'}
                </button>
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
                在「团队问答 →
                我发起的」查看分派和回复。所有当前负责人在本次分派后回复，团队助手就会关闭问题。
              </p>
            </div>
          ) : (
            <form
              className="ask-team-form"
              id={formId}
              onSubmit={submit}
              onInput={(event) => {
                const field = event.target;
                if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
                  field.setCustomValidity('');
              }}
            >
              <div className="ask-team-destination">
                <Icon name="git" />
                提交到 <strong>{home.team?.repo}</strong>
              </div>
              <label>
                问题标题
                <input
                  name="title"
                  defaultValue={question.slice(0, 247)}
                  required
                  maxLength={247}
                  placeholder="用一句话概括想请同事解决的问题"
                />
              </label>
              <label>
                问题正文
                <textarea
                  name="body"
                  defaultValue={[question, checked].filter(Boolean).join('\n\n')}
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
