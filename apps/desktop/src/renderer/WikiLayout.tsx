import { useState, useEffect, useRef, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from './Icon';
import { base } from './model';
import { useWorkbench } from './workbench';
import './ide.css';
import { Tool } from './ui';
import { EditorExplorer, type ExplorerFiles } from './EditorExplorer';
export const fileShortcut = navigator.platform.includes('Mac') ? '⌘ P' : 'Ctrl P';
export function WikiPath({ path, children }: { path: string; children?: ReactNode }) {
  return (
    <div className="ide-crumb">
      <div>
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
  search: ExplorerFiles & { value: string; change(value: string): void; open(path: string): void };
  tabTools: ReactNode;
  explorer?: ReactNode;
  tabs: ReactNode;
  children: ReactNode;
  status: ReactNode;
}) {
  const { reader } = useWorkbench();
  const [explorerWidth, setExplorerWidth] = useState(reader.current.width);
  const [exploring, setExploringState] = useState(reader.current.visible);
  function resize(width: number) {
    reader.current.width = Math.round(Math.max(145, Math.min(360, width)));
    setExplorerWidth(reader.current.width);
  }
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'p' &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault();
        flushSync(() => setExploringState(true));
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  useEffect(() => {
    reader.current.visible = exploring;
  }, [reader, exploring]);
  return (
    <div
      style={exploring ? { gridTemplateColumns: explorerWidth + 'px minmax(0,1fr)' } : undefined}
      className={'ide' + (!exploring ? ' explorer-hidden' : '')}
    >
      <h1 className="sr-only" tabIndex={-1}>
        {title}
      </h1>
      {exploring && (
        <section className="ide-explorer" aria-label="资源管理器">
          <div className="ide-section-title">
            <strong>资源管理器</strong>
            {tools}
          </div>
          <label className="workbench-search">
            <Icon name="search" />
            <input
              ref={input}
              type="search"
              placeholder="查找文件"
              aria-label={search.snapshotPrefix ? '搜索团队知识' : '筛选工作区文件'}
              title={search.snapshotPrefix ? '查找文件、搜索正文或粘贴 Wiki 引用链接' : '查找文件'}
              value={search.value}
              onChange={(e) => search.change(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  search.change('');
                  e.currentTarget.blur();
                  return;
                }
                if (!search.value.trim() || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return;
                e.preventDefault();
                if (search.files.length === 1) {
                  search.open(search.files[0].path);
                  search.change('');
                  e.currentTarget.blur();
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
          <div className="ide-root">
            <Icon name="folder" />
            <strong title={repo + ' / ' + projectId}>
              {base(repo)} / {projectId}
            </strong>
          </div>
          <EditorExplorer
            files={search.files}
            active={search.active}
            filter={search.value.trim()}
            snapshotPrefix={search.snapshotPrefix}
            select={search.select}
          />
          {explorer}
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
            action={() => setExploringState(!exploring)}
          />
          {tabs}
          <div className="ide-tabtools">{tabTools}</div>
        </div>
        {children}
      </section>
      <footer className="ide-status">{status}</footer>
    </div>
  );
}
