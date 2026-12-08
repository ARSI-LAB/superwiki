import {
  searchKnowledge,
  knowledgeSource,
  wikiCitation,
  type SnapshotRevision,
} from '@superwiki/core/wiki-links';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useLoaderData, useNavigate, useRevalidator, useSearchParams } from 'react-router-dom';
import { api, base, when, type Article } from './model';
import { Modal, Button, SyncKnowledgeButton, CopyPrompt, Empty, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { AskTeam } from './AskTeam';
import { Icon } from './Icon';
import { markdown } from './markdown';

interface Folder {
  folders: Map<string, Folder>;
  files: Article[];
}
const order = new Intl.Collator('zh-CN', { numeric: true });
const lookupPrompt =
  '请用 SuperWiki 查一下团队里有没有适用于本次会话任务的做法。如果我还没描述任务，先问我想解决什么问题。找到相关条目后，先打开同步快照中的正文，读出适用条件和验证方法，再决定本次任务怎么做。答复中说明采用了哪一步，并附上固定版本的原文链接。没有找到时说明查过哪里、还缺什么依据。';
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
  snapshot,
  follow,
  opened,
}: {
  opened: boolean;
  article: Article;
  snapshot: SnapshotRevision;
  follow(href: string): void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const parsed = useMemo(() => {
    const doc = new DOMParser().parseFromString(markdown(article.body, true), 'text/html');
    const leading = doc.body.firstElementChild;
    const title = leading?.tagName === 'H2' && leading.textContent.trim() ? leading.innerHTML : null;

    const ids = new Set<string>();
    for (const heading of doc.body.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6')) {
      const base = heading.textContent
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_\s-]/gu, '')
        .replace(/\s+/g, '-');
      let id = base;
      for (let i = 1; ids.has(id); i++) id = base + '-' + i;
      ids.add(id);
      heading.id = 'wiki-section-' + id;
      heading.tabIndex = -1;
    }
    const titleId = leading?.id;
    if (title) leading?.remove();
    const outline = Array.from(doc.body.querySelectorAll<HTMLElement>(':scope > h2, :scope > h3'));
    return { titleId, title, html: doc.body.innerHTML, outline: outline.map((item) => item.textContent) };
  }, [article.body]);
  useEffect(() => {
    let current = true;
    for (const link of body.current?.querySelectorAll<HTMLAnchorElement>('a[data-image]') ?? []) {
      const resource = URL.parse(
        link.getAttribute('href') || '',
        'https://snapshot.invalid/' + article.path.split('/').map(encodeURIComponent).join('/'),
      );
      if (resource?.origin !== 'https://snapshot.invalid') continue;
      let path: string;
      try {
        path = decodeURIComponent(resource.pathname.slice(1));
      } catch {
        continue;
      }
      link.href = knowledgeSource(snapshot, { title: '', path }).url;
      void api
        .snapshotImage(snapshot.commit, path)
        .then((src) => {
          if (!src || !current) return;
          const img = document.createElement('img');
          img.alt = link.textContent ?? path;
          img.src = src;
          link.replaceChildren(img);
        })
        .catch(() => {});
    }
    return () => {
      current = false;
    };
  }, [article.path, parsed, snapshot]);
  const url = knowledgeSource(snapshot, article).url;
  function link(event: MouseEvent) {
    const anchor = (event.target as Element).closest('a');
    if (anchor) {
      event.preventDefault();
      follow(anchor.getAttribute('href') || '');
    }
  }
  return (
    <article className="markdown knowledge-article" data-opened={opened || undefined}>
      {parsed.title ? (
        <h2
          id={parsed.titleId}
          tabIndex={-1}
          className="knowledge-title"
          onClick={link}
          dangerouslySetInnerHTML={{ __html: parsed.title }}
        />
      ) : (
        <h2 className="knowledge-title">{base(article.path)}</h2>
      )}
      <div className="article-meta">
        <span className="source knowledge-path">{article.path}</span>
        <span className="snapshot-meta">
          快照 <code>{snapshot.commit.slice(0, 8)}</code>
        </span>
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
  const { run, reader, home, report, go } = useWorkbench();
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  const [params] = useSearchParams();
  const guide = params.get('guide');
  const checkSource = guide === 'source';
  const [joinedProject] = useState(() => sessionStorage.getItem('joinedProject'));
  const [lookupDismissed, dismissLookup] = useState(false);
  const justJoined = !guide && !lookupDismissed && !!home.project && joinedProject === home.project.dir;
  useEffect(() => {
    sessionStorage.removeItem('joinedProject');
  }, []);
  const [query, setQuery] = useState('');
  const [unreadable, setUnreadable] = useState<{ path: string; url: string } | null>(null);
  const [selected, select] = useState(reader.current.article);
  const [resultPath, setResultPath] = useState('');
  const [openedPath, setOpenedPath] = useState('');
  const [expanded, setExpanded] = useState(reader.current.expanded);
  const [searchExpanded, setSearchExpanded] = useState(new Map<string, boolean>());
  const treeElement = useRef<HTMLElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const citation = wikiCitation(query.trim(), snapshot.repo, snapshot.projectId);
  const citationPath = citation?.path;
  const otherVersion = !!citation && citation.commit !== snapshot.commit;
  const term = query.trim().toLocaleLowerCase();
  const matches = useMemo(() => {
    if (otherVersion) return [];
    if (citationPath) return entries.filter((e) => e.path === citationPath);
    if (!term) return entries;
    return searchKnowledge(entries, term);
  }, [entries, term, citationPath, otherVersion]);
  const active = matches.find((e) => e.path === (term ? resultPath : selected)) ?? matches[0];
  const tree = useMemo(() => buildTree(matches), [matches]);
  function pick(path: string) {
    setUnreadable(null);
    setOpenedPath(path);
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
    if (!url) {
      report('无效链接：' + href);
      return;
    }
    if (url.origin !== 'https://snapshot.invalid') {
      if (['https:', 'http:'].includes(url.protocol)) setExternal(url.href);
      else report('不支持此链接：' + href);
      return;
    }
    let path: string;
    try {
      path = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return;
    }
    if (!entries.some((e) => e.path === path)) {
      setUnreadable({ path, url: knowledgeSource(snapshot, { path, title: path }).url });
      return;
    }
    const next = new Map(expanded);
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) next.set(path.slice(0, i), true);
    reader.current.expanded = next;
    setExpanded(next);
    setQuery('');
    pick(path);
    if (url.hash) {
      let id: string;
      try {
        id = decodeURIComponent(url.hash.slice(1)).toLowerCase();
      } catch {
        report('无效章节链接：' + href);
        return;
      }
      requestAnimationFrame(() => {
        const heading = document.getElementById('wiki-section-' + id);
        if (heading) {
          heading.scrollIntoView({ block: 'start' });
          heading.focus({ preventScroll: true });
        } else report('没有找到章节：' + id);
      });
    } else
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
                onClick={() => {
                  if (term) {
                    setOpenedPath(file.path);
                    setResultPath(file.path);
                  } else pick(file.path);
                }}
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
  const [external, setExternal] = useState('');
  const syncLabel = snapshot.stale ? '离线快照' : '已同步';
  const syncBadge = <Status tone={snapshot.stale ? 'warning' : 'success'}>{syncLabel}</Status>;
  const syncTime = <time dateTime={snapshot.syncedAt}>{when(snapshot.syncedAt)}</time>;
  return (
    <>
      {external && (
        <Modal
          title="打开外部资料"
          close={() => setExternal('')}
          actions={
            <>
              <Button action={() => setExternal('')}>取消</Button>
              <Button
                action={() =>
                  run(async () => {
                    await api.copyDraftText(external);
                    setExternal('');
                    report('外部资料地址已复制');
                  })
                }
              >
                复制地址
              </Button>
              <Button
                kind="primary"
                action={() =>
                  run(async () => {
                    await api.openArticleLink(external);
                    setExternal('');
                  })
                }
              >
                用浏览器打开
              </Button>
            </>
          }
        >
          <p>{external}</p>
        </Modal>
      )}
      <div className="knowledge-header">
        <Heading title="知识库">
          <label className="workbench-search knowledge-search">
            <Icon name="search" />
            <input
              type="search"
              id="search"
              ref={searchInput}
              aria-label="搜索团队知识"
              placeholder="搜条目或粘贴 Wiki 引用链接"
              value={query}
              onChange={(e) => {
                setOpenedPath('');
                setQuery(e.target.value);
                setResultPath('');
                setSearchExpanded(new Map());
              }}
            />
          </label>
          <div className="knowledge-sync">
            <div className="sync-status meta">
              {syncBadge}
              {syncTime}
            </div>
            <button
              type="button"
              className="sync-time-trigger"
              aria-label={syncLabel + '，查看同步时间'}
              title="查看同步时间"
              popoverTarget="knowledge-sync-time"
            >
              {syncBadge}
            </button>
            <div id="knowledge-sync-time" popover="auto">
              上次同步　{syncTime}
            </div>
            <Button
              action={() =>
                go(
                  active
                    ? '/editor?file=' + encodeURIComponent(snapshot.projectId + '/' + active.path)
                    : '/editor',
                )
              }
            >
              编辑知识库
            </Button>
            <Button icon="folder" action={() => run(() => api.openKnowledgeFolder())}>
              {navigator.platform.startsWith('Mac')
                ? '在访达中查看'
                : navigator.platform.startsWith('Win')
                  ? '在文件资源管理器中查看'
                  : '在文件管理器中查看'}
            </Button>
            <SyncKnowledgeButton afterSync={revalidate} />
          </div>
        </Heading>
      </div>
      {unreadable && (
        <div role="status">
          当前快照中没有可阅读的页面：{unreadable.path}{' '}
          <External url={unreadable.url}>在来源仓库查看</External>
          <Button action={() => setUnreadable(null)}>关闭提示</Button>
        </div>
      )}
      {snapshot.stale && snapshot.syncError && (
        <details>
          <summary>查看同步失败原因</summary>
          <p>{snapshot.syncError}</p>
          <p>连接恢复后，点页面上方的「刷新知识」重试。</p>
        </details>
      )}
      {justJoined && (
        <section className="first-lookup" aria-label="首次查阅团队经验">
          <h2>已加入 {snapshot.repo}</h2>
          <p>
            在 <strong>{base(home.project?.dir ?? '')}</strong> 的 Agent
            会话里描述你的任务，再粘贴下面的提示词。
          </p>
          <blockquote>{lookupPrompt}</blockquote>
          <div className="actions">
            <CopyPrompt text={lookupPrompt} />
            <Button
              kind="link"
              action={() => {
                void Promise.resolve(navigate('/knowledge?guide=source')).then(() => dismissLookup(true));
                searchInput.current?.focus({ preventScroll: true });
              }}
            >
              核对 Agent 引用
            </Button>
          </div>
        </section>
      )}
      {checkSource && (
        <p className="source-guide">
          把 Agent 回复中的条目链接粘贴到上方搜索框，核对适用条件和版本。也可以按标题或关键词搜索。
        </p>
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
            {active.path === 'members/index.md' && (
              <nav aria-label="项目成员">
                {[...(buildTree(entries).folders.get('members')?.folders ?? [])]
                  .sort(([a], [b]) => order.compare(a, b))
                  .map(([login]) => {
                    const prefix = 'members/' + login + '/';
                    const entry =
                      entries.find((e) => e.path === prefix + 'index.md') ??
                      entries.find((e) => e.path.startsWith(prefix));
                    return (
                      entry && (
                        <Button key={login} action={() => follow('./' + entry.path.slice('members/'.length))}>
                          {'@' + login}
                        </Button>
                      )
                    );
                  })}
              </nav>
            )}
            {/^(rule|workflow|skill|memory)\/index\.md$/.test(active.path) &&
              /^# [^\n]+$/.test(active.body.trim()) && (
                <section>
                  <p>这个栏目还没有团队条目。</p>
                  <AskTeam />
                  <Button action={() => go('/drafts')}>贡献第一份经验</Button>
                </section>
              )}
            <ArticleBody
              key={active.path}
              opened={openedPath === active.path}
              article={active}
              snapshot={snapshot}
              follow={follow}
            />
          </section>
        </div>
      ) : citation ? (
        <Empty
          icon="book"
          title={otherVersion ? '引用的版本和你电脑上的版本不同' : '你电脑上的知识库里没有这篇内容'}
          hint="打开 Agent 引用的 GitHub 原文，可以核对当时的内容。"
        >
          <Button action={() => setQuery('')}>清除搜索</Button>
          <External url={citation.url} kind="primary">
            查看引用时的原文
          </External>
        </Empty>
      ) : (
        <Empty
          icon={term ? 'search' : 'book'}
          title={term ? '没有匹配的条目' : '这个项目还没有知识条目'}
          hint={
            term
              ? '换个关键词试试，也可以请同事帮忙。'
              : '可以从一份经验草稿开始，写下你在项目里验证过的做法。'
          }
        >
          {term ? (
            <Button action={() => setQuery('')}>清除搜索</Button>
          ) : (
            <Button action={() => go('/drafts')}>去写第一份草稿</Button>
          )}
          <AskTeam
            question={query.trim()}
            checked={term ? '已在团队知识库搜索「' + query.trim() + '」，未找到匹配条目。' : ''}
            kind="primary"
          />
        </Empty>
      )}
    </>
  );
}
