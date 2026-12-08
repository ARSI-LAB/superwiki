import { useState } from 'react';
import type { AgentEditProposal } from '../shared';
import { api } from './model';
import { SharePreview } from './SharePreview';
import { Button, External, Modal } from './ui';
import { useWorkbench } from './workbench';

const copy = {
  share: { message: '我整理好了分享草稿。', title: '确认分享草稿' },
  format: { message: '我准备好了知识库格式规范的修改。', title: '确认修改知识库格式' },
  question: { message: '我起草了要向团队核实的问题。', title: '确认团队提问' },
};

export function AgentEdit({ proposal }: { proposal: AgentEditProposal }) {
  const { busy, run, chat } = useWorkbench();
  const [open, setOpen] = useState(false);
  const url = chat.published[proposal.token];
  const publication = proposal.action === 'question' ? 'Issue' : 'PR';
  if (url) return <External url={url}>查看已提交的 {publication}</External>;

  return (
    <>
      <p className="chat-answer">{copy[proposal.action].message}</p>
      <Button disabled={busy} action={() => run(async () => setOpen(true))}>
        预览并提交 {publication}
      </Button>
      {open && (
        <Modal
          title={copy[proposal.action].title}
          close={() => setOpen(false)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setOpen(false)}>
                返回对话
              </Button>
              <Button
                kind="primary"
                pending={busy}
                pendingLabel="正在提交…"
                action={() =>
                  run(async () => {
                    const result = await api.publishAgentEdit(proposal.token);
                    chat.recordPublication(proposal.token, result.url);
                    setOpen(false);
                  })
                }
              >
                {'确认提交 ' + publication}
              </Button>
            </>
          }
        >
          {proposal.action === 'share' ? (
            <SharePreview repo={proposal.repo} projectId={proposal.projectId} body={proposal.content} />
          ) : (
            <>
              <p>
                目标项目　
                <strong>
                  {proposal.repo} / {proposal.projectId}
                </strong>
              </p>
              {proposal.path && (
                <p>
                  修改文件　<code>{proposal.path}</code>
                </p>
              )}
              <pre className="preview-body" data-testid="agent-edit-preview">
                {proposal.content}
              </pre>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
