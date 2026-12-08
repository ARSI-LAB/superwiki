import { useCallback, useEffect, useState } from 'react';
import { Button, CopyPrompt, Modal } from './ui';
import { useWorkbench } from './workbench';

export function SessionDraftPrompt({ close }: { close(): void }) {
  const { home, summary, summarize, go } = useWorkbench();
  const api = window.superwiki;
  const [rows, setRows] = useState<Awaited<ReturnType<typeof api.recentSessions>> | null>(null);
  const [history, setHistory] = useState(true);
  const [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true);
  const summarizing = !!summary?.pending;
  const [limit, setLimit] = useState(50);
  const [message, setMessage] = useState('');
  const openList = useCallback(
    async (count = 50) => {
      setLoading(true);
      setMessage('');
      try {
        setRows(await api.recentSessions(count));
        setLimit(count);
      } catch (error) {
        setMessage('无法读取会话列表。' + (error as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [api],
  );
  useEffect(() => {
    void openList();
  }, [openList]);
  const prompt = `请使用 superwiki Skill 整理当前会话中属于项目 ${home.project!.dir} 的经验。运行 superwiki project status --json 取得本次绑定的 draftDir。仅在有实际验证的结果时，将适用条件、做法和验证依据写入 draftDir 下的 Markdown 草稿。省略敏感信息；已有同主题草稿时保留我的编辑。告诉我标题和本地路径，方便我在「待分享」刷新后预览。`;
  return (
    <Modal
      title="整理单个会话"
      close={close}
      actions={
        <>
          <Button action={close}>关闭</Button>
          {!history && <CopyPrompt text={prompt} />}
          {history && !!rows?.length && (
            <Button
              kind="primary"
              action={() => summarize(selected)}
              disabled={!selected}
              pending={summarizing}
              pendingLabel="正在整理…"
            >
              整理为草稿
            </Button>
          )}
        </>
      }
    >
      <div className="session-draft-content">
        <div className="filters" role="group" aria-label="整理方式">
          <button type="button" aria-pressed={history} onClick={() => setHistory(true)}>
            从对话记录整理
          </button>
          <button type="button" aria-pressed={!history} onClick={() => setHistory(false)}>
            在 Agent 中整理
          </button>
        </div>
        {!history ? (
          <>
            <p>复制提示词，粘贴到刚完成任务的 Agent 会话中发送。</p>
            <textarea className="member-prompt" aria-label="总结会话提示词" readOnly value={prompt} />
          </>
        ) : (
          <>
            {rows === null ? (
              loading ? (
                <p role="status">正在读取会话…</p>
              ) : (
                <Button action={() => openList()}>重新读取会话</Button>
              )
            ) : rows.length ? (
              <fieldset className="session-picker" disabled={summarizing}>
                <legend>选择本项目的一段 Codex 对话</legend>
                <div className="session-options">
                  {rows.map((row) => (
                    <label key={row.id} className="session-option">
                      <input
                        type="radio"
                        name="draft-session"
                        value={row.id}
                        checked={selected === row.id}
                        onChange={() => setSelected(row.id)}
                      />
                      <span title={row.title}>{row.title}</span>
                      <time>
                        {new Date(row.updated).toLocaleString(undefined, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </time>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : (
              <p>当前项目没有可选的 Codex 会话。</p>
            )}
            {rows && rows.length >= limit && (
              <Button pending={loading} action={() => openList(limit + 50)}>
                {`已显示最近 ${limit} 条，加载更早会话`}
              </Button>
            )}
            {summary && <p role="status">{summary.message}</p>}
            {summary?.targets.map((t) => (
              <Button
                key={t.file}
                action={() => {
                  close();
                  go('/drafts?file=' + encodeURIComponent(t.file));
                }}
              >
                {t.label}
              </Button>
            ))}
            {message && <p role="status">{message}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
