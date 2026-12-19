import { useCallback, useRef, useState } from 'react';
import type { activityLoader } from './loaders';
import { useLoaderData, useLocation } from 'react-router-dom';
import {
  activityItems,
  bountyFilters,
  githubListPath,
  searchActivities,
  selectedActivity,
  taskKinds,
  type ActivityItem as Activity,
  type ActivityView,
  type TaskKind,
} from './activity-list';
import { SubmissionDetail } from './SubmissionDetail';
import { useActivity } from './useActivity';
import { api, errorText, labels, states } from './model';
import { Button, CompactTime, CopyPrompt, Empty, External, Heading, Modal, Status } from './ui';
import { useWorkbench } from './workbench';
import { markdown } from './markdown';
import { AskTeam } from './AskTeam';
import { Icon } from './Icon';
import { useSelectionMarker } from './useSelectionMarker';

const activityKinds = { submission: '分享 PR', bounty: '团队提问', conflict: '争议 Issue' };
const activityIcons = { submission: 'git', bounty: 'bounty', conflict: 'warning' };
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
  teamTasks: [
    '认领后在「我的待办」继续处理，PR 审阅在 GitHub 完成',
    '暂无待认领事项',
    '需要团队接手的 Issue 和 PR 会出现在这里。',
  ],
};
function ActivityStatus({ item }: { item: Activity }) {
  const { state } = item;
  const tone = ['changes-requested', 'review'].includes(state)
    ? 'warning'
    : ['approved', 'merged', 'closed'].includes(state)
      ? 'success'
      : 'neutral';
  let label = states[state] || state;
  if (item.myAction && item.kind === 'bounty' && state === 'assigned') label = '待我验证';
  if (item.myAction && state === 'changes-requested') label = '需要我修改';
  return <Status tone={tone}>{label}</Status>;
}

function ActivityDetail({
  item,
  review,
  personal,
  onChange,
  close,
  refreshing,
  stale,
}: {
  item: Activity;
  review: boolean;
  personal: boolean;
  onChange(): Promise<void>;
  refreshing?: boolean;
  stale?: boolean;
  close(): void;
}) {
  const { run, busy } = useWorkbench();
  const [failure, setFailure] = useState('');
  const [recipient, setRecipient] = useState('');
  const transferable = personal && item.transferable;
  function change(action: 'claim' | 'finish' | 'release' | 'transfer') {
    run(async () => {
      try {
        setFailure('');
        await api.changeTask(
          item.number,
          action,
          action === 'transfer' ? recipient.trim() : undefined,
          item.updatedAt,
        );
        close();
        await onChange();
      } catch (error) {
        setFailure(errorText(error));
        await onChange();
      }
    });
  }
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
      focusBody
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
          {review && !(submission && item.authoredByMe) && (
            <Button disabled={busy || refreshing || stale} action={() => change('claim')}>
              认领
            </Button>
          )}
          {personal && item.kind === 'bounty' && (
            <Button disabled={busy || refreshing || stale} action={() => change('finish')}>
              已回复，交回自动处理
            </Button>
          )}
          {transferable && (
            <Button disabled={busy || refreshing || stale} action={() => change('release')}>
              退出分派
            </Button>
          )}
          <Button action={close}>关闭详情</Button>
          <External url={item.url} kind={item.entryUrl && !review ? 'secondary' : 'primary'}>
            {review && submission
              ? '在 GitHub 中审阅'
              : submission
                ? '打开分享 PR'
                : '在 GitHub 中查看 Issue'}
          </External>
          {item.entryUrl && (
            <External kind="secondary" url={item.entryUrl}>
              打开合入内容
            </External>
          )}
        </>
      }
    >
      <div className="activity-detail-meta meta">
        <span className="record-icon" data-kind={item.kind}>
          <Icon name={activityIcons[item.kind]} />
        </span>
        {activityKinds[item.kind]} #{item.number}
        {item.author && '　@' + item.author}
        <ActivityStatus item={item} />
      </div>
      {failure && (
        <p role="alert" className="error">
          {failure}
        </p>
      )}
      {transferable && (
        <form
          className="actions flex flex-wrap items-center gap-2 my-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (recipient.trim() && !busy && !refreshing && !stale) change('transfer');
          }}
        >
          <input
            aria-label="接收人 GitHub 账号"
            placeholder="接收人 GitHub 账号"
            value={recipient}
            onChange={(event) => setRecipient(event.target.value)}
          />
          <Button
            disabled={busy || refreshing || stale || !recipient.trim()}
            action={() => change('transfer')}
          >
            转交
          </Button>
        </form>
      )}
      {submission && <SubmissionDetail key={item.number + ':' + item.head + ':' + item.state} item={item} />}
      {item.state !== 'merged' && <p className="activity-next">{item.next}</p>}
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

