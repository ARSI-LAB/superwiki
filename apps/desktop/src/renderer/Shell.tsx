import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Navigate,
  Outlet,
  parsePath,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useRouteLoaderData,
} from 'react-router-dom';
import type { DesktopUpdateStatus, SessionDraftSource, ShareStatus, Workspace } from '../shared';
import { DesktopUpdater } from './DesktopUpdater';
import type { ActivityItem } from './activity-list';
import type { DraftSummary, SummaryTask } from './workbench';
import type { draftsLoader } from './loaders';
import { api, errorText, labels, pendingDrafts, type ProjectView } from './model';
import { WorkbenchContext } from './workbench';
import { useChatSession } from './useChatSession';
import { Icon } from './Icon';
import { Button, useCompactWindow } from './ui';
import { keepCurrentVisible, useSelectionMarker } from './useSelectionMarker';
import { SkillUpdatePrompt } from './ProjectSkill';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ShareIndicator } from './ShareIndicator';
import { useAutomationStatus, runningLabel, unavailableLabel } from './useAutomationStatus';

function draftSummaries({ drafts, warnings }: Awaited<ReturnType<typeof api.draftListing>>) {
  return { files: drafts.map(({ file, id, title }) => ({ file, id, title })), warning: warnings.length > 0 };
}

function usePendingDrafts(
  dir: string | undefined,
  shares: ShareStatus[],
  lastReview: string | undefined,
  generating: boolean,
) {
  const listing = useRouteLoaderData<typeof draftsLoader>('drafts');
  const [{ files, warning }, setDrafts] = useState<{ files?: DraftSummary[]; warning: boolean }>({
    warning: false,
  });
  const pending = useRef<ReturnType<typeof api.draftListing> | null>(null);
  const submitted = shares.filter((share) => share.result).length;
  useEffect(() => {
    if (!dir || generating) return;
    function refresh() {
      const request = api.draftListing();
      pending.current = request;
      void request
        .then((listing) => {
          if (pending.current !== request) return;
          pending.current = null;
          setDrafts(draftSummaries(listing));
        })
        .catch(() => {
          if (pending.current !== request) return;
          pending.current = null;
          setDrafts((previous) => ({ ...previous, warning: true }));
        });
    }
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      pending.current = null;
      window.removeEventListener('focus', refresh);
    };
  }, [dir, lastReview, generating, submitted]);
  useEffect(() => {
    if (!listing) return;
    // A new page snapshot supersedes any background read started before an edit.
    pending.current = null;
    setDrafts(draftSummaries(listing));
  }, [listing]);
  return { drafts: files && pendingDrafts(files, shares), draftWarning: warning };
}

export function Shell() {
  const home = useLoaderData() as Workspace;
  const project = home.project;
  return (
    <WorkbenchShell
      key={JSON.stringify([home.team?.repo, home.team?.projectId, project?.dir, project?.memberLogin])}
      home={home}
    />
  );
}

const sidebarKey = 'superwiki.sidebarCollapsed';

