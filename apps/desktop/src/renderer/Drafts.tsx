import { SessionDraftPrompt } from './SessionDraftPrompt';
import type { draftsLoader } from './loaders';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate, useRevalidator } from 'react-router-dom';
import { api, errorText, when } from './model';
import { DraftDiff } from './DraftDiff';
import { SharePreview } from './SharePreview';
import { Button, Empty, Heading, Modal, Refresh } from './ui';
import { useWorkbench } from './workbench';

type Draft = Awaited<ReturnType<typeof api.draft>>;
type Preview = Awaited<ReturnType<typeof api.preview>>;
function Editor({ draft }: { draft: Draft }) {
  const { busy, run, report, save, shares } = useWorkbench();
  const publishing = shares.some((s) => s.file === draft.file && !s.error && !s.result);
  const navigate = useNavigate();
  const location = useLocation();
  const editor = useRef<HTMLTextAreaElement>(null);
  const { revalidate } = useRevalidator();
  const saved = useRef(draft.body);
  const pending = useRef(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [status, setStatus] = useState('');
  const [conflict, setConflict] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const editing = new URLSearchParams(location.search).has('edit') && !draft.readOnly;
  const [diff, setDiff] = useState<Preview['diff'] | null>(null);
  const [diffError, setDiffError] = useState('');
  useEffect(() => {
    if (editing || draft.kind === 'issue') return;
    let current = true;
    void api.draftDiff(draft.file).then(
      (files) => {
        if (current) setDiff(files);
      },
      (error) => {
        if (current) setDiffError(errorText(error));
      },
    );
    return () => {
      current = false;
    };
  }, [draft.file, draft.kind, editing]);
  useEffect(() => {
    if (editing) editor.current?.focus();
  }, [editing]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const field = editor.current;
    if (!field) return Promise.resolve();
    const text = field.value;
    const normalized = text.replace(/\r\n?/g, '\n');
    const write = pending.current
      .catch(() => {})
      .then(async () => {
        if (normalized !== saved.current.replace(/\r\n?/g, '\n')) {
          const body = normalized.replace(/\n/g, saved.current.match(/\r\n|\r|\n/)?.[0] ?? '\n');
          try {
            await api.save(draft.file, body, saved.current);
          } catch (err) {
            setConflict(true);
            setStatus('编辑尚未保存');
            throw err;
          }
          saved.current = body;
          void revalidate();
        }
        setConflict(false);
        if (field.value === text) setStatus('已保存到本机');
      });
    pending.current = write;
    return write;
  }, [draft.file, revalidate]);
  useLayoutEffect(() => {
    save.current = flush;
    return () => {
      save.current = null;
      clearTimeout(timer.current);
    };
  }, [flush, save]);
  useEffect(() => {
    // Vite can request a full reload for HTML edits. Finish outstanding edits first.
    const unload = (e: BeforeUnloadEvent) => {
      if (!editor.current || editor.current.value === saved.current.replace(/\r\n?/g, '\n')) return;
      e.preventDefault();
      e.returnValue = false;
      editor.current.readOnly = true;
      void flush().then(
        () => window.location.reload(),
        (err) => {
          if (editor.current) editor.current.readOnly = false;
          report(errorText(err));
        },
      );
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, [flush, report]);
  return (
    <section className="detail">
      <div className="toolbar flex flex-wrap items-center justify-between">
        <span
          className={conflict ? 'meta warning' : 'meta'}
          id="save-status"
          data-saved={status === '已保存到本机' || undefined}
          role="status"
        >
          {editing ? status || '已保存到本机' : draft.title}
        </span>
        <div className="actions">
          {!draft.readOnly && (
            <Button
              disabled={publishing || busy}
              action={() =>
                run(async () => {
                  await navigate(
                    '/drafts?file=' + encodeURIComponent(draft.file) + (editing ? '' : '&edit=1'),
                    { replace: true },
                  );
                })
              }
            >
              {editing ? '查看差异' : '编辑草稿'}
            </Button>
          )}
          <Button disabled={publishing || busy} action={() => setConfirmDelete(true)}>
            {draft.readOnly ? '放弃改稿' : '删除草稿'}
          </Button>
          <Button
            kind="primary"
            disabled={publishing || busy}
            action={() => run(async () => setPreview(await api.preview(draft.file)))}
          >
            预览分享
          </Button>
        </div>
      </div>
      {!editing &&
        (draft.kind === 'issue' ? (
          <section aria-label="争议依据">
            <pre>{draft.body}</pre>
          </section>
        ) : diffError ? (
          <p role="alert">{diffError}</p>
        ) : diff ? (
          <DraftDiff files={diff} />
        ) : (
          <p role="status">正在读取文件差异…</p>
        ))}
      {editing && (
        <textarea
          ref={editor}
          className="draft-editor"
          aria-label="草稿正文"
          spellCheck={false}
          readOnly={draft.readOnly || busy || publishing}
          defaultValue={saved.current}
          onChange={() => {
            setStatus('正在保存…');
            clearTimeout(timer.current);
            timer.current = setTimeout(() => void flush().catch((err) => report(errorText(err))), 180);
          }}
        />
      )}
      <div id="save-recovery" hidden={!conflict}>
        <p>文件已有其他修改。你可以先把编辑框里的内容复制到剪贴板，再打开最新的文件。</p>
        <Button
          action={() =>
            run(async () => {
              clearTimeout(timer.current);
              await pending.current.catch(() => {});
              await api.copyDraftText(editor.current!.value);
              await navigate(location.pathname + location.search);
              report('你的修改已复制到剪贴板，编辑器已打开最新的文件');
            }, false)
          }
        >
          复制我的修改，再打开最新内容
        </Button>
      </div>
      {confirmDelete && (
        <Modal
          title={draft.readOnly ? '放弃改稿' : '删除草稿'}
          close={() => setConfirmDelete(false)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setConfirmDelete(false)}>
                取消
              </Button>
              <Button
                kind="destructive"
                disabled={publishing}
                pending={busy}
                action={() =>
                  run(async () => {
                    await api.trashDraft(draft.file, saved.current);
                    setConfirmDelete(false);
                    await navigate('/drafts', { replace: true });
                    report(draft.readOnly ? '已放弃改稿' : '已移至系统废纸篓');
                  })
                }
              >
                {draft.readOnly ? '确认放弃' : '确认删除'}
              </Button>
            </>
          }
        >
          <p>
            {draft.readOnly
              ? `放弃「${draft.title}」的待分享改稿？原始材料会保留。`
              : `将「${draft.title}」移到系统废纸篓？如果这是 Skill，整个目录会一起移入。`}
          </p>
        </Modal>
      )}
      {preview && (
        <Modal
          title="确认分享草稿"
          close={() => setPreview(null)}
          preventCancel={busy}
          actions={
            <>
              <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(null)}>
                继续编辑
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await api.startShare(preview.token);
                    setPreview(null);
                  })
                }
              >
                {preview.pr?.kind === 'issue' ? '确认分享并创建 Issue' : '确认分享并提交 PR'}
              </button>
            </>
          }
        >
          {preview.pr && (
            <p>
              {preview.pr?.kind === 'issue' ? 'Issue' : 'PR'} 标题　{preview.pr.title}
              <br />
              目标仓库　{preview.repo} / {preview.projectId}
              <br />
              {preview.pr?.kind === 'issue' ? 'Issue' : 'PR'} 说明　{preview.pr.body}
              <br />
              {preview.pr?.kind === 'issue' ? '讨论位置' : '投稿路径'}　{preview.pr.path}
            </p>
          )}
          {preview.pr?.kind !== 'issue' && <DraftDiff files={preview.diff} />}
          {!preview.changes && (
            <details>
              <summary>查看渲染后的正文</summary>
              <SharePreview {...preview} />
            </details>
          )}
        </Modal>
      )}
    </section>
  );
}
export function Drafts() {
  const loaded = useLoaderData<typeof draftsLoader>();
  const location = useLocation();
  const { busy, go, run, shares, home } = useWorkbench();
  const [filter, setFilter] = useState('');
  const [importing, setImporting] = useState<
    Awaited<ReturnType<typeof api.previewDraftImport>> & (typeof loaded.imports)[number]
  >();
  const latestShare = shares.findLast((s) => s.result);
  const drafts = loaded.drafts.filter((item) => !shares.some((s) => s.file === item.file && s.result));
  const term = filter.trim().toLowerCase();
  const titleMatches = (item: Draft) => (item.title + ' ' + item.id).toLowerCase().includes(term);
  const visibleDrafts = drafts
    .filter((item) => titleMatches(item) || item.body.toLowerCase().includes(term))
    .sort((a, b) => Number(titleMatches(b)) - Number(titleMatches(a)));
  const selected = drafts.find((item) => item.file === loaded.draft?.file);
  const editing = new URLSearchParams(location.search).has('edit');
  const draft = selected && (editing || visibleDrafts.includes(selected)) ? loaded.draft : visibleDrafts[0];
  const navigate = useNavigate();
  const [showPrompt, setShowPrompt] = useState(false);
  return (
    <>
      <Heading title="待分享" desc="先看看这次要分享哪些内容，确认后再提交给团队审阅。">
        <div className="actions">
          <Button kind={draft ? 'secondary' : 'primary'} action={() => setShowPrompt(true)}>
            整理单个会话
          </Button>
          <Button
            disabled={busy}
            action={() =>
              run(async () => {
                const file = await api.createExampleDraft();
                await navigate('/drafts?edit=1&file=' + encodeURIComponent(file));
              })
            }
          >
            新建经验草稿
          </Button>
          <Refresh to={'/drafts' + location.search} />
        </div>
      </Heading>
      {!!loaded.imports.length && (
        <details className="draft-imports">
          <summary>可导入的 Markdown 草稿（{loaded.imports.length}）</summary>
          {loaded.imports.map((choice) => (
            <div className="draft-import-row" key={choice.name}>
              <div>
                <strong>{choice.name}</strong>
              </div>
              <Button
                disabled={busy}
                action={() =>
                  run(async () =>
                    setImporting({
                      ...choice,
                      ...(await api.previewDraftImport(choice.name)),
                    }),
                  )
                }
              >
                预览导入
              </Button>
            </div>
          ))}
        </details>
      )}
      {importing && (
        <Modal
          title="导入草稿"
          close={() => setImporting(undefined)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setImporting(undefined)}>
                取消
              </Button>
              <Button
                kind="primary"
                disabled={busy || importing.conflict}
                action={() =>
                  run(async () => {
                    const file = await api.importDraft(importing.name, importing.hash);
                    setImporting(undefined);
                    await navigate('/drafts?file=' + encodeURIComponent(file));
                  })
                }
              >
                {importing.same ? '打开已有草稿' : '导入当前项目'}
              </Button>
            </>
          }
        >
          <p>
            {importing.name} → {home.team?.repo} / {home.team?.title} / {importing.id}.md
          </p>
          {importing.conflict && <p role="alert">目标已有同名内容。请调整源文件名后再导入。</p>}
          <pre>{importing.body}</pre>
        </Modal>
      )}
      {loaded.warnings.map((w) => (
        <p key={w} role="alert">
          {w}
        </p>
      ))}
      {latestShare?.result && (
        <section className="submission-receipt" aria-label="分享回执">
          <div>
            <strong>
              《{latestShare.title}》已提交 {latestShare.result.kind === 'issue' ? 'Issue' : 'PR'} #
              {latestShare.result.number}
            </strong>
            <p>
              {latestShare.result.kind === 'issue'
                ? '在项目 Issue 查看讨论和授权决定。'
                : '接下来在「我的分享」查看审阅和合并进度。'}
            </p>
          </div>
          <Button
            action={() =>
              latestShare.result!.kind === 'issue'
                ? run(() => api.open(latestShare.result!.url))
                : go('/submissions?item=' + latestShare.result!.number)
            }
          >
            查看分享进度
          </Button>
        </section>
      )}
      {drafts.length ? (
        <div className="split">
          <section className="index" aria-label="草稿列表">
            <input
              type="search"
              aria-label="搜索草稿"
              placeholder="搜索标题、标识或正文"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {!visibleDrafts.length && <p>没有匹配的草稿</p>}
            {visibleDrafts.map((item) => (
              <button
                type="button"
                className="list-button"
                data-act="draft"
                data-value={item.file}
                aria-current={item.file === draft.file}
                key={item.file}
                onClick={() => go('/drafts?file=' + encodeURIComponent(item.file))}
              >
                <strong>{item.title}</strong>
                {term && !titleMatches(item) && (
                  <small>
                    {item.body.slice(
                      Math.max(0, item.body.toLowerCase().indexOf(term) - 15),
                      item.body.toLowerCase().indexOf(term) + term.length + 35,
                    )}
                  </small>
                )}
                <small>
                  {item.id}
                  {item.modifiedAt && ' · ' + when(item.modifiedAt)}
                </small>
              </button>
            ))}
          </section>
          {draft && <Editor key={location.key + draft.file} draft={draft} />}
        </div>
      ) : (
        !latestShare && (
          <Empty
            icon="drafts"
            title="还没有待分享的内容"
            hint="在刚完成任务的 Agent 会话中整理经验。草稿写好后点「刷新」，选中标题即可预览。也可以点「新建经验草稿」自己填写。"
          />
        )
      )}
      {showPrompt && <SessionDraftPrompt close={() => setShowPrompt(false)} />}
    </>
  );
}
