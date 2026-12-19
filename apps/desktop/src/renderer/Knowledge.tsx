import {
  searchKnowledge,
  knowledgeMatch,
  knowledgeSource,
  wikiCitation,
  type SnapshotRevision,
} from '@superwiki/core/wiki-links';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { useLoaderData, useLocation, useRevalidator } from 'react-router-dom';
import { api, base, type Article } from './model';
import { Modal, Button, Tool, CompactTime, SyncKnowledgeButton, Empty, External, Status } from './ui';
import { useWorkbench } from './workbench';
import { AskTeam } from './AskTeam';
import { WikiLayout } from './WikiLayout';
import { markdown } from './markdown';

const order = new Intl.Collator('zh-CN', { numeric: true });
// Cache by snapshot entry, so each matching Markdown document is decoded at most once.
const excerpts = new WeakMap<Article, string>();
function resultSnippet(article: Article, term: string) {
  let text = excerpts.get(article);
  if (text === undefined) {
    const plain = new DOMParser().parseFromString(markdown(article.body), 'text/html').body;
    plain.querySelector(':scope > h2:first-child')?.remove();
    text = plain.textContent.trim().replace(/[^\S\n]+/g, ' ');
    excerpts.set(article, text);
  }
  const hit = knowledgeMatch(text, term);
  if (!hit) return '';
  const line = text.lastIndexOf('\n', hit.start - 1) + 1;
  const start = Math.max(line, hit.start - 10);
  return (
    (start > line ? '…' : '') +
    text
      .slice(start, start + 76)
      .replace(/\s+/g, ' ')
      .trim()
  );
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
      <div className="article-meta">
        <span className="knowledge-path">
          {snapshot.projectId} <span aria-hidden="true">/</span>{' '}
          <span className="source">{article.path}</span>
        </span>
        <span className="snapshot-meta">
          快照 <code>{snapshot.commit.slice(0, 8)}</code>
        </span>
        <External url={url} kind="link">
          查看来源
        </External>
      </div>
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
      {parsed.outline.length > 1 && (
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
  const { search } = useLocation();
  const requested = new URLSearchParams(search).get('q');
  const [selection, setSelection] = useState(() => {
    const saved = reader.current.selection;
    return requested === null ? saved : { ...saved, query: requested, browsingResults: !!requested.trim() };
  });
  const { query, article, browsingResults } = selection;
  const [unreadable, setUnreadable] = useState<{ path: string; url: string } | null>(null);
  const viewport = useRef<HTMLElement>(null);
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
  // A live preview must not replace the last article the reader explicitly opened.
  const active = browsingResults ? matches[0] : (matches.find((e) => e.path === article) ?? matches[0]);
  const files = useMemo(
    () =>
      matches.map((entry) => {
        const snippet = term && !citationPath ? resultSnippet(entry, term) : '';
        return { path: prefix + entry.path, title: entry.title, snippet };
      }),
    [matches, prefix, term, citationPath],
  );
  const path = active ? prefix + active.path : '';
  useLayoutEffect(() => {
    reader.current.selection = selection;
  }, [reader, selection]);

  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    const saved = reader.current;
    const key = JSON.stringify([snapshot.commit, path, term]);
    frame.scrollTop = saved.position.key === key ? saved.position.top : 0;
    return () => {
      saved.position = { key, top: frame.scrollTop };
    };
  }, [reader, snapshot.commit, path, term]);
  const members = useMemo(
    () =>
      [...new Set(entries.flatMap((e) => /^members\/([^/]+)\//.exec(e.path)?.slice(1) ?? []))].sort(
        order.compare,
      ),
    [entries],
  );
  function searchFor(value: string) {
    setUnreadable(null);
    setSelection({ article, query: value, browsingResults: !!value.trim() });
  }
  function pick(path: string, filter = query) {
    setUnreadable(null);
    setSelection({ article: path, query: filter, browsingResults: false });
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
    pick(path, '');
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
  const [remote, setRemote] = useState<{ base: string; head: string }>();
  useEffect(() => {
    let active = true;
    let request = 0;
    const check = () => {
      const id = ++request;
      void api
        .wikiRemoteCommit()
        .then((head) => {
          if (active && request === id) setRemote({ base: snapshot.commit, head });
        })
        .catch(() => {
          if (active && request === id) setRemote({ base: snapshot.commit, head: '' });
        });
    };
    check();
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
    };
  }, [snapshot.commit, snapshot.syncedAt]);
  const checked = remote?.base === snapshot.commit ? remote.head : undefined;
  const changed = !!checked && checked !== snapshot.commit;
  const syncLabel = snapshot.stale
    ? '离线快照'
    : changed
      ? '有更新'
      : checked === undefined
        ? '核对中…'
        : checked
          ? '已同步'
          : '未核实';
  const syncBadge = (
    <Status tone={snapshot.stale || changed || checked === '' ? 'warning' : checked ? 'success' : 'neutral'}>
      {syncLabel}
    </Status>
  );
  const syncTime = <CompactTime value={snapshot.syncedAt} />;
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
          showResults: browsingResults,
          change: searchFor,
          select: (p) => pick(p.slice(prefix.length)),
        }}
        tabTools={
          <>
            {syncBadge}
            {syncTime}
            <SyncKnowledgeButton toolbar afterSync={revalidate} />
            <Tool
              label="编辑知识库"
              icon="rename"
              action={() => {
                if (active) pick(active.path);
                go(active ? '/editor?file=' + encodeURIComponent(path) : '/editor');
              }}
            />
          </>
        }
        status={
          <>
            <span>正式知识 · 仅预览</span>
            <div />
            <span>{matches.length} 篇</span>
          </>
        }
      >
        <div className="ide-panes">
          <section
            ref={viewport}
            className="ide-preview detail knowledge-detail"
            aria-label="阅读区"
            tabIndex={0}
          >
            {changed && (
              <div className="knowledge-notice remote-change" role="status">
                远端版本已变化，当前仍在阅读本地快照。
                <SyncKnowledgeButton label="同步新版本" afterSync={revalidate} />
              </div>
            )}
            {checked === '' && !snapshot.stale && (
              <p className="knowledge-notice" role="status">
                暂时无法核对远端版本，仍可阅读本地快照。请恢复连接后刷新知识。
              </p>
            )}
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
                  opened={!browsingResults && article === active.path}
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
                <Button action={() => searchFor('')}>清除搜索</Button>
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
                  <Button action={() => searchFor('')}>清除搜索</Button>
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