function WorkbenchShell({ home }: { home: Workspace }) {
  const chat = useChatSession(
    JSON.stringify([
      'agent-draft',
      home.team?.repo,
      home.team?.projectId,
      home.project?.dir,
      home.project?.memberLogin,
    ]),
  );
  const automation = useAutomationStatus(home);
  const navigate = useNavigate();
  const { pathname, key: locationKey } = useLocation();
  const previousPath = useRef(pathname);
  const pane = useRef<HTMLElement>(null);
  const compactRail = useCompactWindow();
  const [preferredCollapsed, setPreferredCollapsed] = useState(
    () => localStorage.getItem(sidebarKey) === 'true',
  );
  const [expandedWhileZoomed, setExpandedWhileZoomed] = useState(false);
  const collapsed = compactRail ? !expandedWhileZoomed : preferredCollapsed;
  const [navHint, setNavHint] = useState<{ text: string; top: number; left: number }>();
  function showNavHint(button: HTMLButtonElement) {
    const text = button.dataset.hint;
    if (!text) return;
    const rect = button.getBoundingClientRect();
    setNavHint({
      text,
      top: Math.min(window.innerHeight - 44, Math.max(44, rect.y + rect.height / 2)),
      left: rect.right + 18,
    });
  }
  const sidebarAction = collapsed ? '展开侧栏' : '收起侧栏';
  const selectedNav = useSelectionMarker('vertical');
  const navigation = useNavigation();
  const [working, setWorking] = useState(false);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const locked = useRef(false);
  const reader = useRef({
    selection: { article: '', query: '', browsingResults: false },
    position: { key: '', top: 0 },
    folders: new Map<string, boolean>(),
    visible: true,
    width: Math.max(170, Math.min(245, window.innerWidth * 0.18)),
  });
  const save = useRef<(() => Promise<void>) | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [summary, setSummary] = useState<SummaryTask | null>(null);
  const summaryRunning = useRef(false);
  async function summarize(source: SessionDraftSource) {
    if (summaryRunning.current) return;
    summaryRunning.current = true;
    setSummary({ pending: true, message: '正在总结会话…', targets: [] });
    try {
      const r = await api.summarizeSession(source);
      const targets = [
        ...r.conflicts.map((c) => ({ file: c.id, label: '处理冲突：' + c.question })),
        ...r.changeSets.map((c) => ({
          file: r.draftPath ?? c.id,
          label:
            c.files.length > 1
              ? '查看草稿（' + c.files.length + ' 份）'
              : '查看草稿：' + (c.files[0] ?? c.id),
        })),
      ];
      const messages = {
        unchanged: '这条会话已整理过。',
        empty: '这条会话中没有提取到可分享的经验。',
        skipped: r.reason || '这条会话没有产生新草稿。',
        created: '草稿已生成。',
        updated: '草稿已更新。',
      };
      setSummary({
        pending: false,
        message: r.conflicts.length ? '整理完成，有待确认的经验冲突。' : messages[r.status],
        targets,
      });
    } catch (e) {
      setSummary({ pending: false, message: '总结失败。' + errorText(e), targets: [] });
    } finally {
      summaryRunning.current = false;
    }
  }
  const [shares, setShares] = useState<ShareStatus[]>([]);
  const pendingDraftList = usePendingDrafts(
    home.project?.dir,
    shares,
    automation.lastReview,
    chat.pending || !!summary?.pending,
  );
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateStatus | null>(null);
  useEffect(() => {
    let useSnapshot = true;
    const unsubscribe = api.onDesktopUpdate((update) => {
      useSnapshot = false;
      setDesktopUpdate(update);
    });
    void api.desktopUpdate().then(
      (update) => {
        if (useSnapshot) setDesktopUpdate(update);
      },
      (cause) => {
        if (useSnapshot) setError(errorText(cause));
      },
    );
    return () => {
      useSnapshot = false;
      unsubscribe();
    };
  }, []);
  useEffect(
    () =>
      api.onShares((next) => {
        setShares(next);
        const submitted = new Set(next.filter((share) => share.result).map((share) => share.file));
        if (!submitted.size) return;
        setSummary((current) => {
          if (!current?.targets.some((target) => submitted.has(target.file))) return current;
          return { ...current, targets: current.targets.filter((target) => !submitted.has(target.file)) };
        });
      }),
    [],
  );
  const [tasks, setTasks] = useState<{ items?: ActivityItem[]; team: number; stale: boolean }>({
    team: 0,
    stale: false,
  });
  useEffect(() => {
    if (!home.project?.dir) return;
    let current = true;
    const unsubscribe = api.onPersonalActivity(({ items, teamTasks, stale, error }) => {
      setTasks({
        team: teamTasks?.length ?? 0,
        items: items.filter((item) => item.myAction),
        stale: stale || !!error,
      });
    });
    void api.refreshActivity('personal').catch(() => {
      if (current) setTasks((previous) => ({ ...previous, stale: true }));
    });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [home.project?.dir]);
  // A filter change keeps the current page and its keyboard focus.
  const changingPage = navigation.state === 'loading' && navigation.location.pathname !== pathname;
  const busy = closing || working || (navigation.state !== 'idle' && !changingPage);
  const navigating = leaving === locationKey || changingPage;

  useEffect(
    () =>
      api.onClosing(async () => {
        setClosing(true);
        try {
          await save.current?.();
        } catch (err) {
          setError(errorText(err));
          throw err;
        } finally {
          setClosing(false);
        }
      }),
    [],
  );
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4200);
    return () => clearTimeout(timer);
  }, [notice]);
  useLayoutEffect(() => {
    if (previousPath.current !== '/' && previousPath.current !== pathname) {
      if (pane.current) pane.current.scrollTop = 0;
      const target = pathname === '/ask' ? '.knowledge-chat textarea' : 'h1[tabindex]';
      pane.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    }
    previousPath.current = pathname;
  }, [pathname]);

  async function run(task: () => Promise<unknown>, saveFirst = true, leavePage = false) {
    if (locked.current) return;
    locked.current = true;
    if (leavePage) setLeaving(locationKey);
    else setWorking(true);
    setError('');
    setNotice('');
    try {
      if (saveFirst) await save.current?.();
      await task();
    } catch (err) {
      setError(errorText(err));
    } finally {
      locked.current = false;
      setLeaving(null);
      setWorking(false);
    }
  }
  const go = (path: string) => {
    const target = parsePath(path).pathname ?? pathname;
    void run(() => Promise.resolve(navigate(path)), true, target !== pathname);
  };
  const entry = (view: ProjectView, icon: string, count = 0) => {
    const selected = pathname === '/' + view || (pathname === '/editor' && view === 'knowledge');
    const status = view === 'assistant' || view === 'curator' ? automation[view] : undefined;
    const warning = view === 'curator' && automation.curatorWarning;
    let description = warning ? status + ' · ' + warning : status;
    if (view === 'drafts' && count) description = `有 ${count} 项待分享`;
    if (view === 'tasks' || view === 'teamTasks') {
      const action = view === 'tasks' ? '需要你处理' : '待认领';
      if (count) description = (tasks.stale ? '上次查询有' : '有') + count + ' 项' + action;
      else if (tasks.stale) description = '待办状态暂未更新';
    }
    return (
      <button
        className="nav-item"
        type="button"
        ref={selected ? selectedNav : undefined}
        data-act="nav"
        data-value={view}
        data-hint={
          collapsed
            ? [labels[view], description, home.team?.projectId].filter(Boolean).join(' · ')
            : undefined
        }
        onMouseEnter={(e) => showNavHint(e.currentTarget)}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) showNavHint(e.currentTarget);
        }}
        onBlur={() => setNavHint(undefined)}
        onMouseLeave={() => setNavHint(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setNavHint(undefined);
        }}
        title={description ? `${labels[view]}（${description}）` : labels[view]}
        aria-label={labels[view]}
        onClick={() => {
          setNavHint(undefined);
          go('/' + view);
        }}
        aria-current={selected ? 'page' : undefined}
        aria-description={description}
      >
        <Icon name={icon} />
        <span className="nav-text">{labels[view]}</span>
        {status && (
          <span
            className="nav-status"
            data-running={status === runningLabel}
            data-unavailable={status === unavailableLabel || undefined}
            data-warning={!!warning || undefined}
            aria-hidden="true"
          >
            {(warning || status === unavailableLabel) && <Icon name="warning" />}
          </span>
        )}
        {count > 0 && (
          <span className="nav-count" data-single={count < 10 || undefined} aria-hidden="true">
            {count > 99 ? '99+' : count}
          </span>
        )}
      </button>
    );
  };
  const projectPage = pathname.slice(1) in labels;
  const windows = document.documentElement.classList.contains('windows');
  const brand = (
    <div className="rail-brand" role="img" aria-label="SuperWiki" title="SuperWiki">
      <span className="mark">
        <Icon name="brand" />
      </span>
      <strong>SuperWiki</strong>
    </div>
  );
  return (
    <WorkbenchContext.Provider
      value={{
        chat,
        pending: { ...pendingDraftList, tasks: tasks.items, stale: tasks.stale },
        automation: automation.feeds,
        summary,
        summarize,
        dismissSummary: () => setSummary(null),
        home,
        shares,
        desktopUpdate,
        busy,
        error,
        report: setNotice,
        run,
        go,
        reader,
        save,
      }}
    >
      {projectPage && !home.project ? (
        <Navigate to="/welcome" replace />
      ) : projectPage ? (
        <div className="shell" data-collapsed={collapsed}>
          <header
            className={'chrome workbench-bar' + (navigator.platform.startsWith('Mac') ? ' mac-titlebar' : '')}
          >
            {windows && brand}
          </header>
          {collapsed && navHint && (
            <span aria-hidden="true" className="nav-hint" style={{ top: navHint.top, left: navHint.left }}>
              {navHint.text}
            </span>
          )}
          <SkillUpdatePrompt />
          <aside>
            <div className="rail-cap">
              <button
                className="rail-toggle"
                type="button"
                aria-label={sidebarAction}
                title={sidebarAction}
                aria-expanded={!collapsed}
                aria-controls="sidebar-navigation"
                onClick={() => {
                  if (compactRail) setExpandedWhileZoomed(collapsed);
                  else {
                    localStorage.setItem(sidebarKey, String(!collapsed));
                    setPreferredCollapsed(!collapsed);
                  }
                }}
              >
                <Icon name="panel" />
              </button>
            </div>
            <ProjectSwitcher navigating={navigating} />
            <div id="sidebar-navigation" className="sidebar-navigation" ref={keepCurrentVisible}>
              <nav className="nav-group" aria-label="项目导航">
                {entry('home', 'home')}
              </nav>
              <nav className="nav-group" aria-label="我的工作">
                <div className="nav-label" aria-hidden="true">
                  我的工作
                </div>
                {entry('tasks', 'tasks', tasks.items?.length)}
                {entry('drafts', 'drafts', pendingDraftList.drafts?.length)}
                {entry('submissions', 'submissions')}
                {entry('assistant', 'activity')}
              </nav>

              <nav className="nav-group" aria-label="团队知识">
                <div className="nav-label" aria-hidden="true">
                  团队知识
                </div>

                {entry('knowledge', 'book')}
                {entry('ask', 'conversation')}
                {entry('bounties', 'bounty')}
              </nav>
              <nav className="nav-group" aria-label="团队维护">
                <div className="nav-label" aria-hidden="true">
                  团队维护
                </div>
                {entry('teamTasks', 'reviews', tasks.team)}
                {entry('curator', 'git')}
              </nav>
            </div>
            <nav className="settings-nav" aria-label="设置">
              {entry('settings', 'admin')}
            </nav>
          </aside>
          <div className="surface">
            <main className="pane min-w-0 min-h-0 overflow-auto flex flex-col" ref={pane}>
              {/* Freeze only the outgoing page while saving. The new page must accept focus immediately. */}
              <div className="page" inert={navigating}>
                <Outlet />
              </div>
            </main>
          </div>
        </div>
      ) : (
        <Outlet />
      )}
      <div className="workbench-feedback">
        <DesktopUpdater banner />
        <div id="notice" role="status" aria-live="polite" hidden={!error && !notice} data-error={!!error}>
          {error || notice}
        </div>
        <div id="loading" role="status" aria-live="polite" hidden={!busy && !navigating}>
          正在处理…
        </div>
        {summary && (
          <section className="summary-notice" aria-label="会话总结任务" aria-live="polite">
            <div className="summary-message">
              {summary.pending && <span className="share-spinner" aria-hidden="true" />}
              <span>{summary.message}</span>
            </div>
            {!summary.pending && (
              <div className="actions">
                {summary.targets.map((t) => (
                  <Button key={t.file} action={() => go('/drafts?file=' + encodeURIComponent(t.file))}>
                    {t.label}
                  </Button>
                ))}
                <Button kind="link" action={() => setSummary(null)}>
                  收起总结结果
                </Button>
              </div>
            )}
          </section>
        )}
        {projectPage && <ShareIndicator />}
      </div>
    </WorkbenchContext.Provider>
  );
}
