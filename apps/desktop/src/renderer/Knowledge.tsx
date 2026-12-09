import {
  searchKnowledge,
  knowledgeSource,
  wikiCitation,
  type SnapshotRevision,
} from '@superwiki/core/wiki-links';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useLoaderData, useRevalidator } from 'react-router-dom';
import { api, base, when, type Article } from './model';
import { Modal, Button, Tool, SyncKnowledgeButton, Empty, External, Status } from './ui';
import { useWorkbench } from './workbench';
import { AskTeam } from './AskTeam';
import { WikiLayout, WikiPath } from './WikiLayout';
import { FileGlyph } from './EditorExplorer';
import { markdown } from './markdown';

const order = new Intl.Collator('zh-CN', { numeric: true });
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
  const { run, reader, report, go } = useWorkbench();
  const { revalidate } = useRevalidator();
  const [query, setQuery] = useState('');
  const [unreadable, setUnreadable] = useState<{ path: string; url: string } | null>(null);
  const [selected, select] = useState(reader.current.article);
  const [resultPath, setResultPath] = useState('');
  const [openedPath, setOpenedPath] = useState('');
  const prefix = snapshot.projectId + '/';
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
  const files = useMemo(() => matches.map(({ path }) => ({ path: prefix + path })), [matches, prefix]);
  const path = active ? prefix + active.path : '';
  const members = useMemo(
    () =>
      [...new Set(entries.flatMap((e) => /^members\/([^/]+)\//.exec(e.path)?.slice(1) ?? []))].sort(
        order.compare,
      ),
    [entries],
  );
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
        document.querySelector('.ide-tree [aria-current="page"]')?.scrollIntoView({ block: 'nearest' }),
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
      <WikiLayout
        title="知识库"
        repo={snapshot.repo}
        projectId={snapshot.projectId}
        tools={
          <Tool
            label={
              navigator.platform.startsWith('Mac')
                ? '在访达中查看'
                : navigator.platform.startsWith('Win')
                  ? '在文件资源管理器中查看'
                  : '在文件管理器中查看'
            }
            icon="folder"
            action={() => run(() => api.openKnowledgeFolder())}
          />
        }
        search={{
          files,
          active: path,
          snapshotPrefix: prefix,
          value: query,
          change(value) {
            setOpenedPath('');
            setQuery(value);
            setResultPath('');
            setUnreadable(null);
          },
          select(p) {
            const file = p.slice(prefix.length);
            if (term) {
              setOpenedPath(file);
              setResultPath(file);
              setUnreadable(null);
            } else pick(file);
          },
          open: (p) => pick(p.slice(prefix.length)),
        }}
        tabs={
          <div className="ide-tabscroll" aria-label="已打开的文件">
            {active && (
              <div className="ide-tab current">
                <span title={path}>
                  <FileGlyph path={path} />
                  {base(path)}
                </span>
              </div>
            )}
          </div>
        }
        tabTools={
          <>
            <SyncKnowledgeButton toolbar afterSync={revalidate} />
            <Tool
              label="编辑知识库"
              icon="rename"
              action={() => {
                if (active) reader.current.article = active.path;
                go(active ? '/editor?file=' + encodeURIComponent(path) : '/editor');
              }}
            />
          </>
        }
        status={
          <>
            <span>正式知识 · 仅预览</span>
            {syncBadge}
            {syncTime}
            <div />
            <span>{matches.length} 篇</span>
          </>
        }
      >
        {active && <WikiPath path={path} />}
        <div className="ide-panes">
          <section className="ide-preview detail knowledge-detail" aria-label="阅读区" tabIndex={0}>
            {(unreadable || (snapshot.stale && snapshot.syncError)) && (
              <div className="knowledge-notices">
                {unreadable && (
                  <div className="knowledge-notice">
                    <p role="status">当前快照中没有可阅读的页面：{unreadable.path}</p>
                    <div className="actions">
                      <External url={unreadable.url}>在来源仓库查看</External>
                      <Button kind="link" action={() => setUnreadable(null)}>
                        关闭提示
                      </Button>
                    </div>
                  </div>
                )}
                {snapshot.stale && snapshot.syncError && (
                  <details className="knowledge-notice">
                    <summary>查看同步失败原因</summary>
                    <p>{snapshot.syncError}</p>
                    <p>连接恢复后，点页面上方的「刷新知识」重试。</p>
                  </details>
                )}
              </div>
            )}
            {active ? (
              <div className="ide-prose">
                {active.path === 'members/index.md' && (
                  <nav className="knowledge-member-actions actions" aria-label="项目成员">
                    {members.map((login) => {
                      const prefix = 'members/' + login + '/';
                      const entry =
                        entries.find((e) => e.path === prefix + 'index.md') ??
                        entries.find((e) => e.path.startsWith(prefix));
                      return (
                        entry && (
                          <Button
                            key={login}
                            action={() => follow('./' + entry.path.slice('members/'.length))}
                          >
                            {'@' + login}
                          </Button>
                        )
                      );
                    })}
                  </nav>
                )}
                <ArticleBody
                  key={active.path}
                  opened={openedPath === active.path}
                  article={active}
                  snapshot={snapshot}
                  follow={follow}
                />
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
          </section>
        </div>
      </WikiLayout>
    </>
  );
}
