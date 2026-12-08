import { useCallback, useEffect, useState } from 'react';
import type { activityLoader } from './loaders';
import { useLoaderData, useLocation } from 'react-router-dom';
import { activityRefreshMs, type ActivitySnapshot } from '../shared';
import { api, errorText, labels, states, when } from './model';
import { Button, CopyPrompt, Empty, External, Heading, Modal, Status } from './ui';
import { useWorkbench } from './workbench';
import { markdown } from './markdown';
import { AskTeam } from './AskTeam';
import { Icon } from './Icon';
import { useSelectionMarker } from './useSelectionMarker';

type Activity = ActivitySnapshot['items'][number];
const activityKinds = { submission: '分享 PR', bounty: '团队提问', conflict: '争议 Issue' };
const filters = { all: '全部', authored: '我发起的', assigned: '分派给我' };
const pages = {
  tasks: ['当前需要你回复、修改或验证的事项', '目前没有待办', '需要你处理的问题或分享会出现在这里。'],
  submissions: [
    '你在当前项目分享的经验 PR 和争议 Issue',
    '暂无分享',
    '在「待分享」确认分享后，可以在这里查看审阅和合并进度。',
  ],
  bounties: [
    '团队在 GitHub 征集答案和验证证据的问题',
    '此列表暂无问题',
    '遇到知识库没有覆盖的问题时，可以向团队提问。',
  ],
  reviews: [
    '需要维护者处理的投稿和 Wiki 编辑 PR',
    '暂无待审阅的分享',
    '待人工确认的材料和 Wiki 编辑会出现在这里。',
  ],
};
function ActivityStatus({ state }: { state: Activity['state'] }) {
  const tone = ['changes-requested', 'review'].includes(state)
    ? 'warning'
    : ['merged', 'closed'].includes(state)
      ? 'success'
      : 'neutral';
  return <Status tone={tone}>{states[state] || state}</Status>;
}

