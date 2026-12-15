import { SessionDraftPrompt } from './SessionDraftPrompt';
import type { draftsLoader } from './loaders';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate, useRevalidator } from 'react-router-dom';
import { api, errorText, pendingDrafts, when } from './model';
import { Icon } from './Icon';
import { DraftDiff } from './DraftDiff';
import { MarkdownArticle } from './SharePreview';
import { Button, Empty, Heading, Modal, Refresh } from './ui';
import { useWorkbench } from './workbench';

const draftTime = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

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
  const skill = !draft.readOnly && !draft.file.toLowerCase().endsWith('.md');
  const [attachmentHash, setAttachmentHash] = useState(draft.attachmentHash);
  const [readingPath, setReadingPath] = useState('');
  const [diffError, setDiffError] = useState('');
  useEffect(() => {
    if (editing || draft.kind === 'issue') return;
    let current = true;
    // Search can select a list row without going through draftsLoader.
    // Capture its attachments when opening it, never at deletion time.
    const readFiles = async () => {
      if (skill && !draft.attachmentHash) {
        const detail = await api.draft(draft.file);
        if (current) setAttachmentHash(detail.attachmentHash);
      }
      return api.draftDiff(draft.file);
    };
    void readFiles().then(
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
  }, [draft.file, draft.kind, draft.attachmentHash, editing, skill]);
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
    <section className="detail draft-detail" aria-label="草稿详情">
      <div className="draft-toolbar flex flex-wrap items-center justify-between">
        <div className="draft-identity">
          <h2 title={draft.title}>{draft.title}</h2>
          <span
            className={conflict ? 'meta warning' : 'meta'}
            id="save-status"
            data-saved={status === '已保存到本机' || undefined}
            role="status"
          >
            {editing ? status || '已保存到本机' : draft.id}
          </span>
        </div>
        <div className="actions">
          {!draft.readOnly && (
            <Button
              icon={editing ? 'git' : 'rename'}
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
              {editing ? '预览正文' : '编辑草稿'}
            </Button>
          )}
          <Button
            icon="trash"
            kind="link draft-discard"
            disabled={publishing || busy || (skill && !attachmentHash)}
            action={() => setConfirmDelete(true)}
          >
            {draft.readOnly ? '放弃改稿' : '删除草稿'}
          </Button>
          <Button
            icon="reviews"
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
            <MarkdownArticle body={draft.body} label="讨论内容" />
          </section>
        ) : diffError ? (
          <p role="alert">{diffError}</p>
        ) : diff ? (
          <DraftDiff files={diff} onSelect={setReadingPath} />
        ) : (
          <p role="status">正在读取草稿…</p>
        ))}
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
                    await api.trashDraft(draft.file, saved.current, attachmentHash);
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
          <div className="draft-confirm">
            <header>
              <span className="meta">
                <Icon name="git" />
                {preview.repo} / {preview.projectId}
                {preview.diff.length > 1 &&
                  preview.pr?.kind !== 'issue' &&
                  ` · 共提交 ${preview.diff.length} 个文件`}
              </span>
              {preview.pr?.kind === 'issue' && <h3>{preview.pr.title}</h3>}
            </header>
            {preview.pr?.kind === 'issue' ? (
              <section className="draft-issue">
                <h4>Issue 说明</h4>
                <MarkdownArticle body={preview.pr.body} label="Issue 正文" />
              </section>
            ) : (
              <DraftDiff files={preview.diff} pr={preview.pr} initialPath={readingPath} />
            )}
          </div>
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
  const search = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState<
    Awaited<ReturnType<typeof api.previewDraftImport>> & (typeof loaded.imports)[number]
  >();
  const latestShare = shares.findLast((s) => s.result);
  const drafts = pendingDrafts(loaded.drafts, shares);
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
      <Heading title="待分享" desc="核对草稿内容，预览后再提交给团队审阅。">
        <div className="actions">
          <Button
            icon="conversation"
            kind={draft ? 'secondary' : 'primary'}
            action={() => setShowPrompt(true)}
          >
            整理单个会话
          </Button>
          <Button
            icon="plus"
            disabled={busy}
            action={() =>
              run(async () => {
                const file = await api.createExampleDraft();
                setFilter('');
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
                    setFilter('');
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
          <MarkdownArticle body={importing.body} label="导入预览" />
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
        <div className="draft-workspace">
          <section className="draft-index" aria-label="草稿列表">
            <div className="draft-search">
              <div className="draft-count">
                <strong>草稿</strong>
                <span role="status">
                  {term ? `${visibleDrafts.length} / ${drafts.length}` : drafts.length}
                </span>
              </div>
              <div className="draft-query">
                <Icon name="search" />
                <input
                  ref={search}
                  type="search"
                  aria-label="搜索草稿"
                  placeholder="标题、标识或正文"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </div>
            </div>
            <div className="draft-results">
              {!visibleDrafts.length && (
                <div className="draft-no-results">
                  <p role="status">没有匹配的草稿</p>
                  <Button
                    action={() => {
                      setFilter('');
                      search.current?.focus();
                    }}
                  >
                    清空搜索
                  </Button>
                </div>
              )}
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
                  <small className="draft-meta">
                    <span>
                      {item.kind === 'issue'
                        ? '团队讨论'
                        : item.readOnly
                          ? '改稿'
                          : !item.file.endsWith('.md')
                            ? 'Skill'
                            : '经验'}
                    </span>
                    {item.modifiedAt && (
                      <time dateTime={item.modifiedAt} title={when(item.modifiedAt)}>
                        {draftTime.format(new Date(item.modifiedAt))}
                      </time>
                    )}
                  </small>
                  <strong title={item.title}>{item.title}</strong>
                  {term && !titleMatches(item) && (
                    <small>
                      {item.body.slice(
                        Math.max(0, item.body.toLowerCase().indexOf(term) - 15),
                        item.body.toLowerCase().indexOf(term) + term.length + 35,
                      )}
                    </small>
                  )}
                  <small className="draft-id" title={item.id}>
                    {item.id}
                  </small>
                </button>
              ))}
            </div>
          </section>
          {draft ? (
            <Editor key={location.key + draft.file} draft={draft} />
          ) : (
            <div className="draft-placeholder">
              <Icon name="search" />
              <span>换个关键词，或清空搜索查看全部草稿</span>
            </div>
          )}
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
