import { useCallback, useEffect, useRef, useState } from 'react';
import { errorText } from './model';
import { Button, CopyPrompt, Modal } from './ui';
import { useSelectionMarker } from './useSelectionMarker';
import { useWorkbench } from './workbench';

type SessionPage = Awaited<ReturnType<typeof window.superwiki.recentSessions>>;

function mergePage(previous: SessionPage | null, result: SessionPage): SessionPage {
  if (!previous || previous.id !== result.id) return result;
  const ids = new Set(previous.rows.map((row) => row.id));
  return { ...result, rows: [...previous.rows, ...result.rows.filter((row) => !ids.has(row.id))] };
}

const methods = [
  ['history', '自动检测历史对话'],
  ['file', '选择对话文件'],
  ['agent', '发给原 Agent 整理'],
] as const;

function SessionLoading({ children }: { children: string }) {
  return (
    <div className="session-loading" role="status">
      <span className="share-spinner" aria-hidden="true" />
      {children}
    </div>
  );
}

export function SessionDraftPrompt({ close }: { close(): void }) {
  const { home, summary, summarize, go } = useWorkbench();
  const api = window.superwiki;
  const [page, setPage] = useState<SessionPage | null>(null);
  const marker = useSelectionMarker('horizontal');
  const [method, setMethod] = useState<(typeof methods)[number][0]>('history');
  const more = useRef<HTMLDivElement>(null);
  const requesting = useRef(false);
  const [selected, setSelected] = useState('');
  const [file, setFile] = useState<Awaited<ReturnType<typeof api.chooseSessionFile>>>(null);
  const [choosingFile, setChoosingFile] = useState(false);
  const [fileError, setFileError] = useState('');
  const [loading, setLoading] = useState(true);
  const summarizing = !!summary?.pending;
  const [listError, setListError] = useState('');
  const openList = useCallback(
    async (id?: string) => {
      if (requesting.current) return;
      requesting.current = true;
      setLoading(true);
      setListError('');
      try {
        const result = await api.recentSessions(id);
        setPage((previous) => mergePage(previous, result));
      } catch (error) {
        setListError('无法读取会话列表。' + errorText(error));
      } finally {
        requesting.current = false;
        setLoading(false);
      }
    },
    [api],
  );
  useEffect(() => {
    void openList();
  }, [openList]);
  async function chooseFile() {
    setFileError('');
    setChoosingFile(true);
    try {
      const picked = await api.chooseSessionFile();
      if (picked) {
        setFile(picked);
      }
    } catch (error) {
      setFileError('无法选择会话文件。' + errorText(error));
    } finally {
      setChoosingFile(false);
    }
  }
  const rows = page?.rows;
  const listId = page?.id;
  const hasMore = !!page?.hasMore;
  useEffect(() => {
    const target = more.current;
    if (method !== 'history' || !target || !listId || !hasMore || loading || listError) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        void openList(listId);
      },
      { root: target.parentElement, rootMargin: '0px 0px 48px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [method, listId, hasMore, loading, listError, openList, page]);
  const source =
    method === 'file'
      ? file && { fileToken: file.token }
      : rows?.some((row) => row.id === selected)
        ? { id: selected }
        : null;
  const prompt = `请使用 superwiki Skill 整理当前会话中属于项目 ${home.project!.dir} 的经验。运行 superwiki project status --json 取得本次绑定的 draftDir。仅在有实际验证的结果时，将适用条件、做法和验证依据写入 draftDir 下的 Markdown 草稿。省略敏感信息；已有同主题草稿时保留我的编辑。告诉我标题和本地路径，方便我在「待分享」刷新后预览。`;
  return (
    <Modal
      title="整理单个会话"
      close={close}
      actions={
        <>
          <Button action={close}>关闭</Button>
          {method === 'agent' && <CopyPrompt text={prompt} />}
          {(method === 'file' || (method === 'history' && !!rows?.length)) && (
            <Button
              kind="primary"
              action={() => {
                if (source) summarize(source);
              }}
              disabled={!source || choosingFile}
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
          {methods.map(([id, title]) => (
            <button
              key={id}
              ref={method === id ? marker : undefined}
              type="button"
              aria-pressed={method === id}
              onClick={() => setMethod(id)}
            >
              {title}
            </button>
          ))}
        </div>
        {method === 'agent' && (
          <textarea className="member-prompt" aria-label="总结会话提示词" readOnly value={prompt} />
        )}
        {method === 'file' && (
          <>
            <Button
              action={chooseFile}
              pending={choosingFile}
              pendingLabel="正在选择…"
              disabled={summarizing}
            >
              {file ? '更换文件…' : '选择文件…'}
            </Button>
            {file && <p role="status">已选择文件：{file.name}</p>}
            {fileError && (
              <p className="session-error" role="status">
                {fileError}
              </p>
            )}
          </>
        )}
        {method === 'history' && (
          <>
            {rows?.length ? (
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
                      <time dateTime={row.updated}>
                        {new Date(row.updated).toLocaleString(undefined, {
                          dateStyle: 'short',
                          timeStyle: 'short',
                        })}
                      </time>
                    </label>
                  ))}
                  {hasMore && <div ref={more} />}
                </div>
                {listError ? (
                  <div className="session-loading">
                    <span className="session-error" role="status">
                      {listError}
                    </span>
                    <Button action={() => openList(listId)}>重试</Button>
                  </div>
                ) : loading ? (
                  <SessionLoading>正在加载更早会话…</SessionLoading>
                ) : null}
              </fieldset>
            ) : loading ? (
              <SessionLoading>正在读取会话…</SessionLoading>
            ) : listError ? (
              <>
                <p className="session-error" role="status">
                  {listError}
                </p>
                <Button action={() => openList()}>重新读取会话</Button>
              </>
            ) : (
              <p>当前项目没有可选的 Codex 记录。如果你有会话文件，可切换到「选择对话文件」。</p>
            )}
          </>
        )}
        {method !== 'agent' && (
          <>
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
          </>
        )}
      </div>
    </Modal>
  );
}
