import { useEffect, useRef, useState } from 'react';
import { ActivityRows } from './Activity';
import { AskTeam } from './AskTeam';
import { DraftPreview, type Preview } from './DraftPreview';
import { SessionDraftPrompt } from './SessionDraftPrompt';
import { api } from './model';
import { HomeQuestion } from './HomeQuestion';
import { Icon } from './Icon';
import { Button, CopyPrompt, Heading, isSearchShortcut, useTabs } from './ui';
import { useWorkbench } from './workbench';
import './project-home.css';

const workflows = [
  {
    title: '查团队经验',
    hint: '按关键词找做法',
    icon: 'book',
    steps: ['用任务关键词搜索知识库', '阅读原文，核对适用条件和版本'],
    action: '查看知识库',
    to: '/knowledge',
    agentHint: '复制到当前任务的 Agent 对话里。',
    prompt:
      '用 SuperWiki 帮我查查团队有没有做过类似的事。读原文，说明哪些做法适用于当前任务，并附上对应版本的链接。如果任务还不清楚，先问我。',
  },
  {
    title: '分享我的做法',
    hint: '记下这次管用的办法',
    icon: 'rename',
    steps: [
      '把刚验证过的做法整理成一条经验',
      '在「待分享」中刷新，预览这条经验',
      '确认分享后，在「我的分享」查看进度',
    ],
    action: '打开待分享',
    to: '/drafts',
    agentHint: '复制到刚刚验证过这个做法的 Agent 对话里。',
    prompt:
      '用 SuperWiki 把刚验证的做法写成待分享草稿，说明适用条件、步骤和实测结果。告诉我草稿标题，我会在「待分享」预览并提交。',
  },
  {
    title: '向同事提问',
    hint: '请同事帮忙验证',
    icon: 'bounty',
    steps: [
      '在「团队问答」中查找已有讨论',
      '如果问题还没解决，写明想请同事验证什么',
      '收到回复后，在自己的环境里验证',
    ],
    action: '打开团队问答',
    to: '/bounties',
    agentHint: '复制到遇到这个问题的 Agent 对话里。',
    prompt:
      '用 SuperWiki 帮我把遇到的问题整理成给同事的提问。请结合已有讨论，选择回复相关 Issue 或创建团队提问，发来讨论链接。',
  },
];

