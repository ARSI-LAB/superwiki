import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { useLoaderData, useNavigate } from 'react-router-dom';
import { api, base, when, type Article } from './model';
import { Button, CopyPrompt, Empty, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { AskTeam } from './AskTeam';
import { Icon } from './Icon';
import { markdown } from './markdown';

interface Folder {
  folders: Map<string, Folder>;
  files: Article[];
}
const order = new Intl.Collator('zh-CN', { numeric: true });
const lookupPrompt = '请用 SuperWiki 查一下团队里有没有适用于本次会话任务的做法。如果我还没描述任务，先问我想解决什么问题。结合当前条件说明哪条经验适用，并附上该版本的 Wiki 条目链接；没有找到就说明查过哪里、还缺什么依据。';
function buildTree(entries: Article[]) {
  const root: Folder = { folders: new Map(), files: [] };
  for (const entry of entries) {
    let parent = root;
    for (const segment of entry.path.split('/').slice(0, -1)) {
      let folder = parent.folders.get(segment);
      if (!folder) {
        folder = { folders: new Map(), files: [] };
        parent.folders.set(segment, folder);
      }
      parent = folder;
    }
    parent.files.push(entry);
  }
  return root;
}
function ArticleBody({
  article,
  version,
  follow,
}: {
  article: Article;
  version: string;
  follow(href: string): void;
}) {
  const { go } = useWorkbench();
  const body = useRef<HTMLDivElement>(null);
  const parsed = useMemo(() => {
    const doc = new DOMParser().parseFromString(markdown(article.body), 'text/html');
    const leading = doc.body.firstElementChild;
    const title = leading?.tagName === 'H2' && leading.textContent.trim() ? leading.innerHTML : null;
    if (title) leading?.remove();
    const outline = Array.from(doc.body.querySelectorAll<HTMLElement>(':scope > h2, :scope > h3'));
    for (const item of outline) item.tabIndex = -1;
    return { title, html: doc.body.innerHTML, outline: outline.map((item) => item.textContent) };
  }, [article.body]);
  const url =
    'https://github.com/' + version + '/wiki/' + article.path.split('/').map(encodeURIComponent).join('/');
  function link(event: MouseEvent) {
    const anchor = (event.target as Element).closest('a');
    if (anchor) {
      event.preventDefault();
      follow(anchor.getAttribute('href') || '');
    }
  }
  return (
    <article className="markdown knowledge-article">
      {parsed.title ? (
        <h2 className="knowledge-title" onClick={link} dangerouslySetInnerHTML={{ __html: parsed.title }} />
      ) : (
        <h2 className="knowledge-title">{base(article.path)}</h2>
      )}
      <div className="article-meta">
        <span className="source knowledge-path">{article.path}</span>
        <span className="snapshot-meta">
          快照 <code>{version.split('/').at(-1)?.slice(0, 8)}</code>
        </span>
        <Button action={() => go('/editor?file=' + encodeURIComponent('wiki/' + article.path))}>
          编辑此页
        </Button>
        <External url={url} kind="link">
          查看来源
        </External>
      </div>
      {!!parsed.outline.length && (
        <nav className="article-outline" aria-label="本页目录">
          {parsed.outline.map((label, i) => (
            <button
              key={i}
              onClick={() => {
                const heading = body.current?.querySelectorAll<HTMLElement>(':scope > h2, :scope > h3')[i];
                heading?.scrollIntoView({ block: 'start' });
                heading?.focus({ preventScroll: true });
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      <div
        className="article-body"
        ref={body}
        onClick={link}
        dangerouslySetInnerHTML={{ __html: parsed.html }}
      />
    </article>
  );
}
export function Knowledge() {
  const { entries, snapshot } = useLoaderData<typeof api.knowledge>();
  const { tools, run, report, reader, home } = useWorkbench();
  const navigate = useNavigate();
  const [justJoined, setJustJoined] = useState(() => !!home.project && sessionStorage.getItem('joinedProject') === home.project.dir);
  useEffect(() => { sessionStorage.removeItem('joinedProject'); }, []);
  const [query, setQuery] = useState('');
  const [selected, select] = useState(reader.current.article);
  const [resultPath, setResultPath] = useState('');
  const [expanded, setExpanded] = useState(reader.current.expanded);
  const [searchExpanded, setSearchExpanded] = useState(new Map<string, boolean>());
  const treeElement = useRef<HTMLElement>(null);
  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (!term) return entries;
    const score = (e: Article) =>
      e.title.toLocaleLowerCase() === term
        ? 3
        : e.title.toLocaleLowerCase().includes(term)
          ? 2
          : Number(e.path.toLocaleLowerCase().includes(term));
    return entries
      .filter((e) => [e.title, e.path, e.body].some((v) => v.toLocaleLowerCase().includes(term)))
      .sort((a, b) => score(b) - score(a));
  }, [entries, term]);
  const active = matches.find((e) => e.path === (term ? resultPath : selected)) ?? matches[0];
  const tree = useMemo(() => buildTree(matches), [matches]);
  function pick(path: string) {
    reader.current.article = path;
    select(path);
  }
  function follow(href: string) {
    if (href.startsWith('https://github.com/')) {
      run(() => api.open(href));
      return;
    }
    if (!active) return;
    const url = URL.parse(
      href,
      'https://snapshot.invalid/' + active.path.split('/').map(encodeURIComponent).join('/'),
    );
    if (url?.origin !== 'https://snapshot.invalid') return;
    let path: string;
    try {
      path = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return;
    }
    if (!entries.some((e) => e.path === path)) return;
    const next = new Map(expanded);
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) next.set(path.slice(0, i), true);
    reader.current.expanded = next;
    setExpanded(next);
    setQuery('');
    pick(path);
    requestAnimationFrame(() =>
      treeElement.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' }),
    );
  }
  function branch(folder: Folder, prefix: string, hidden = false) {
    return (
      <ul className="tree-branch" hidden={hidden}>
        {[...folder.folders]
          .sort(([a], [b]) => order.compare(a, b))
          .map(([name, child]) => {
            const path = prefix + name;
            const open = term ? (searchExpanded.get(path) ?? true) : (expanded.get(path) ?? !prefix);
            return (
              <li key={path}>
                <button
                  type="button"
                  className="tree-row tree-folder"
                  data-act="folder"
                  data-value={path}
                  title={path + '/'}
                  aria-expanded={open}
                  onClick={() => {
                    if (term) setSearchExpanded(new Map(searchExpanded).set(path, !open));
                    else {
                      const next = new Map(expanded).set(path, !open);
                      reader.current.expanded = next;
                      setExpanded(next);
                    }
                  }}
                >
                  <span className="tree-chevron">
                    <Icon name="right" />
                  </span>
                  <span className="tree-symbol">
                    <Icon name="folder" />
                  </span>
                  <span className="tree-name">{name}</span>
                </button>
                {branch(child, path + '/', !open)}
              </li>
            );
          })}
        {[...folder.files]
          .sort((a, b) => order.compare(a.path, b.path))
          .map((file) => (
            <li key={file.path}>
              <button
                type="button"
                className="tree-row tree-file"
                data-act="article"
                data-value={file.path}
                aria-current={file.path === active?.path ? 'page' : undefined}
                title={file.path + '\n' + file.title}
                onClick={() => (term ? setResultPath(file.path) : pick(file.path))}
              >
                <span className="tree-chevron" />
                <span className="tree-symbol">
                  <Icon name="file" />
                </span>
                <span className="tree-name">{base(file.path)}</span>
              </button>
            </li>
          ))}
      </ul>
    );
  }
  return (
    <>
      {tools &&
        createPortal(
          <>
            <label className="workbench-search">
              <Icon name="search" />
              <input
                type="search"
                id="search"
                aria-label="搜索团队知识"
                placeholder="搜索标题、正文或路径"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setResultPath('');
                  setSearchExpanded(new Map());
                }}
              />
            </label>
            <Button
              icon="refresh"
              action={() =>
                run(async () => {
                  const s = await api.sync();
                  await navigate('/knowledge');
                  report(s.stale ? '使用上次成功同步的版本' : '团队知识已刷新');
                })
              }
            >
              刷新知识
            </Button>
          </>,
          tools,
        )}
      <div className="knowledge-header">
        <Heading title="知识库">
          <div className="sync-status meta">
            <Status tone={snapshot.stale ? 'warning' : 'success'}>{snapshot.stale ? '离线快照' : '已同步'}</Status>
            <time dateTime={snapshot.syncedAt}>{when(snapshot.syncedAt)}</time>
          </div>
        </Heading>
      </div>
      {justJoined && (
        <section className="first-lookup" aria-label="首次查阅团队经验">
          <h2>已加入 {snapshot.repo}</h2>
          <p>在当前项目的 Agent 会话中交代任务后，试试这句提示词。</p>
          <blockquote>{lookupPrompt}</blockquote>
          <div className="actions">
            <CopyPrompt text={lookupPrompt} />
            <Button kind="link" action={() => setJustJoined(false)}>收起</Button>
          </div>
        </section>
      )}
      {active ? (
        <div className="knowledge-split">
          <nav className="knowledge-tree" ref={treeElement} aria-label="知识文件">
            <div className="tree-heading flex items-center justify-between">
              <strong>知识文件</strong>
              <span>{matches.length} 篇</span>
            </div>
            {branch(tree, '')}
          </nav>
          <section className="detail knowledge-detail" aria-label="阅读区" tabIndex={0}>
            <ArticleBody
              article={active}
              version={snapshot.repo + '/blob/' + snapshot.commit}
              follow={follow}
            />
          </section>
        </div>
      ) : (
        <Empty icon={term ? 'search' : 'book'} title={term ? '没有匹配的条目' : '还没有知识条目'} hint="你可以向团队提问，说明遇到的问题和已查过的资料。">
          {term && <Button action={() => setQuery('')}>清除搜索</Button>}
          <AskTeam search={query} kind="primary" />
        </Empty>
      )}
    </>
  );
}
