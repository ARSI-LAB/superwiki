import { WikiDiff } from './WikiDiff';
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLoaderData, useNavigate, type LoaderFunctionArgs } from 'react-router-dom';
import { api, base } from './model';
import { markdown } from './markdown';
import { Button, Modal, Tool, useCompactWindow, useWideEditor } from './ui';
import { useWorkbench } from './workbench';
import { fileShortcut, WikiLayout, WikiPath } from './WikiLayout';
import { Icon } from './Icon';
import { keepCurrentVisible, useSelectionMarker } from './useSelectionMarker';
import { FileGlyph } from './EditorExplorer';
import { useWikiWorkspace, type FileAction } from './useWikiWorkspace';

const CodePane = lazy(() => import('./CodePane'));
export async function editorLoader({ request }: LoaderFunctionArgs) {
  const workspace = await api.wikiEditor();
  const requested = new URL(request.url).searchParams.get('file') ?? workspace.projectId + '/PROJECT.md';
  const path = workspace.files.some((f) => f.path === requested) ? requested : '';
  const file = path ? await api.wikiFile(workspace.revision, path) : null;
  return { workspace, path, text: file?.text ?? null };
}

function EditorOutline({ body, jump }: { body: string | null; jump(line: number): void }) {
  const compact = useCompactWindow();
  const [openOutline, setOpenOutline] = useState(!compact);
  const headings = useMemo(() => {
    if (!body) return [];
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
  }, [body]);
  if (!headings.length) return null;
  return (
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
              <button onClick={() => jump(h.line)} title={h.title}>
                <span>H{h.level}</span>
                <strong className="ide-name">{h.title}</strong>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function WikiEditor() {
  const editor = useWikiWorkspace(useLoaderData<typeof editorLoader>());
  const { workspace, file, tabs, review } = editor;
  const { path, body } = file;
  const { run, busy, report, go, error, reader } = useWorkbench();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const wide = useWideEditor();
  const [panes, setPanes] = useState(reader.current.preview);
  const mode = wide ? 'wide' : 'narrow';
  const preview = panes?.[mode] ?? wide;
  function setPreview(show: boolean) {
    reader.current.preview = { ...panes, [mode]: show };
    setPanes(reader.current.preview);
  }
  const [action, setAction] = useState<FileAction | null>(null);
  const [destination, setDestination] = useState('');
  const [title, setTitle] = useState('');
  const [submitFromFork, setSubmitFromFork] = useState(false);
  const [forkRepo, setForkRepo] = useState('');
  const pushRepo = submitFromFork ? forkRepo.trim() : workspace.repo;
  const tabStrip = useRef<HTMLDivElement>(null);
  const selectedTab = useSelectionMarker('horizontal');
  useLayoutEffect(() => keepCurrentVisible(tabStrip.current, '.current'), []);
  useLayoutEffect(() => {
    tabStrip.current?.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [path, review, tabs]);

  const [position, setPosition] = useState([1, 1]);
  const jump = useRef<((line: number) => void) | null>(null);
  const isMarkdown = /\.md$/i.test(path);
  const rendered = useMemo(
    () => (preview && body && isMarkdown ? markdown(body) : ''),
    [preview, body, isMarkdown],
  );
  const saveFile = () => run(async () => report('已保存到本地工作区'));
  function copyAndLeave() {
    if (body === null) return;
    run(async () => {
      await api.copyDraftText(body);
      await navigate('/knowledge');
      report('已复制未保存的内容。重新打开编辑器后可对照最新版本粘贴。');
    }, false);
  }
  function fileAction(kind: FileAction) {
    run(async () => {
      editor.closeReview();
      setDestination(kind === 'new' ? workspace.projectId + '/' : path);
      setAction(kind);
    });
  }
  function applyFileAction() {
    if (!action) return;
    run(async () => {
      await editor.changeFile(action, destination);
      setFilter('');
      setAction(null);
    });
  }
  const showReview = () => run(editor.showReview);
  const language = isMarkdown ? 'Markdown' : path.split('.').at(-1)?.toUpperCase();
  const files = useMemo(() => {
    const term = filter.trim().toLowerCase();
    return term ? workspace.files.filter((f) => f.path.toLowerCase().includes(term)) : workspace.files;
  }, [filter, workspace.files]);
  const openFile = (p: string) => run(() => editor.open(p));
  const duplicateName = (p: string) => tabs.some((other) => other !== p && base(other) === base(p));
  return (
    <>
      <WikiLayout
        title="编辑知识库"
        repo={workspace.repo}
        projectId={workspace.projectId}
        tools={<Tool label="新建文件" icon="addFile" action={() => fileAction('new')} />}
        search={{ files, active: path, value: filter, change: setFilter, select: openFile }}
        explorer={(dismiss) => (
          <>
            <EditorOutline
              body={isMarkdown && !review ? body : null}
              jump={(line) => {
                dismiss();
                if (!wide && preview) {
                  setPreview(false);
                  requestAnimationFrame(() => jump.current?.(line));
                } else jump.current?.(line);
              }}
            />
            <button
              className={'ide-scm' + (review ? ' selected' : '')}
              aria-label="查看改动"
              disabled={busy}
              onClick={() => {
                dismiss();
                showReview();
              }}
            >
              <Icon name="git" />
              查看改动<span>{workspace.changes}</span>
            </button>
          </>
        )}
        tabs={
          <div ref={tabStrip} className="ide-tabscroll" aria-label="已打开的文件">
            {tabs.map((p) => (
              <div
                className={'ide-tab' + (!review && p === path ? ' current' : '')}
                key={p}
                ref={!review && p === path ? selectedTab : undefined}
              >
                <button
                  title={p}
                  aria-current={!review && p === path ? 'page' : undefined}
                  onClick={() => openFile(p)}
                >
                  <FileGlyph path={p} />
                  <span className="ide-tab-name">{base(p)}</span>
                  {duplicateName(p) && <small>{p.slice(0, p.lastIndexOf('/'))}</small>}
                </button>
                <Tool label={'关闭 ' + p} icon="close" action={() => run(() => editor.close(p))} />
              </div>
            ))}
            {review && (
              <div className="ide-tab current" ref={selectedTab}>
                <span>
                  <Icon name="git" />
                  工作区改动
                </span>
                <Tool label="关闭改动视图" icon="close" action={editor.closeReview} />
              </div>
            )}
          </div>
        }
        tabTools={
          <>
            <span className="collapsed-review">
              <Tool label="查看改动" icon="git" action={showReview} disabled={busy} />
            </span>
            {path && isMarkdown && !review && (
              <Tool
                label="预览 Markdown"
                icon="split"
                pressed={preview}
                action={() => setPreview(!preview)}
              />
            )}
            <Tool label="返回正式知识" icon="book" action={() => go('/knowledge')} />
          </>
        }
        status={
          <>
            <span title={'基准提交 ' + workspace.base}>
              <Icon name="git" />
              {workspace.base.slice(0, 8)}
            </span>
            {file.status === 'failed' ? (
              <>
                <span role="alert">保存失败</span>
                <button disabled={busy} onClick={copyAndLeave}>
                  复制我的修改并退出编辑
                </button>
              </>
            ) : (
              <span className="ide-save-status">
                {file.status === 'saving' ? (
                  <span className="share-spinner" aria-hidden="true" />
                ) : (
                  <Icon name="check" />
                )}
                {file.status === 'saving' ? '正在保存…' : '已保存到本地'}
              </span>
            )}
            {workspace.receipt && (
              <button onClick={() => run(() => api.open(workspace.receipt!.url))}>
                在 GitHub 查看 PR <Icon name="external" />
              </button>
            )}
            <div />
            {path && !review && (
              <>
                <span>
                  行 {position[0]}，列 {position[1]}
                </span>
                <span>{language}</span>
              </>
            )}
          </>
        }
      >
        {review ? (
          <div className="ide-review">
            <div className="ide-crumb">
              <Icon name="git" />
              查看改动 <Icon name="right" /> 工作区改动
            </div>
            <div className="ide-review-body">
              <h2>工作区改动</h2>
              <p className="meta">
                {workspace.repo} · {workspace.changes} 个文件
              </p>
              {review.patch ? (
                <>
                  <WikiDiff patch={review.patch} />
                  <form
                    className="ide-pr"
                    onSubmit={(e) => {
                      e.preventDefault();
                      run(async () => {
                        const receipt = await editor.publish(title, pushRepo);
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
                <p>当前没有待提交的改动。</p>
              )}
            </div>
          </div>
        ) : path ? (
          <>
            <WikiPath path={path}>
              <div className="ide-commands">
                <Tool label="保存" icon="save" action={saveFile} />
                <Tool label="移动或重命名" icon="rename" action={() => fileAction('move')} />
                <Tool label="删除文件" icon="trash" action={() => fileAction('remove')} />
              </div>
            </WikiPath>
            {body === null ? (
              <p className="ide-empty">此条目不支持文本预览，可移动或删除。</p>
            ) : (
              <div className={'ide-panes' + (preview && isMarkdown ? ' split-preview' : '')}>
                <Suspense fallback={<p className="ide-empty">正在打开编辑器…</p>}>
                  <CodePane
                    path={path}
                    body={body}
                    buffers={editor.buffers}
                    readOnly={busy}
                    jump={jump}
                    change={file.change}
                    cursor={(line, column) => setPosition([line, column])}
                    save={saveFile}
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
                          run(() => editor.open(decodeURIComponent(url.pathname.slice(1))));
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
            <p>从资源管理器选择文件，或按 {fileShortcut} 查找。</p>
            <Button action={() => fileAction('new')}>新建文件</Button>
          </div>
        )}
      </WikiLayout>
      {action && (
        <Modal
          title={{ new: '新建文件', move: '移动或重命名', remove: '删除文件' }[action]}
          close={() => setAction(null)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setAction(null)}>
                取消
              </Button>
              <Button
                kind={action === 'remove' ? 'destructive' : 'primary'}
                action={applyFileAction}
                pending={busy}
                pendingLabel={action === 'remove' ? '正在删除…' : '正在保存…'}
              >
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
              <input
                autoFocus
                readOnly={busy}
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
              />
            </label>
          )}
        </Modal>
      )}
    </>
  );
}