function WorkflowDetail({ flow }: { flow: (typeof workflows)[number] }) {
  const { go } = useWorkbench();
  return (
    <div className="workflow-content">
      <div className="workflow-desktop">
        <h3>桌面操作步骤</h3>
        <ol className="workflow-steps" aria-label={flow.title + '的步骤'}>
          {flow.steps.map((step, index) => (
            <li key={step}>
              <span className="step-number" aria-hidden="true">
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
        <button type="button" className="primary" onClick={() => go(flow.to)}>
          {flow.action}
          <Icon name="right" />
        </button>
      </div>
      <div className="workflow-prompts">
        <h3>复制到你的编程助手</h3>
        <p className="workflow-agent-hint">{flow.agentHint}</p>
        <blockquote>{flow.prompt}</blockquote>
        <CopyPrompt text={flow.prompt} kind="secondary" />
      </div>
    </div>
  );
}

function QuickStart() {
  const { active, tabProps } = useTabs(workflows.length);
  return (
    <section id="quick-start">
      <h2 className="home-quick-title">快速开始</h2>
      <div className="home-workflows">
        <div className="workflow-tabs" role="tablist" aria-label="快速开始">
          {workflows.map((flow, index) => {
            const id = 'workflow-' + flow.icon;
            return (
              <button
                key={id}
                type="button"
                {...tabProps(index)}
                id={id}
                className="workflow-toggle"
                aria-label={flow.title}
                aria-describedby={id + '-hint'}
                aria-controls={id + '-detail'}
              >
                <span className="workflow-icon">
                  <Icon name={flow.icon} />
                </span>
                <span className="workflow-caption">
                  {flow.title}
                  <small id={id + '-hint'}>{flow.hint}</small>
                </span>
              </button>
            );
          })}
        </div>
        <div className="workflow-panels">
          {workflows.map((flow, index) => (
            <section
              key={flow.icon}
              role="tabpanel"
              id={'workflow-' + flow.icon + '-detail'}
              aria-labelledby={'workflow-' + flow.icon}
              aria-hidden={active !== index}
              inert={active !== index}
            >
              <WorkflowDetail flow={flow} />
            </section>
          ))}
        </div>
      </div>
    </section>
  );
}

function HomeSearch() {
  const { go, busy, chat } = useWorkbench();
  const [asking, setAsking] = useState(false);
  const [query, setQuery] = useState('');
  const [offerQuery, setOfferQuery] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  function switchMode(next: boolean) {
    const term = query.trim();
    if (next && term) {
      if (!chat.draft) chat.setDraft(term);
      setOfferQuery(!!chat.draft && !chat.draft.includes(term));
    }
    setAsking(next);
    requestAnimationFrame(() => container.current?.querySelector<HTMLElement>('input,textarea')?.focus());
  }
  const mac = navigator.platform.startsWith('Mac');
  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if (!isSearchShortcut(event, 'k')) return;
      event.preventDefault();
      const focus = () => {
        const input = container.current?.querySelector('input');
        input?.focus();
        input?.select();
      };
      if (asking) {
        setAsking(false);
        requestAnimationFrame(focus);
      } else focus();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [asking]);
  return (
    <div className="home-composer" ref={container}>
      {asking ? (
        <HomeQuestion />
      ) : (
        <form
          role="search"
          className="home-search"
          onSubmit={(event) => {
            event.preventDefault();
            const term = query.trim();
            go('/knowledge?q=' + encodeURIComponent(term));
          }}
        >
          <Icon name="search" />
          <input
            type="search"
            aria-label="搜索团队知识"
            aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
            placeholder="搜索团队知识或粘贴 Wiki 链接"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd aria-hidden="true">{mac ? '⌘ K' : 'Ctrl K'}</kbd>
          <Button type="submit" kind="primary" disabled={busy}>
            搜索
          </Button>
        </form>
      )}
      {asking && offerQuery && !chat.draft.includes(query.trim()) && (
        <div className="home-transfer">
          <span role="status">已保留未发送的消息</span>
          <Button
            kind="link"
            icon="plus"
            action={() => {
              chat.setDraft([chat.draft, query.trim()].filter(Boolean).join('\n'));
              setOfferQuery(false);
              container.current?.querySelector('textarea')?.focus();
            }}
          >
            追加搜索内容
          </Button>
        </div>
      )}
      <p className="home-mode-hint" role="status">
        {asking ? 'Agent 可查知识，按要求创建 Issue 或提交 PR。' : '在本地快照中搜索标题和正文。'}{' '}
        「向团队提问」先写草稿，再发 Issue。
      </p>
      <div className="home-shortcuts">
        <div role="group" aria-label="输入方式">
          <button type="button" aria-pressed={!asking} onClick={() => switchMode(false)}>
            <Icon name="search" />
            搜索知识库
          </button>
          <button type="button" aria-pressed={asking} onClick={() => switchMode(true)}>
            <Icon name="conversation" />问 Agent 助手
          </button>
        </div>
        <AskTeam icon="bounty" kind="link" question={(asking ? chat.draft : query).trim()} />
      </div>
    </div>
  );
}

function HomeInbox() {
  const {
    go,
    pending: { tasks, stale, drafts, draftWarning },
    shares,
    busy,
    run,
  } = useWorkbench();
  const [session, setSession] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  return (
    <>
      <section className="home-inbox" aria-labelledby="home-tasks">
        <header>
          <h2 id="home-tasks">我的待办 {tasks && <span className="heading-count">{tasks.length}</span>}</h2>
          <Button kind="link" action={() => go('/tasks')}>
            全部待办 <Icon name="arrow" />
          </Button>
        </header>
        {stale && (
          <p className="warning" role="status">
            {tasks?.length ? '未能更新，以下为上次读取的待办。' : '暂时无法更新待办，请打开待办列表重试。'}
          </p>
        )}
        {!!tasks?.length ? (
          <ActivityRows items={tasks.slice(0, 3)} select={(number) => go('/tasks?item=' + number)} />
        ) : (
          !stale && (
            <p className="muted" role="status">
              {tasks ? '目前没有待办。' : '正在读取待办…'}
            </p>
          )
        )}
      </section>
      <section className="home-inbox" aria-labelledby="home-drafts">
        <header>
          <h2 id="home-drafts">待分享 {drafts && <span className="heading-count">{drafts.length}</span>}</h2>
          <div className="actions">
            <Button kind="link" icon="conversation" label="整理单个会话" action={() => setSession(true)}>
              整理会话
            </Button>
            {!!drafts && drafts.length > 3 && (
              <Button kind="link" action={() => go('/drafts')}>
                查看全部草稿
              </Button>
            )}
          </div>
        </header>
        {draftWarning && (
          <p className="warning" role="status">
            部分草稿暂时无法读取，请在「待分享」中刷新。
          </p>
        )}
        {!!drafts?.length ? (
          <div className="record-list">
            {drafts.slice(0, 3).map((draft) => {
              const publishing = shares.some((s) => s.file === draft.file && !s.error && !s.result);
              return (
                <div className="home-draft" key={draft.file}>
                  <button
                    type="button"
                    className="row-action"
                    onClick={() => go('/drafts?file=' + encodeURIComponent(draft.file))}
                  >
                    <span className="record-icon" data-kind="draft">
                      <Icon name="drafts" />
                    </span>
                    <span className="record-caption" title={draft.id}>
                      <strong>{draft.title}</strong>
                    </span>
                  </button>
                  <Button
                    kind="link"
                    icon="reviews"
                    disabled={busy || publishing}
                    action={() => run(async () => setPreview(await api.preview(draft.file)))}
                  >
                    {publishing ? '分享中…' : '预览分享'}
                  </Button>
                </div>
              );
            })}
          </div>
        ) : (
          !draftWarning && (
            <p className="muted" role="status">
              {drafts ? '暂无待分享草稿。可以从会话整理经验，或在「待分享」中新建。' : '正在读取草稿…'}
            </p>
          )
        )}
      </section>
      {session && <SessionDraftPrompt close={() => setSession(false)} />}
      <DraftPreview preview={preview} close={() => setPreview(null)} backLabel="返回首页" />
    </>
  );
}

export function ProjectHome() {
  const {
    home,
    pending: { tasks, drafts, stale, draftWarning },
  } = useWorkbench();
  const [guide, setGuide] = useState<boolean>();
  const showGuide = guide ?? (tasks?.length === 0 && drafts?.length === 0 && !stale && !draftWarning);
  return (
    <div className="project-home">
      <Heading
        title="团队知识库"
        besideTitle={<span className="home-scope">{home.team?.title || home.project?.projectId}</span>}
      >
        <button
          type="button"
          className="link home-guide"
          aria-expanded={showGuide}
          onClick={() => setGuide(!showGuide)}
        >
          <Icon name="book" />
          {showGuide ? '收起快速开始' : '快速开始'}
        </button>
      </Heading>
      <HomeSearch />
      {showGuide && <QuickStart />}
      <HomeInbox />
    </div>
  );
}
