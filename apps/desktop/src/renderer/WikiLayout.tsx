import { useState, useEffect, useRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from './Icon';
import { base } from './model';
import { useWorkbench } from './workbench';
import './ide.css';
import { Heading, Tool, isSearchShortcut, moveSearchFocus, useCompactWindow, useNarrowWindow } from './ui';
import { EditorExplorer, type ExplorerFiles } from './EditorExplorer';
export const fileShortcut = navigator.platform.includes('Mac') ? '⌘ P' : 'Ctrl P';
export function WikiPath({ path, children }: { path: string; children?: ReactNode }) {
  return (
    <div className="ide-crumb">
      <div title={path}>
        {path.split('/').map((s, i) => (
          <span key={i}>
            {i > 0 && <Icon name="right" />}
            {s}
          </span>
        ))}
      </div>
      {children}
    </div>
  );
}
export function WikiLayout({
  title,
  repo,
  projectId,
  tools,
  search,
  tabTools,
  explorer,
  tabs,
  children,
  status,
}: {
  title: string;
  repo: string;
  projectId: string;
  tools: ReactNode;
  search: ExplorerFiles & { value: string; showResults?: boolean; change(value: string): void };
  tabTools: ReactNode;
  explorer?: (dismiss: () => void) => ReactNode;
  tabs?: ReactNode;
  children: ReactNode;
  status: ReactNode;
}) {
  const { reader } = useWorkbench();
  const [explorerWidth, setExplorerWidth] = useState(reader.current.width);
  const narrow = useNarrowWindow();
  const compact = useCompactWindow() || (narrow && !tabs);
  const [wideVisible, setWideVisible] = useState(reader.current.visible || (!compact && !!search.value));
  const [directoryOpen, setDirectoryOpen] = useState(compact && !!search.showResults);
  const exploring = compact ? directoryOpen : wideVisible;
  const project = base(repo) + ' / ' + projectId;
  const directory = useRef<HTMLButtonElement>(null);
  const stage = useRef<HTMLElement>(null);
  function showDirectory() {
    flushSync(() => setDirectoryOpen(true));
    input.current?.focus();
  }
  function closeDirectory() {
    if (!compact) return;
    flushSync(() => setDirectoryOpen(false));
    directory.current?.focus();
  }
  function openFile(path: string) {
    search.select(path);
    if (tabs) search.change('');
    if (compact || document.activeElement === input.current) {
      if (compact) closeDirectory();
      stage.current?.querySelector<HTMLElement>('.knowledge-detail')?.focus({ preventScroll: true });
    }
  }
  function resize(width: number) {
    reader.current.width = Math.round(Math.max(145, Math.min(360, width)));
    setExplorerWidth(reader.current.width);
  }
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (isSearchShortcut(e, 'p')) {
        e.preventDefault();
        flushSync(() => (compact ? setDirectoryOpen(true) : setWideVisible(true)));
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [compact]);

  useEffect(() => {
    reader.current.visible = wideVisible;
  }, [reader, wideVisible]);
  // Creating a file from the directory also opens its editor.
  const editorPath = tabs ? search.active : undefined;
  useEffect(() => {
    if (!compact || editorPath !== undefined) setDirectoryOpen(false);
  }, [compact, editorPath]);
  return (
    <div
      style={!compact && exploring ? { gridTemplateColumns: explorerWidth + 'px minmax(0,1fr)' } : undefined}
      data-reading={!tabs || undefined}
      data-directory={compact && directoryOpen ? (tabs || search.files.length ? 'open' : 'empty') : undefined}
      className={'ide' + (!exploring ? ' explorer-hidden' : '')}
    >
      <Heading
        title={title}
        besideTitle={
          compact && (
            <button
              type="button"
              ref={directory}
              className="link directory-toggle"
              aria-expanded={directoryOpen}
              onClick={directoryOpen ? closeDirectory : showDirectory}
            >
              <Icon name="panel" />
              目录与搜索
            </button>
          )
        }
      >
        <div className="ide-tabtools">
          {!(compact && directoryOpen && tabs) && tabTools}
          {!compact && (
            <Tool
              label={exploring ? '隐藏资源管理器' : '显示资源管理器'}
              icon="tree"
              pressed={exploring}
              action={() => setWideVisible(!exploring)}
            />
          )}
        </div>
      </Heading>
      {exploring && (
        <section
          className="ide-explorer"
          aria-label="资源管理器"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === 'Escape') {
              if (compact) closeDirectory();
              else if (search.value) {
                search.change('');
                input.current?.focus();
              } else return;
              e.preventDefault();
              return;
            }
            moveSearchFocus(e, input.current, '.ide-tree button.file');
          }}
        >
          <div className="ide-section-title">
            <strong title={repo + ' / ' + projectId}>
              {tabs ? (compact ? project : '资源管理器') : search.value.trim() ? '搜索结果' : '项目目录'}
            </strong>
            {tools}
          </div>
          <label className="workbench-search">
            <Icon name="search" />
            <input
              ref={input}
              type="search"
              placeholder={search.snapshotPrefix ? '搜团队知识' : '查找文件'}
              aria-label={search.snapshotPrefix ? '搜索团队知识' : '筛选工作区文件'}
              title={search.snapshotPrefix ? '查找文件、搜索正文或粘贴 Wiki 引用链接' : '查找文件'}
              value={search.value}
              onChange={(e) => search.change(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (!search.value.trim() || e.key !== 'Enter') return;
                e.preventDefault();
                if (search.files.length === 1) {
                  openFile(search.files[0].path);
                } else {
                  e.currentTarget
                    .closest('.ide-explorer')
                    ?.querySelector<HTMLButtonElement>('.ide-tree button.file')
                    ?.focus();
                }
              }}
            />
            <kbd>{fileShortcut}</kbd>
          </label>
          {tabs && !compact && (
            <div className="ide-root">
              <Icon name="folder" />
              <strong title={repo + ' / ' + projectId}>{project}</strong>
            </div>
          )}
          <EditorExplorer
            files={search.files}
            active={search.active}
            filter={search.value.trim()}
            snapshotPrefix={search.snapshotPrefix}
            select={tabs && !compact ? search.select : openFile}
          />
          {explorer?.(closeDirectory)}
          {!compact && (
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
          )}
        </section>
      )}
      <section className="ide-stage" ref={stage}>
        {tabs && <div className="ide-tabs">{tabs}</div>}
        {children}
      </section>
      <footer className="ide-status">{status}</footer>
    </div>
  );
}
