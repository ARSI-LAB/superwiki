import { useEffect, useMemo, useState } from 'react';
import { knowledgeMatch } from '@superwiki/core/wiki-links';
import { Icon } from './Icon';
import { base } from './model';
import { useWorkbench } from './workbench';
import { keepCurrentVisible } from './useSelectionMarker';

type Entry = { path: string; title?: string; snippet?: string; change?: string };
function highlighted(text: string, term: string) {
  const match = knowledgeMatch(text, term);
  if (!match) return text;
  return (
    <>
      {text.slice(0, match.start)}
      <mark>{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  );
}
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
  const [folders, setFolders] = useState(reader.current.folders);
  useEffect(() => {
    reader.current.folders = folders;
  }, [reader, folders]);
  useEffect(() => {
    setFolders((previous) => {
      const next = new Map([...previous].filter(([prefix, open]) => open || !active.startsWith(prefix)));
      return next.size === previous.size ? previous : next;
    });
  }, [active]);
  useEffect(() => setSearchFolders(new Map()), [filter]);
  const [searchFolders, setSearchFolders] = useState(new Map<string, boolean>());
  const results = !!(filter && snapshotPrefix);
  const tree = useMemo(() => {
    const root = directory('', '');
    if (results) {
      root.files = files;
      return root;
    }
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
  }, [files, results]);
  function rows(folder: Directory) {
    return (
      <ul>
        {[...folder.folders.values()].map((child) => {
          const current = filter ? searchFolders : folders;
          const indexOnly =
            snapshotPrefix &&
            child.path !== snapshotPrefix &&
            !child.folders.size &&
            child.files.length === 1 &&
            base(child.files[0].path) === 'index.md';
          const open = current.get(child.path) ?? (!indexOnly || active.startsWith(child.path));
          return (
            <li key={child.path}>
              <button
                className="ide-row"
                data-act="folder"
                data-value={child.path.slice(snapshotPrefix?.length ?? 0, -1)}
                aria-expanded={open}
                title={child.path}
                onClick={() => {
                  const next = new Map(current).set(child.path, !open);
                  (filter ? setSearchFolders : setFolders)(next);
                }}
              >
                <i className={open ? 'expanded' : ''}>
                  <Icon name="right" />
                </i>
                <span className="ide-folder">
                  <Icon name="folder" />
                </span>
                <span className="ide-name">{child.name}</span>
              </button>
              {open && rows(child)}
            </li>
          );
        })}
        {folder.files.map((f) => (
          <li key={f.path}>
            <button
              className={results ? 'ide-row file ide-result' : 'ide-row file'}
              data-act="article"
              data-value={f.path.slice(snapshotPrefix?.length ?? 0)}
              aria-label={results ? undefined : f.path}
              title={f.path}
              aria-current={f.path === active ? 'page' : undefined}
              onClick={() => select(f.path)}
            >
              {results ? (
                <>
                  <strong>{highlighted(f.title || base(f.path), filter)}</strong>
                  <span>{highlighted(f.path.slice(snapshotPrefix?.length), filter)}</span>
                  {f.snippet && <span className="ide-snippet">{highlighted(f.snippet, filter)}</span>}
                </>
              ) : (
                <>
                  <FileGlyph path={f.path} />
                  <span className="ide-name">{filter && !snapshotPrefix ? f.path : base(f.path)}</span>
                  {f.change && <small title={f.change}>{f.change === '新增' ? 'A' : 'M'}</small>}
                </>
              )}
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <nav
      ref={keepCurrentVisible}
      className="ide-tree"
      aria-label={snapshotPrefix ? '知识文件' : '编辑工作区文件'}
    >
      {tree.files.length || tree.folders.size ? rows(tree) : <p>没有匹配的文件</p>}
    </nav>
  );
}