export function ActivityRows({ items, select }: { items: Activity[]; select(number: number): void }) {
  return (
    <div className="record-list">
      {items.map((a) => (
        <button
          type="button"
          key={a.url}
          className="row-action"
          data-act="activity-item"
          onClick={() => select(a.number)}
        >
          <span className="record-icon" data-kind={a.kind}>
            <Icon name={activityIcons[a.kind]} />
          </span>
          <span className="record-caption">
            <strong>{a.title}</strong>
            <small>
              <span>
                {activityKinds[a.kind]} #{a.number}
              </span>
              {a.author && <span>@{a.author}</span>}
              <span>{a.next}</span>
            </small>
          </span>
          <span className="row-end">
            <ActivityStatus item={a} /> <Icon name="right" />
          </span>
        </button>
      ))}
    </div>
  );
}

function emptyMessage(view: ActivityView, unavailable: boolean, searching: boolean, kind: TaskKind) {
  if (unavailable) return { icon: 'refresh', title: '暂时无法加载列表', hint: '请检查 GitHub 连接后刷新。' };
  if (searching && view !== 'bounties')
    return {
      icon: 'search',
      title: '没有匹配的记录',
      hint: '换个关键词，或清除搜索查看当前列表。',
    };
  if (searching)
    return {
      icon: 'bounty',
      title: '当前列表没有匹配的问题',
      hint: '可以换个关键词，或点「向团队提问」，请做过这件事的同事帮忙确认。',
    };
  const [, title, hint] = pages[view];
  return {
    icon: view === 'bounties' ? 'bounty' : view === 'teamTasks' ? 'reviews' : view,
    title: kind === '全部' ? title : '暂无' + kind + '待办',
    hint,
  };
}

export function ActivityList() {
  const { pathname, search } = useLocation();
  const view = pathname.slice(1) as ActivityView;
  const mark = useSelectionMarker('horizontal');
  const restoreFocus = useRef(false);
  // Changing the route replaces the list and its buttons. Only restore focus
  // when it was inside the filter group, never on entry from another page.
  const selectedFilter = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      const unmark = mark(button);
      if (restoreFocus.current) button.focus({ preventScroll: true });
      return () => {
        restoreFocus.current = !!button.parentElement?.matches(':focus-within');
        unmark?.();
      };
    },
    [mark],
  );
  return <ActivityPage key={pathname + search} view={view} selectedFilter={selectedFilter} />;
}

