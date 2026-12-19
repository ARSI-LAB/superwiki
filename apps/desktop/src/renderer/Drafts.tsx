import { DraftPreview, type Preview } from './DraftPreview';
import { SessionDraftPrompt } from './SessionDraftPrompt';
import type { draftsLoader } from './loaders';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate, useRevalidator } from 'react-router-dom';
import { api, errorText, pendingDrafts } from './model';
import { Icon } from './Icon';
import { DraftDiff } from './DraftDiff';
import { MarkdownArticle } from './SharePreview';
import { Button, CompactTime, Empty, Heading, Modal, moveSearchFocus, Refresh } from './ui';
import { useWorkbench } from './workbench';

type Draft = Awaited<ReturnType<typeof api.draft>>;
function Editor({ draft, count }: { draft: Draft; count: number }) {
  const { busy, run, report, save, shares, go } = useWorkbench();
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
  const more = useRef<HTMLDivElement>(null);
  const discard = (
    <Button
      icon="trash"
      kind="link draft-discard"
      disabled={publishing || busy || (skill && !attachmentHash)}
      action={() => {
        more.current?.hidePopover();
        setConfirmDelete(true);
      }}
    >
      {draft.readOnly ? '放弃改稿' : '删除草稿'}
    </Button>
  );
  return (
    <section className="detail draft-detail" aria-label="草稿详情">
      <div className="draft-toolbar flex flex-wrap items-center justify-between">
        <h1 className="sr-only">待分享</h1>
        <Button
          kind="link draft-back"
          icon="back"
          disabled={busy}
          action={() => go('/drafts?list=1&file=' + encodeURIComponent(draft.file))}
        >
          草稿列表（{count}）
        </Button>
        <div
          className="draft-identity"
          data-titled={(!skill && draft.body.trimStart().startsWith('# ' + draft.title)) || undefined}
        >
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
              label={editing ? undefined : '编辑草稿'}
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
              {editing ? '预览正文' : '编辑'}
            </Button>
          )}
          <button
            type="button"
            className="link draft-more"
            popoverTarget="draft-options"
            aria-label="更多"
            title="更多草稿操作"
          >
            <Icon name="more" />
          </button>
          <div popover="auto" ref={more} id="draft-options">
            {discard}
          </div>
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
      <DraftPreview preview={preview} close={() => setPreview(null)} readingPath={readingPath} />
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
  const params = new URLSearchParams(location.search);
  const editing = params.has('edit');
  const listOpen = params.has('list') && !editing;
  const workspace = useRef<HTMLDivElement>(null);
  const wasListing = useRef(true);
  useLayoutEffect(() => {
    if (busy) return;
    if (listOpen) search.current?.focus();
    else if (!editing && wasListing.current)
      workspace.current?.querySelector<HTMLButtonElement>('.draft-back')?.focus();
    wasListing.current = listOpen;
  }, [listOpen, busy, editing]);
  const draft = selected && (editing || visibleDrafts.includes(selected)) ? loaded.draft : visibleDrafts[0];
  const navigate = useNavigate();
  const [showPrompt, setShowPrompt] = useState(false);
  const hasDrafts = drafts.length > 0;
  const tools = (
    <div className={hasDrafts ? 'draft-tools' : 'actions'}>
      <Button
        icon="conversation"
        label={hasDrafts ? '整理单个会话' : undefined}
        kind={hasDrafts ? 'link' : 'primary'}
        action={() => setShowPrompt(true)}
      >
        {hasDrafts ? '整理会话' : '整理单个会话'}
      </Button>
      <Button
        icon="plus"
        label={hasDrafts ? '新建经验草稿' : undefined}
        kind={hasDrafts ? 'link' : 'secondary'}
        disabled={busy}
        action={() =>
          run(async () => {
            const file = await api.createExampleDraft();
            setFilter('');
            await navigate('/drafts?edit=1&file=' + encodeURIComponent(file));
          })
        }
      >
        {hasDrafts ? '新建' : '新建经验草稿'}
      </Button>
      <Refresh to={'/drafts' + location.search} compact={hasDrafts} />
    </div>
  );
  return (
    <>
      {!hasDrafts && (
        <Heading title="待分享" desc="核对草稿内容，预览后再提交给团队审阅。">
          {tools}
        </Heading>
      )}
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
      {hasDrafts ? (
        <div ref={workspace} className="draft-workspace" data-list={listOpen || !draft}>
          <section
            className="draft-index"
            aria-label="草稿列表"
            onKeyDown={(event) => moveSearchFocus(event, search.current, '.draft-results .list-button')}
          >
            <Heading
              title="待分享"
              besideTitle={
                <span className="draft-count">
                  <span role="status">
                    {term ? `${visibleDrafts.length} / ${drafts.length}` : drafts.length}
                  </span>
                </span>
              }
            />
            <div className="draft-search">
              {tools}
              <label className="workbench-search draft-query">
                <Icon name="search" />
                <input
                  ref={search}
                  type="search"
                  aria-label="搜索草稿"
                  placeholder="标题、标识或正文"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
              </label>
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
                  title={item.title + ' · ' + item.id}
                  aria-current={item.file === draft.file}
                  key={item.file}
                  onClick={() => go('/drafts?file=' + encodeURIComponent(item.file))}
                >
                  <strong title={item.title}>{item.title}</strong>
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
                    {item.modifiedAt && <CompactTime value={item.modifiedAt} />}
                  </small>
                  {term && !titleMatches(item) && (
                    <small>
                      {item.body.slice(
                        Math.max(0, item.body.toLowerCase().indexOf(term) - 15),
                        item.body.toLowerCase().indexOf(term) + term.length + 35,
                      )}
                    </small>
                  )}
                  {term && item.id.toLowerCase().includes(term) && <small>{item.id}</small>}
                </button>
              ))}
            </div>
          </section>
          {draft ? (
            <Editor key={location.key + draft.file} draft={draft} count={drafts.length} />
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
            hint="在 Agent 会话中整理经验后，点「刷新」预览草稿。也可以直接新建经验草稿。"
          />
        )
      )}
      {showPrompt && <SessionDraftPrompt close={() => setShowPrompt(false)} />}
    </>
  );
}
