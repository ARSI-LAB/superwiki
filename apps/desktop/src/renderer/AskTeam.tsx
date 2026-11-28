import { useId, useState, type FormEvent } from 'react';
import { useRevalidator } from 'react-router-dom';
import { api } from './model';
import { Button, External, Modal } from './ui';
import { useWorkbench } from './workbench';

export function AskTeam({ checked = '', kind, onSubmitted, initiallyOpen = false }: {
  initiallyOpen?: boolean;
  checked?: string;
  kind?: string;
  onSubmitted?(): void;
}) {
  const { home, run, busy, go } = useWorkbench();
  const { revalidate } = useRevalidator();
  const [open, setOpen] = useState(initiallyOpen);
  const [issueUrl, setIssueUrl] = useState('');
  const formId = useId();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? '');
    run(async () => {
      setIssueUrl(await api.createBounty({
        title: field('title'), question: field('question'), checked: field('checked'), evidence: field('evidence'),
      }));
      if (onSubmitted) onSubmitted();
      else void revalidate();
    });
  }

  return (
    <>
      <Button kind={kind} action={() => run(async () => { setIssueUrl(''); setOpen(true); })}>向团队提问</Button>
      {open && (
        <Modal
          title={issueUrl ? '问题已提交' : '向团队提问'}
          close={() => setOpen(false)}
          preventCancel={busy}
          actions={issueUrl ? (
            <>
              <Button action={() => setOpen(false)}>关闭</Button>
              <External url={issueUrl}>打开团队问题</External>
              <Button kind="primary" action={() => {
                setOpen(false);
                go('/bounties?filter=authored&item=' + issueUrl.split('/').at(-1));
              }}>跟踪这个问题</Button>
            </>
          ) : (
            <>
              <button type="button" className="secondary" disabled={busy} onClick={() => setOpen(false)}>取消</button>
              <button type="submit" form={formId} className="primary" disabled={busy}>提交团队问题</button>
            </>
          )}
        >
          {issueUrl ? (
            <p>已在 {home.team?.repo} 创建团队问题 #{issueUrl.split('/').at(-1)}。可以在「我发起的」查看回复，验证通过后到 GitHub 原讨论关闭问题。</p>
          ) : (
            <form id={formId} onSubmit={submit}>
              <p className="meta">提交到 {home.team?.repo}</p>
              <label>问题标题<input name="title" required maxLength={247} /></label>
              <label>需要解决的问题<textarea name="question" required rows={3} /></label>
              <label>已查阅的知识<textarea name="checked" required rows={2} defaultValue={checked} placeholder="写下看过的 Wiki 条目、讨论或搜索词" /></label>
              <label>需要的验证依据<textarea name="evidence" required rows={2} placeholder="例如，能复现结果的命令和输出" /></label>
            </form>
          )}
        </Modal>
      )}
    </>
  );
}
