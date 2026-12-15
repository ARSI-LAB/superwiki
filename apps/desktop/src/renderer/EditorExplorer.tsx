import { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icon';
import { base } from './model';
import { useWorkbench } from './workbench';
import { keepCurrentVisible } from './useSelectionMarker';

type Entry = { path: string; change?: string };
interface Directory {
  name: string;
  path: string;
  folders: Map<string, Directory>;
  files: Entry[];
}
function directory(name: string, path: string): Directory {
  return { name, path, folders: new Map(), files: [] };
}
export function FileGlyph({ path }: { path: string }) {
  const md = /\.md$/i.test(path);
  return (
    <span className={md ? 'ide-file-glyph md' : 'ide-file-glyph'}>
      <Icon name={md ? 'markdown' : 'code'} />
    </span>
  );
}
export interface ExplorerFiles {
  snapshotPrefix?: string;
  files: Entry[];
  active: string;
  select(path: string): void;
}
export function EditorExplorer({
  files,
  active,
  filter,
  select,
  snapshotPrefix,
}: ExplorerFiles & { filter: string }) {
  const { reader } = useWorkbench();
  const [collapsed, setCollapsed] = useState(reader.current.collapsed);
  useEffect(() => {
    reader.current.collapsed = collapsed;
  }, [reader, collapsed]);
  useEffect(() => {
    setCollapsed((previous) => {
      const next = new Set([...previous].filter((prefix) => !active.startsWith(prefix)));
      return next.size === previous.size ? previous : next;
    });
  }, [active]);
  useEffect(() => setSearchCollapsed(new Set()), [filter]);
  const [searchCollapsed, setSearchCollapsed] = useState(new Set<string>());
  const tree = useMemo(() => {
    const root = directory('', '');
    for (const file of files) {
      let folder = root;
      for (const name of file.path.split('/').slice(0, -1)) {
        let child = folder.folders.get(name);
        if (!child) {
          child = directory(name, folder.path + name + '/');
          folder.folders.set(name, child);
        }
        folder = child;
      }
      folder.files.push(file);
    }
    return root;
  }, [files]);
  function rows(folder: Directory) {
    return (
      <ul>
        {[...folder.folders.values()].map((child) => {
          const current = filter ? searchCollapsed : collapsed;
          const open = !current.has(child.path);
          return (
            <li key={child.path}>
              <button
                className="ide-row"
                data-act="folder"
                data-value={child.path.slice(snapshotPrefix?.length ?? 0, -1)}
                aria-expanded={open}
                title={child.path}
                onClick={() => {
                  const next = new Set(current);
                  if (open) next.add(child.path);
                  else next.delete(child.path);
                  (filter ? setSearchCollapsed : setCollapsed)(next);
                }}
              >
                <i className={open ? 'expanded' : ''}>
                  <Icon name="right" />
                </i>
                <span className="ide-folder">
                  <Icon name="folder" />
                </span>
                {child.name}
              </button>
              {open && rows(child)}
            </li>
          );
        })}
        {folder.files.map((f) => (
          <li key={f.path}>
            <button
              className="ide-row file"
              data-act="article"
              data-value={f.path.slice(snapshotPrefix?.length ?? 0)}
              aria-label={f.path}
              title={f.path}
              aria-current={f.path === active ? 'page' : undefined}
              onClick={() => select(f.path)}
            >
              <FileGlyph path={f.path} />
              <span className="ide-name">{filter && !snapshotPrefix ? f.path : base(f.path)}</span>
              {f.change && <small title={f.change}>{f.change === '新增' ? 'A' : 'M'}</small>}
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <nav
      ref={keepCurrentVisible}
      onKeyDown={(event) => {
        if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
        const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button.file')];
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        buttons[
          Math.max(0, Math.min(buttons.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))
        ]?.focus();
      }}
      className="ide-tree"
      aria-label={snapshotPrefix ? '知识文件' : '编辑工作区文件'}
    >
      {tree.files.length || tree.folders.size ? rows(tree) : <p>没有匹配的文件</p>}
    </nav>
  );
}