function ActivityPage({
  view,
  selectedFilter,
}: {
  view: ActivityView;
  selectedFilter: React.RefCallback<HTMLButtonElement>;
}) {
  const { go, home } = useWorkbench();
  const { filter, source, linkedItem, linkedQuestion, cached } = useLoaderData<typeof activityLoader>();
  const [openAssigned, setOpenAssigned] = useState(false);
  const [selected, setSelected] = useState(linkedItem);
  const [query, setQuery] = useState('');
  const search = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<TaskKind>('全部');
  const { activity, refresh, refreshing, error, stale } = useActivity(source, cached, !!linkedItem);
  const taskPage = view === 'tasks' || view === 'teamTasks';
  const items = activityItems(activity, view, kind, filter, openAssigned);
  const term = query.trim();
  const matches = searchActivities(items, term);
  const selectedItem = selectedActivity(items, selected, linkedQuestion?.item);
  const refreshedAt = activity?.refreshedAt;
  const unavailable = !!error && !activity?.refreshedAt;
  const repo = 'https://github.com/' + home.team?.repo;
  const [desc] = pages[view];
  const filterName = bountyFilters[filter];
  const checked = term ? '已在「' + filterName + '」团队问题中搜索「' + term + '」。' : '';
  const refreshButton = (
    <Button icon="refresh" pending={refreshing} action={() => void refresh()}>
      刷新
    </Button>
  );
  return (
    <>
      <Heading title={labels[view]} count={activity && !unavailable ? matches.length : undefined} desc={desc}>
        <div className="activity-actions actions">
          <span className="activity-refresh meta" role="status">
            {refreshing
              ? '正在刷新列表…'
              : !stale &&
                refreshedAt && (
                  <>
                    刷新于 <CompactTime value={refreshedAt} />
                  </>
                )}
          </span>
          {refreshButton}
          {view === 'bounties' && (
            <AskTeam kind="primary" checked={checked} onSubmitted={() => void refresh(true)} />
          )}
        </div>
      </Heading>
      <div className="activity-toolbar">
        {taskPage && (
          <div className="filters" role="group" aria-label="待办类型">
            {taskKinds.map((key) => (
              <button
                type="button"
                key={key}
                ref={kind === key ? selectedFilter : undefined}
                aria-pressed={kind === key}
                onClick={() => setKind(key)}
              >
                {key}
              </button>
            ))}
          </div>
        )}
        {view === 'bounties' && (
          <div className="filters" role="group" aria-label="团队问题筛选">
            {Object.entries(bountyFilters).map(([key, label]) => (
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
        )}
        {view === 'bounties' && filter === 'assigned' && (
          <label className="checkbox-choice">
            <input
              type="checkbox"
              checked={openAssigned}
              onChange={(e) => setOpenAssigned(e.target.checked)}
            />
            <span>仅看开放问题</span>
          </label>
        )}
        <label className="workbench-search">
          <Icon name="search" />
          <input
            ref={search}
            type="search"
            aria-label={view === 'bounties' ? '搜索团队问题' : '搜索' + labels[view]}
            placeholder="搜标题、内容或编号"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {(error || (stale && refreshedAt)) && (
        <div className="activity-warning" role="status">
          <Icon name="warning" />
          <div>
            {stale && refreshedAt && (
              <p>
                GitHub 暂时不可读 · 上次刷新 <CompactTime value={refreshedAt} />
              </p>
            )}
            {error && <p className="error">{error}</p>}
          </div>
        </div>
      )}
      {matches.length ? (
        <ActivityRows items={matches} select={setSelected} />
      ) : activity || !refreshing ? (
        <Empty {...emptyMessage(view, unavailable, !!term, kind)}>
          {term && (
            <Button
              action={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              清除搜索
            </Button>
          )}
          {unavailable && (
            <Button disabled={refreshing} action={() => void refresh(true)}>
              重新加载
            </Button>
          )}
          {!unavailable && !term && kind === '全部' && view === 'tasks' && (
            <Button action={() => go('/teamTasks')}>查看团队待认领事项</Button>
          )}
          {!unavailable && !term && kind === '全部' && view === 'teamTasks' && (
            <Button action={() => go('/tasks')}>返回我的待办</Button>
          )}
          {!unavailable && !term && view === 'submissions' && (
            <Button action={() => go('/drafts')}>去待分享查看草稿</Button>
          )}
        </Empty>
      ) : (
        <p className="list-progress" role="status">
          正在读取 GitHub 记录…
        </p>
      )}
      {!taskPage && home.team && activity?.limited && (
        <footer className="list-footer actions">
          <p className="meta">历史记录最多显示 100 条，另含开放的人工待办</p>
          {view === 'bounties' && /^#?[1-9]\d*$/.test(term) && (
            <Button
              action={() =>
                go('/bounties?filter=' + encodeURIComponent(filter) + '&item=' + term.replace('#', ''))
              }
            >
              按编号打开团队问题
            </Button>
          )}
          <External url={repo + githubListPath(home.team.projectId, view, filter, openAssigned, term)}>
            在 GitHub 查看列表
          </External>
        </footer>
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
          review={view === 'teamTasks'}
          personal={view === 'tasks'}
          onChange={() => refresh(true)}
          close={() => setSelected(null)}
        />
      )}
    </>
  );
}
