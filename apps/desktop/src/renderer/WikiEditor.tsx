import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLoaderData, type LoaderFunctionArgs } from 'react-router-dom';
import { api, base, errorText } from './model';
import { markdown } from './markdown';
import { Button, Modal } from './ui';
import { useWorkbench } from './workbench';

import { flushSync } from 'react-dom';
import { Icon } from './Icon';
import { useSelectionMarker } from './useSelectionMarker';
import { EditorExplorer, FileGlyph } from './EditorExplorer';
import type { BufferState } from './CodePane';
import './ide.css';
const CodePane = lazy(() => import('./CodePane'));
function Tool({
  label,
  icon,
  action,
  pressed,
  disabled,
}: {
  label: string;
  icon: string;
  action: () => void;
  pressed?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className="ide-tool"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={action}
    >
      <Icon name={icon} />
    </button>
  );
}

export async function editorLoader({ request }: LoaderFunctionArgs) {
  const workspace = await api.wikiEditor();
  const requested = new URL(request.url).searchParams.get('file') ?? workspace.projectId + '/PROJECT.md';
  const path = workspace.files.some((f) => f.path === requested) ? requested : '';
  const file = path ? await api.wikiFile(workspace.revision, path) : null;
  return { workspace, path, text: file?.text ?? null };
}

