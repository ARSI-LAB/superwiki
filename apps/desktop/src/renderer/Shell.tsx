import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Navigate,
  Outlet,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useRouteLoaderData,
} from 'react-router-dom';
import type { DesktopUpdateStatus, SessionDraftSource, ShareStatus, Workspace } from '../shared';
import { DesktopUpdater } from './DesktopUpdater';
import type { SummaryTask } from './workbench';
import type { draftsLoader } from './loaders';
import { api, errorText, labels, pendingDrafts, type ProjectView } from './model';
import { WorkbenchContext } from './workbench';
import { useChatSession } from './useChatSession';
import { Icon } from './Icon';
import { Button } from './ui';
import { keepCurrentVisible, useSelectionMarker } from './useSelectionMarker';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ShareIndicator } from './ShareIndicator';
import { useAutomationStatus, runningLabel, unavailableLabel } from './useAutomationStatus';

function useDraftCount(
  dir: string | undefined,
  shares: ShareStatus[],
  lastReview: string | undefined,
  generating: boolean,
) {
  const listing = useRouteLoaderData<typeof draftsLoader>('drafts');
  const [files, setFiles] = useState<{ file: string }[]>([]);
  const pending = useRef<ReturnType<typeof api.draftListing> | null>(null);
  const submitted = shares.filter((share) => share.result).length;
  useEffect(() => {
    if (!dir || generating) return;
    function refresh() {
      const request = api.draftListing();
      pending.current = request;
      void request
        .then(({ drafts }) => {
          if (pending.current !== request) return;
          pending.current = null;
          setFiles(drafts.map(({ file }) => ({ file })));
        })
        .catch(() => {
          // Keep the previous count if the draft directory is temporarily unavailable.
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
    setFiles(listing.drafts.map(({ file }) => ({ file })));
  }, [listing]);
  return pendingDrafts(files, shares).length;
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
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const pane = useRef<HTMLElement>(null);
  const selectedNav = useSelectionMarker('vertical');
  const navigation = useNavigation();
  const [working, setWorking] = useState(false);
  const [closing, setClosing] = useState(false);
  const locked = useRef(false);
  const reader = useRef({
    article: '',
    collapsed: new Set<string>(),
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
  const draftCount = useDraftCount(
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
  const [tasks, setTasks] = useState({ count: 0, team: 0, stale: false });
  useEffect(() => {
    if (!home.project?.dir) return;
    const unsubscribe = api.onPersonalActivity(({ items, teamTasks, stale }) => {
      setTasks({ team: teamTasks?.length ?? 0, count: items.filter((item) => item.myAction).length, stale });
    });
    void api.refreshActivity('personal').catch(() => {});
    return unsubscribe;
  }, [home.project?.dir]);
  const busy = closing || working || navigation.state !== 'idle';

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

  async function run(task: () => Promise<unknown>, saveFirst = true) {
    if (locked.current) return;
    locked.current = true;
    setWorking(true);
    setError('');
    setNotice('');
    try {
      if (saveFirst) await save.current?.();
      await task();
    } catch (err) {
      setError(errorText(err));
    } finally {
      locked.current = false;
      setWorking(false);
    }
  }
  const go = (path: string) => {
    void run(() => Promise.resolve(navigate(path)));
  };
  const entry = (view: ProjectView, icon: string, count = 0) => {
    const selected = pathname === '/' + view || (pathname === '/editor' && view === 'knowledge');
    const status = view === 'assistant' || view === 'curator' ? automation[view] : undefined;
    let description = status;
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
        title={status ? `${labels[view]}（${status}）` : labels[view]}
        aria-label={labels[view]}
        onClick={() => go('/' + view)}
        aria-current={selected ? 'page' : undefined}
        aria-description={description}
      >
        <Icon name={icon} />
        <span>{labels[view]}</span>
        {status && (
          <span
            className="nav-status"
            data-running={status === runningLabel}
            data-unavailable={status === unavailableLabel || undefined}
            aria-hidden="true"
          />
        )}
        {count > 0 && (
          <span className="nav-count" aria-hidden="true">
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
        <div className="shell">
          <header
            className={'chrome workbench-bar' + (navigator.platform.startsWith('Mac') ? ' mac-titlebar' : '')}
          >
            {windows && brand}
          </header>
          <aside>
            {!windows && brand}
            <div className="sidebar-navigation" ref={keepCurrentVisible}>
              <nav className="nav-group" aria-label="项目导航">
                {entry('home', 'home')}
              </nav>
              <nav className="nav-group" aria-label="我的工作">
                <div className="nav-label" aria-hidden="true">
                  我的工作
                </div>
                {entry('tasks', 'tasks', tasks.count)}
                {entry('drafts', 'drafts', draftCount)}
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
            <ProjectSwitcher />
          </aside>
          <main className="pane min-w-0 min-h-0 overflow-auto flex flex-col" ref={pane}>
            <div className="page">
              <Outlet />
            </div>
          </main>
        </div>
      ) : (
        <Outlet />
      )}
      <div className="workbench-feedback">
        <DesktopUpdater banner />
        <div id="notice" role="status" aria-live="polite" hidden={!error && !notice} data-error={!!error}>
          {error || notice}
        </div>
        <div id="loading" role="status" aria-live="polite" hidden={!busy}>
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