function ActivityDetail({
  item,
  review,
  close,
  refreshing,
  stale,
}: {
  item: Activity;
  review: boolean;
  refreshing?: boolean;
  stale?: boolean;
  close(): void;
}) {
  const { run } = useWorkbench();
  const submission = item.kind === 'submission';
  const memberReply = item.recentReply !== item.curatorReply ? item.recentReply : undefined;
  const prompt = [
    '请在当前项目中根据下面的团队问题核对适用条件，实际验证，并整理可回复到原讨论的结果和证据。',
    item.title,
    item.url,
    item.body,
    memberReply && '最近成员回复（节选）\n' + memberReply,
    item.curatorReply && '自动处理结果（节选）\n' + item.curatorReply,
  ]
    .filter(Boolean)
    .join('\n\n');
  function section(title: string, body?: string) {
    return (
      body && (
        <>
          <h3>{title}</h3>
          <div
            className="markdown"
            onClick={(event) => {
              const link = (event.target as Element).closest('a');
              if (link) {
                event.preventDefault();
                if (link.href.startsWith('https://github.com/')) run(() => api.open(link.href));
              }
            }}
            dangerouslySetInnerHTML={{ __html: markdown(body) }}
          />
        </>
      )
    );
  }
  return (
    <Modal
      title={item.title}
      close={close}
      actions={
        <>
          {item.kind === 'bounty' && item.state !== 'closed' && (
            <div className="bounty-copy">
              <CopyPrompt
                kind="secondary"
                key={item.updatedAt}
                disabled={refreshing}
                label="复制问题给 Agent"
                copiedLabel="已复制问题"
                describedBy="bounty-copy-help"
                text={prompt}
              />
              <span id="bounty-copy-help" role="tooltip">
                {refreshing ? (
                  '正在从 GitHub 更新讨论…'
                ) : (
                  <>
                    <span className="bounty-prompt-preview">{prompt}</span>
                    {stale && '当前复制的是上次读取的讨论。'}
                  </>
                )}
              </span>
            </div>
          )}
          <Button action={close}>关闭详情</Button>
          <External url={item.url} kind={item.entryUrl && !review ? 'secondary' : 'primary'}>
            {review ? '在 GitHub 中审阅' : submission ? '打开分享 PR' : '在 GitHub 中查看 Issue'}
          </External>
          {item.entryUrl && (
            <External kind={review ? 'secondary' : 'primary'} url={item.entryUrl}>
              打开合入内容
            </External>
          )}
        </>
      }
    >
      <p className="meta">
        {activityKinds[item.kind]} #{item.number}
        {item.author && '　@' + item.author}
      </p>
      <ActivityStatus state={item.state} />
      <p>{item.next}</p>
      {item.kind === 'bounty' && item.authoredByMe && item.state !== 'closed' && (
        <p className="meta">点「在 GitHub 中查看 Issue」，即可补充证据或回复同事。</p>
      )}
      {!!item.assignees?.length && <p>负责人　{item.assignees.join(', ')}</p>}
      {section('问题详情', item.body)}
      {section('自动处理结果', item.curatorReply)}
      {section(submission ? '最近回复' : '最近成员回复', memberReply)}
      {!!item.files?.length && (
        <>
          <h3>涉及的知识文件</h3>
          <ul className="changed-files">
            {item.files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
export function ActivityList() {
  const { pathname, search } = useLocation();
  const view = pathname.slice(1) as keyof typeof pages;
  const selectedFilter = useSelectionMarker('horizontal');
  return <ActivityPage key={pathname + search} view={view} selectedFilter={selectedFilter} />;
}

function ActivityPage({
  view,
  selectedFilter,
}: {
  view: keyof typeof pages;
  selectedFilter: ReturnType<typeof useSelectionMarker>;
}) {
  const { go, home } = useWorkbench();
  const { filter, source, linkedItem, linkedQuestion, cached } = useLoaderData<typeof activityLoader>();
  const [openAssigned, setOpenAssigned] = useState(false);
  const [selected, setSelected] = useState(linkedItem);
  const [query, setQuery] = useState('');
  const term = query.trim().toLocaleLowerCase();
  const [activity, setActivity] = useState<ActivitySnapshot | null>(cached);
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(true);

  const refresh = useCallback(
    async (afterPending = false) => {
      setRefreshing(true);
      try {
        setActivity(await api.refreshActivity(source, afterPending));
        setRefreshError('');
      } catch (err) {
        setRefreshError(errorText(err));
      } finally {
        setRefreshing(false);
      }
    },
    [source],
  );

  useEffect(() => {
    const unsubscribe =
      source === 'personal'
        ? api.onPersonalActivity((result) => {
            setActivity(result);
            setRefreshError('');
          })
        : undefined;
    void refresh(!!linkedItem);
    const timer = source === 'personal' ? undefined : setInterval(() => void refresh(), activityRefreshMs);
    return () => {
      unsubscribe?.();
      clearInterval(timer);
    };
  }, [source, refresh, linkedItem]);

  const items = (activity?.items ?? []).filter((item) => {
    if (view === 'tasks') return !!item.myAction;
    if (view === 'submissions')
      return (item.kind === 'submission' || item.kind === 'conflict') && item.authoredByMe !== false;
    if (source !== 'personal') return true;
    return (
      item.kind === 'bounty' &&
      (filter === 'authored'
        ? item.authoredByMe
        : item.assignedToMe && (!openAssigned || item.state !== 'closed'))
    );
  });
  const matches = term
    ? items.filter((item) =>
        [item.title, item.body, item.recentReply, item.curatorReply, '#' + item.number].some((text) =>
          text?.toLocaleLowerCase().includes(term),
        ),
      )
    : items;
  const error = refreshError || activity?.error;
  const stale = activity?.stale || !!refreshError;
  const meta = activity?.refreshedAt
    ? (stale ? 'GitHub 暂时不可读 · 上次刷新 ' : '最近刷新 ') + when(activity.refreshedAt)
    : '';
  const unavailable = !!error && !activity?.refreshedAt;
  const fromList = items.find((i) => i.number === selected);
  const direct = linkedQuestion?.item?.number === selected ? linkedQuestion.item : undefined;
  const selectedItem =
    direct && (!fromList || (direct.updatedAt ?? '') > (fromList.updatedAt ?? '')) ? direct : fromList;
  const repo = 'https://github.com/' + home.team?.repo;
  const [desc, title, hint] = pages[view];
  const filterName = filters[filter as keyof typeof filters] ?? '全部';
  const checked = term ? '已在「' + filterName + '」团队问题中搜索「' + query.trim() + '」。' : '';
  const refreshButton = (
    <Button icon="refresh" pending={refreshing} action={() => void refresh()}>
      刷新
    </Button>
  );
  return (
    <>
      <Heading title={labels[view]} desc={desc}>
        {view === 'bounties' ? (
          <AskTeam kind="primary" checked={checked} onSubmitted={() => void refresh(true)} />
        ) : view === 'reviews' ? (
          <div className="actions">
            <External url={repo + '/pulls'}>查看仓库全部 PR</External>
            {refreshButton}
          </div>
        ) : (
          refreshButton
        )}
      </Heading>
      {view === 'bounties' && (
        <div className="activity-toolbar flex flex-wrap items-center">
          <div className="filters" role="group" aria-label="团队问题筛选">
            {Object.entries(filters).map(([key, label]) => (
              <button
                key={key}
                ref={filter === key ? selectedFilter : undefined}
                aria-pressed={filter === key}
                onClick={() => go('/bounties?filter=' + key)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="search"
            aria-label="搜索团队问题"
            placeholder="搜当前列表的标题、内容或编号"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {refreshButton}
        </div>
      )}
      <div className="activity-list-status">
        <div className={'activity-refresh meta ' + (stale ? 'warning' : '')}>
          <span style={{ visibility: refreshing ? 'hidden' : undefined }}>{meta}</span>
          <span role="status">{refreshing && '正在刷新列表…'}</span>
        </div>
        {view === 'bounties' && (
          <label
            className="checkbox-choice"
            style={{ visibility: filter === 'assigned' ? undefined : 'hidden' }}
          >
            <input
              type="checkbox"
              checked={openAssigned}
              onChange={(e) => setOpenAssigned(e.target.checked)}
            />
            <span>仅看开放问题</span>
          </label>
        )}
      </div>
      {error && (
        <p className="error" role="status">
          {error}
        </p>
      )}
      {matches.length ? (
        <div className="item-list">
          {matches.map((a) => (
            <button
              type="button"
              key={a.url}
              className="row-action"
              data-act="activity-item"
              onClick={() => setSelected(a.number)}
            >
              <span>
                <strong>{a.title}</strong>
                <small>
                  {activityKinds[a.kind]} #{a.number}
                  {a.author && '　@' + a.author}　{a.next}
                </small>
              </span>
              <span className="row-end">
                <ActivityStatus state={a.state} /> <Icon name="right" />
              </span>
            </button>
          ))}
        </div>
      ) : activity || !refreshing ? (
        <Empty
          icon={unavailable ? 'refresh' : view === 'bounties' ? 'bounty' : view}
          title={unavailable ? '暂时无法加载列表' : term ? '当前列表没有匹配的问题' : title}
          hint={
            unavailable
              ? '请检查 GitHub 连接后刷新。'
              : term
                ? '可以换个关键词，或点「向团队提问」，请做过这件事的同事帮忙确认。'
                : hint
          }
        >
          {term && <Button action={() => setQuery('')}>清除搜索</Button>}
          {!unavailable && view === 'submissions' && (
            <Button action={() => go('/drafts')}>去待分享查看草稿</Button>
          )}
        </Empty>
      ) : null}
      {activity?.limited && (
        <div className="actions">
          <p className="meta">历史记录最多显示 100 条，另含开放的人工待办</p>
          {view === 'bounties' && /^#?[1-9]\d*$/.test(query.trim()) && (
            <Button
              action={() =>
                go(
                  '/bounties?filter=' + encodeURIComponent(filter) + '&item=' + query.trim().replace('#', ''),
                )
              }
            >
              按编号打开团队问题
            </Button>
          )}
          <External
            kind="link"
            url={
              repo +
              (view === 'reviews' || view === 'submissions' ? '/pulls?q=' : '/issues?q=') +
              encodeURIComponent(
                [
                  view === 'reviews' || view === 'submissions' ? 'is:pr' : 'is:issue',
                  'label:project:' + home.team?.projectId,
                  view === 'reviews'
                    ? 'is:open label:needs-human'
                    : view === 'submissions'
                      ? 'author:@me'
                      : 'label:bounty',
                  filter === 'assigned' ? 'assignee:@me' : filter === 'authored' ? 'author:@me' : '',
                  filter === 'assigned' && openAssigned ? 'is:open' : '',
                  query.trim(),
                ]
                  .filter(Boolean)
                  .join(' '),
              )
            }
          >
            在 GitHub 查看列表
          </External>
        </div>
      )}
      {selected && selected === linkedItem && !selectedItem && linkedQuestion?.error && (
        <Modal
          title={'团队问题 #' + selected}
          close={() => setSelected(null)}
          actions={
            <>
              <Button action={() => setSelected(null)}>关闭详情</Button>
              <External url={repo + '/issues/' + selected}>在 GitHub 中查看 Issue</External>
            </>
          }
        >
          <p role="alert">{linkedQuestion.error}</p>
        </Modal>
      )}
      {selectedItem && (
        <ActivityDetail
          item={selectedItem}
          refreshing={refreshing}
          stale={stale}
          review={view === 'reviews'}
          close={() => setSelected(null)}
        />
      )}
    </>
  );
}
