import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { activityRefreshMs, type ActivitySnapshot, type ActivitySource } from '../shared';
import { api, errorText, labels, states, when } from './model';
import { Button, Empty, External, Heading, Modal, Status } from './ui';
import { useWorkbench } from './workbench';
import { markdown } from './markdown';
import { AskTeam } from './AskTeam';
import { Icon } from './Icon';

type Activity = ActivitySnapshot['items'][number];
const filters = { all: '全部', authored: '我发起的', assigned: '分派给我' };
const pages = {
  tasks: ['当前需要你回复、修改或验证的事项', '目前没有待办', '需要你处理的问题或投稿会出现在这里。'],
  submissions: ['你在当前知识库提交的 PR', '暂无投稿', '在「待分享」确认分享后，可以在这里跟踪投稿。'],
  bounties: [
    '团队在 GitHub 征集答案和验证证据的问题',
    '此列表暂无问题',
    '遇到知识库没有覆盖的问题时，可以向团队提问。',
  ],
  reviews: [
    'Curator 交给维护者审阅的投稿 PR',
    '暂无待审阅投稿',
    'Curator 标记需要维护者审阅的投稿会出现在这里。',
  ],
};
function ActivityStatus({ state }: { state: Activity['state'] }) {
  const tone = ['changes-requested', 'clarification', 'maintainer', 'review'].includes(state) ? 'warning'
    : ['merged', 'answered', 'organized', 'reviewed'].includes(state) ? 'success' : 'neutral';
  return <Status tone={tone}>{states[state] || state}</Status>;
}

export function ActivityDetail({ item, review, close }: { item: Activity; review: boolean; close(): void }) {
  const { run } = useWorkbench();
  const submission = item.kind === 'submission';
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
          <Button action={close}>关闭</Button>
          <External url={item.url} kind={item.entryUrl || review ? 'secondary' : 'primary'}>{review ? '在 GitHub 审阅并合并' : submission ? '打开投稿 PR' : '打开团队问题'}</External>
          {item.entryUrl && (
            <External kind={review ? 'secondary' : 'primary'} url={item.entryUrl}>
              打开正式条目
            </External>
          )}
          {submission && review && (
            <External kind="primary" url={item.url + '/files'}>
              在 GitHub 查看改动
            </External>
          )}
        </>
      }
    >
      <p className="meta">
        {submission ? '投稿 PR' : '团队提问'} #{item.number}
        {item.author && '　@' + item.author}
      </p>
      <ActivityStatus state={item.state} />
      <p>{item.next}</p>
      {!!item.assignees?.length && <p>负责人　{item.assignees.join(', ')}</p>}
      {section('问题详情', item.body)}
      {section('Curator 处理结果', item.curatorReply)}
      {item.recentReply !== item.curatorReply && section('最近回复', item.recentReply)}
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
  const filter = new URLSearchParams(search).get('filter') || 'all';
  const source = view === 'reviews' || (view === 'bounties' && filter === 'all') ? view : 'personal';
  return <ActivityPage key={view + ':' + source} view={view} filter={filter} source={source} />;
}

function ActivityPage({ view, filter, source }: { view: keyof typeof pages; filter: string; source: ActivitySource }) {
  const { go, home } = useWorkbench();
  const { search } = useLocation();
  const [selected, setSelected] = useState(() => Number(new URLSearchParams(search).get('item')) || null);
  const [activity, setActivity] = useState<ActivitySnapshot | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [refreshing, setRefreshing] = useState(true);

  const refresh = useCallback(async (afterPending = false) => {
    setRefreshing(true);
    try {
      setActivity(await api.refreshActivity(source, afterPending));
      setRefreshError('');
    } catch (err) {
      setRefreshError(errorText(err));
    } finally {
      setRefreshing(false);
    }
  }, [source]);

  useEffect(() => {
    const unsubscribe = source === 'personal' ? api.onPersonalActivity(result => {
      setActivity(result);
      setRefreshError('');
    }) : undefined;
    void api.activityCache(source).then(cached => setActivity(current => current ?? cached)).catch(() => {});
    void refresh();
    const timer = source === 'personal' ? undefined : setInterval(() => void refresh(), activityRefreshMs);
    return () => { unsubscribe?.(); clearInterval(timer); };
  }, [source, refresh]);

  const items = (activity?.items ?? []).filter(item => {
    if (view === 'tasks') return !!item.myAction;
    if (view === 'submissions') return item.kind === 'submission';
    if (source !== 'personal') return true;
    return item.kind === 'bounty' && (filter === 'authored' ? item.authoredByMe : item.assignedToMe);
  });
  const error = refreshError || activity?.error;
  const stale = activity?.stale || !!refreshError;
  const meta = activity?.refreshedAt
    ? (stale ? 'GitHub 暂时不可读 · 上次刷新 ' : '最近刷新 ') + when(activity.refreshedAt)
    : '';
  const unavailable = !!error && !activity?.refreshedAt;
  const selectedItem = items.find((i) => i.number === selected);
  const repo = 'https://github.com/' + home.team?.repo;
  const [desc, title, hint] = pages[view];
  const refreshButton = <Button icon="refresh" action={() => void refresh()}>刷新</Button>;
  return (
    <>
      <Heading title={labels[view]} desc={desc}>
        {view === 'bounties' ? (
          <AskTeam kind="primary" onSubmitted={() => void refresh(true)} />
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
        <div className="activity-toolbar flex flex-wrap items-center justify-between">
          <div className="filters" role="group" aria-label="团队问题筛选">
            {Object.entries(filters).map(([key, label]) => (
              <button key={key} aria-pressed={filter === key} onClick={() => go('/bounties?filter=' + key)}>
                {label}
              </button>
            ))}
          </div>
          {refreshButton}
        </div>
      )}
      {(meta || refreshing) && <p className={'meta ' + (stale ? 'warning' : '')}>
        {meta}{meta && refreshing && ' · '}
        {refreshing && <span role="status">正在刷新列表…</span>}
      </p>}
      {error && (
        <p className="error" role="status">
          {error}
        </p>
      )}
      {items.length ? (
        <div className="item-list">
          {items.map((a) => (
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
                  {a.kind === 'submission' ? '投稿 PR' : '团队提问'} #{a.number}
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
          title={unavailable ? '暂时无法加载列表' : title}
          hint={unavailable ? '请检查 GitHub 连接后刷新。' : hint}
        />
      ) : null}
      {activity?.limited && (
        <div className="actions">
          <p className="meta">显示最多 100 条</p>
          <External
            kind="link"
            url={
              repo +
              (view === 'reviews'
                ? '/pulls?q=is%3Apr+is%3Aopen+label%3Asuperwiki-review'
                : '/issues?q=is%3Aissue+label%3Abounty')
            }
          >
            在 GitHub 查看列表
          </External>
        </div>
      )}
      {selectedItem && (
        <ActivityDetail item={selectedItem} review={view === 'reviews'} close={() => setSelected(null)} />
      )}
    </>
  );
}