export function WikiEditor() {
  const initial = useLoaderData<typeof editorLoader>();
  const { run, save, busy, report, go, error } = useWorkbench();
  const session = useRef(initial.workspace);
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [path, setPath] = useState(initial.path);
  const [body, setBody] = useState(initial.text);
  const saved = useRef(initial.text);
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState(() => window.innerWidth >= 1050);
  const [action, setAction] = useState<'new' | 'move' | 'remove' | 'review' | null>(null);
  const [destination, setDestination] = useState('');
  const [title, setTitle] = useState('');
  const [submitFromFork, setSubmitFromFork] = useState(false);
  const [forkRepo, setForkRepo] = useState('');
  const pushRepo = submitFromFork ? forkRepo.trim() : workspace.repo;
  const [diff, setDiff] = useState('');
  const [reviewRevision, setReviewRevision] = useState('');
  const [tabs, setTabs] = useState(initial.path ? [initial.path] : []);
  const [explorerWidth, setExplorerWidth] = useState(() =>
    Math.max(170, Math.min(245, window.innerWidth * 0.18)),
  );
  const resize = (width: number) => setExplorerWidth(Math.round(Math.max(145, Math.min(360, width))));
  const tabStrip = useRef<HTMLDivElement>(null);
  const selectedTab = useSelectionMarker('horizontal');
  useLayoutEffect(() => {
    tabStrip.current?.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [path, action, tabs]);
  const [exploring, setExploring] = useState(true);
  const [position, setPosition] = useState([1, 1]);
  const [openOutline, setOpenOutline] = useState(true);
  const search = useRef<HTMLInputElement>(null);
  const jump = useRef<((line: number) => void) | null>(null);
  const [buffers] = useState(() => new Map<string, BufferState>());
  useEffect(
    () => () => {
      for (const b of buffers.values()) b.model.dispose();
      buffers.clear();
    },
    [buffers],
  );
  useEffect(() => {
    for (const [p, b] of buffers)
      if (!tabs.includes(p)) {
        b.model.dispose();
        buffers.delete(p);
      }
  }, [tabs, buffers]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'p' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        flushSync(() => setExploring(true));
        search.current?.focus();
        search.current?.select();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  const headings = useMemo(() => {
    if (!path.toLowerCase().endsWith('.md') || !body) return [];
    let fence = '';
    return body.split(/\r\n?|\n/).flatMap((line, i) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (marker.startsWith(fence)) fence = '';
        return [];
      }
      const m = !fence && /^(#{1,6})\s+(.+)/.exec(line);
      return m ? [{ line: i + 1, title: m[2], level: m[1].length }] : [];
    });
  }, [path, body]);
  const rendered = useMemo(
    () => (preview && body && path.toLowerCase().endsWith('.md') ? markdown(body) : ''),
    [preview, body, path],
  );
  const pendingSave = useRef(Promise.resolve());
  const update = useCallback((w: typeof workspace) => {
    session.current = w;
    setWorkspace(w);
  }, []);
  const display = (p: string, text: string | null) => {
    setPath(p);
    saved.current = text;
    setBody(text);
    if (p) setTabs((old) => (old.includes(p) ? old : [...old, p]));
    setAction(null);
  };
  useLayoutEffect(() => {
    const flush = () => {
      const pending = pendingSave.current
        .catch(() => {})
        .then(async () => {
          if (!path || body === null || saved.current === body) return;
          update(await api.changeWikiFile(session.current.revision, { kind: 'save', path, text: body }));
          saved.current = body;
        });
      pendingSave.current = pending;
      return pending;
    };
    save.current = flush;
    const timer =
      body !== saved.current
        ? setTimeout(() => void flush().catch((err) => report(errorText(err))), 450)
        : undefined;
    return () => {
      clearTimeout(timer);
      if (save.current === flush) save.current = null;
    };
  }, [body, path, save, report, update]);
  async function select(p: string) {
    const result = await api.wikiFile(session.current.revision, p);
    display(p, result.text);
  }
  function fileAction(kind: 'new' | 'move' | 'remove') {
    run(async () => {
      setDestination(kind === 'new' ? workspace.projectId + '/' : path);
      setAction(kind);
    });
  }
  function applyFileAction() {
    run(async () => {
      const revision = session.current.revision;
      if (action === 'new') {
        if (session.current.files.some((f) => f.path === destination)) throw Error('目标文件已经存在。');
        update(await api.changeWikiFile(revision, { kind: 'save', path: destination, text: '' }));
        display(destination, '');
      } else if (action === 'move') {
        update(await api.changeWikiFile(revision, { kind: 'move', path, destination }));
        setTabs((old) => old.map((p) => (p === path ? destination : p)));
        display(destination, saved.current);
      } else if (action === 'remove') {
        update(await api.changeWikiFile(revision, { kind: 'remove', path }));
        setTabs((old) => old.filter((p) => p !== path));
        display('', null);
      }
      setFilter('');
      setAction(null);
    });
  }
  function review() {
    run(async () => {
      const revision = session.current.revision;
      setDiff(await api.wikiDiff(revision));
      setReviewRevision(revision);
      setAction('review');
    });
  }
  function closeTab(p: string) {
    run(async () => {
      const remaining = tabs.filter((tab) => tab !== p);
      if (path === p) {
        const next = remaining[Math.min(tabs.indexOf(p), remaining.length - 1)];
        if (next) await select(next);
        else display('', null);
      }
      setTabs(remaining);
    });
  }
  const reviewOpen = action === 'review';
  const isMarkdown = /\.md$/i.test(path);
  const language = isMarkdown ? 'Markdown' : path.split('.').at(-1)?.toUpperCase();
  const shortcut = navigator.platform.includes('Mac') ? '⌘ P' : 'Ctrl P';
  const duplicateName = (p: string) => tabs.some((other) => other !== p && base(other) === base(p));
  return (
    <div
      style={exploring ? { gridTemplateColumns: explorerWidth + 'px minmax(0,1fr)' } : undefined}
      className={'ide' + (!exploring ? ' explorer-hidden' : '')}
    >
      <h1 className="sr-only" tabIndex={-1}>
        编辑知识库
      </h1>
      {exploring && (
        <section className="ide-explorer" aria-label="资源管理器">
          <div className="ide-section-title">
            <strong>资源管理器</strong>
            <Tool label="新建文件" icon="addFile" action={() => fileAction('new')} />
          </div>
          <label className="workbench-search">
            <Icon name="search" />
            <input
              ref={search}
              aria-label="筛选工作区文件"
              placeholder="查找文件"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setFilter('');
                  e.currentTarget.blur();
                }
                if (e.key === 'Enter' && filter) {
                  const f = workspace.files.find((f) =>
                    f.path.toLowerCase().includes(filter.trim().toLowerCase()),
                  );
                  if (f) {
                    run(() => select(f.path));
                    setFilter('');
                    e.currentTarget.blur();
                  }
                }
              }}
            />
            <kbd>{shortcut}</kbd>
          </label>
          <div className="ide-root">
            <Icon name="folder" />
            <strong>{base(workspace.repo)}</strong>
          </div>
          <EditorExplorer
            files={workspace.files}
            active={path}
            filter={filter}
            select={(p) => run(() => select(p))}
          />
          {headings.length > 0 && !reviewOpen && (
            <div className="ide-outline">
              <button aria-expanded={openOutline} onClick={() => setOpenOutline(!openOutline)}>
                <i className={openOutline ? 'expanded' : ''}>
                  <Icon name="right" />
                </i>
                大纲
              </button>
              {openOutline && (
                <ul>
                  {headings.map((h) => (
                    <li key={h.line}>
                      <button onClick={() => jump.current?.(h.line)}>
                        <span>H{h.level}</span>
                        {h.title}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <button
            className={'ide-scm' + (reviewOpen ? ' selected' : '')}
            aria-label="查看改动"
            disabled={busy}
            onClick={review}
          >
            <Icon name="git" />
            源代码管理<span>{workspace.changes}</span>
          </button>
          <div
            className="ide-resize"
            role="separator"
            aria-label="调整资源管理器宽度"
            aria-orientation="vertical"
            aria-valuenow={explorerWidth}
            aria-valuemin={145}
            aria-valuemax={360}
            tabIndex={0}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              e.preventDefault();
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId))
                resize(e.clientX - e.currentTarget.parentElement!.getBoundingClientRect().left);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                e.preventDefault();
                resize(explorerWidth + (e.key === 'ArrowLeft' ? -12 : 12));
              }
            }}
          />
        </section>
      )}
      <section className="ide-stage">
        <div className="ide-tabs">
          <Tool
            label={exploring ? '隐藏资源管理器' : '显示资源管理器'}
            icon="panel"
            action={() => setExploring(!exploring)}
          />
          <div ref={tabStrip} className="ide-tabscroll" aria-label="已打开的文件">
            {tabs.map((p) => (
              <div
                className={'ide-tab' + (!reviewOpen && p === path ? ' current' : '')}
                key={p}
                ref={!reviewOpen && p === path ? selectedTab : undefined}
              >
                <button
                  title={p}
                  aria-current={!reviewOpen && p === path ? 'page' : undefined}
                  onClick={() => run(() => select(p))}
                >
                  <FileGlyph path={p} />
                  {base(p)}
                  {duplicateName(p) && <small>{p.slice(0, p.lastIndexOf('/'))}</small>}
                </button>
                <Tool label={'关闭 ' + p} icon="close" action={() => closeTab(p)} />
              </div>
            ))}
            {reviewOpen && (
              <div className="ide-tab current" ref={selectedTab}>
                <span>
                  <Icon name="git" />
                  工作区改动
                </span>
                <Tool label="关闭改动视图" icon="close" action={() => setAction(null)} />
              </div>
            )}
          </div>
          <div className="ide-tabtools">
            {!exploring && <Tool label="查看改动" icon="git" action={review} disabled={busy} />}
            {path && isMarkdown && !reviewOpen && (
              <Tool
                label="预览 Markdown"
                icon="split"
                pressed={preview}
                action={() => setPreview(!preview)}
              />
            )}
            <Tool label="返回正式知识" icon="book" action={() => go('/knowledge')} />
          </div>
        </div>
        {reviewOpen ? (
          <div className="ide-review">
            <div className="ide-crumb">
              <Icon name="git" />
              源代码管理 <Icon name="right" /> 工作区改动
            </div>
            <div className="ide-review-body">
              <h2>工作区改动</h2>
              <p className="meta">
                {workspace.repo} · {workspace.changes} 个文件
              </p>
              {diff ? (
                <>
                  <pre className="wiki-diff">
                    {diff.split('\n').map((line, i) => (
                      <span
                        key={i}
                        className={
                          line.startsWith('diff --git')
                            ? 'file-head'
                            : line.startsWith('@@')
                              ? 'hunk'
                              : line.startsWith('+')
                                ? 'added'
                                : line.startsWith('-')
                                  ? 'removed'
                                  : ''
                        }
                      >
                        {line + '\n'}
                      </span>
                    ))}
                  </pre>
                  <form
                    className="ide-pr"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(async () => {
                        const receipt = await api.publishWikiEdit(reviewRevision, title, pushRepo);
                        update(await api.wikiEditor());
                        setTabs([]);
                        display('', null);
                        setTitle('');
                        setSubmitFromFork(false);
                        setForkRepo('');
                        report('普通 PR 已创建：' + receipt.url);
                      });
                    }}
                  >
                    <label>
                      PR 标题
                      <input value={title} onChange={(e) => setTitle(e.target.value)} />
                    </label>
                    <label className="checkbox-choice">
                      <input
                        type="checkbox"
                        checked={submitFromFork}
                        onChange={(e) => setSubmitFromFork(e.target.checked)}
                      />
                      从 fork 提交
                    </label>
                    {submitFromFork ? (
                      <label>
                        Fork 仓库
                        <input
                          placeholder="用户名/仓库名"
                          value={forkRepo}
                          onChange={(e) => setForkRepo(e.target.value)}
                          required
                        />
                      </label>
                    ) : null}
                    <button className="primary" disabled={busy || !title.trim() || !pushRepo}>
                      推送并创建 PR
                    </button>
                  </form>
                  {error && (
                    <p role="alert" className="error">
                      {error}
                    </p>
                  )}
                </>
              ) : (
                <p>工作区与基准版本一致。</p>
              )}
            </div>
          </div>
        ) : path ? (
          <>
            <div className="ide-crumb">
              <div>
                {path.split('/').map((s, i) => (
                  <span key={i}>
                    {i > 0 && <Icon name="right" />}
                    {s}
                  </span>
                ))}
              </div>
              <div className="ide-commands">
                <Tool label="保存" icon="save" action={() => run(async () => report('已保存到本地工作区'))} />
                <Tool label="移动或重命名" icon="rename" action={() => fileAction('move')} />
                <Tool label="删除文件" icon="trash" action={() => fileAction('remove')} />
              </div>
            </div>
            {body === null ? (
              <p className="ide-empty">此条目不支持文本预览，可移动或删除。</p>
            ) : (
              <div className={'ide-panes' + (preview && isMarkdown ? ' split-preview' : '')}>
                <Suspense fallback={<p className="ide-empty">正在打开编辑器…</p>}>
                  <CodePane
                    path={path}
                    body={body}
                    buffers={buffers}
                    readOnly={busy}
                    jump={jump}
                    change={setBody}
                    cursor={(line, column) => setPosition([line, column])}
                    save={() => run(async () => report('已保存到本地工作区'))}
                  />
                </Suspense>
                {preview && isMarkdown && (
                  <section className="ide-preview" aria-label="Markdown 预览">
                    <div className="ide-previewbar">
                      <span>
                        <Icon name="book" />
                        Markdown 预览
                      </span>
                      <Tool label="关闭预览" icon="close" action={() => setPreview(false)} />
                    </div>
                    <div
                      className="markdown ide-prose"
                      onClick={(e) => {
                        const link = (e.target as Element).closest('a');
                        if (!link) return;
                        e.preventDefault();
                        const href = link.getAttribute('href') ?? '';
                        if (href.startsWith('https://github.com/')) {
                          run(() => api.open(href));
                          return;
                        }
                        const url = URL.parse(
                          href,
                          'https://wiki.invalid/' + path.split('/').map(encodeURIComponent).join('/'),
                        );
                        if (url?.origin === 'https://wiki.invalid')
                          run(() => select(decodeURIComponent(url.pathname.slice(1))));
                      }}
                      dangerouslySetInnerHTML={{ __html: rendered }}
                    />
                  </section>
                )}
              </div>
            )}
          </>
        ) : (
          <div className="ide-empty">
            <Icon name="book" />
            <h2>打开知识文件</h2>
            <p>从资源管理器选择文件，或按 {shortcut} 查找。</p>
            <Button action={() => fileAction('new')}>新建文件</Button>
          </div>
        )}
      </section>
      <footer className="ide-status">
        <span title={'基准提交 ' + workspace.base}>
          <Icon name="git" />
          {workspace.base.slice(0, 8)}
        </span>
        <span className="ide-save-status">
          <Icon name="check" />
          {body !== saved.current ? '正在保存…' : '已保存到本地'}
        </span>
        {workspace.receipt && (
          <button onClick={() => run(() => api.open(workspace.receipt!.url))}>在 GitHub 查看 PR</button>
        )}
        <div />
        {path && !reviewOpen && (
          <>
            <span>
              行 {position[0]}，列 {position[1]}
            </span>
            <span>{language}</span>
          </>
        )}
      </footer>
      {action && action !== 'review' && (
        <Modal
          title={{ new: '新建文件', move: '移动或重命名', remove: '删除文件' }[action]}
          close={() => setAction(null)}
          actions={
            <>
              <Button action={() => setAction(null)}>取消</Button>
              <Button kind={action === 'remove' ? 'destructive' : 'primary'} action={applyFileAction}>
                {action === 'remove' ? '确认删除' : '保存文件路径'}
              </Button>
            </>
          }
        >
          {action === 'remove' ? (
            <p>从工作区删除 {path}？此改动会列入 PR 差异。</p>
          ) : (
            <label>
              仓库相对路径
              <input autoFocus value={destination} onChange={(e) => setDestination(e.target.value)} />
            </label>
          )}
        </Modal>
      )}
    </div>
  );
}
