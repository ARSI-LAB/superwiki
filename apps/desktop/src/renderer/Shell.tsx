import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet, useLoaderData, useLocation, useNavigate, useNavigation } from 'react-router-dom';
import type { DesktopUpdateStatus, ShareStatus, Workspace } from '../shared';
import { DesktopUpdater } from './DesktopUpdater';
import { api, errorText, labels, type ProjectView } from './model';
import { WorkbenchContext } from './workbench';
import { useChatSession } from './useChatSession';
import { Icon } from './Icon';
import { useSelectionMarker } from './useSelectionMarker';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ShareIndicator } from './ShareIndicator';

const runningLabel = '本机运行中';
const unavailableLabel = '暂无法读取本机状态';
const automationRefreshMs = 2_000;

function useAutomationStatus(home: Workspace) {
  const dir = home.project?.dir;
  const personal = home.project?.personal;
  const repo = home.team?.repo;
  const scope = JSON.stringify([dir, personal, repo]);
  const [snapshot, setSnapshot] = useState<{ scope: string; assistant: string; curator: string }>();
  useEffect(() => {
    if (!dir && !repo) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const [assistant, curator] = await Promise.allSettled([
        dir && personal ? api.assistant() : null,
        repo ? api.status(repo) : null,
      ]);
      if (!active) return;
      const next = {
        scope,
        assistant:
          assistant.status === 'rejected'
            ? unavailableLabel
            : assistant.value?.running
              ? runningLabel
              : assistant.value?.config.enabled
                ? '等待本机启动'
                : assistant.value
                  ? '本机已关闭'
                  : '未设置个人目录',
        curator:
          curator.status === 'rejected'
            ? unavailableLabel
            : curator.value?.running
              ? runningLabel
              : '本机尚未运行',
      };
      setSnapshot((previous) =>
        previous?.scope === scope &&
        previous.assistant === next.assistant &&
        previous.curator === next.curator
          ? previous
          : next,
      );
      timer = setTimeout(refresh, automationRefreshMs);
    }
    void refresh();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [dir, personal, repo, scope]);
  return snapshot?.scope === scope ? snapshot : undefined;
}

export function Shell() {
  const home = useLoaderData() as Workspace;
  const project = home.project;
  return (
    <WorkbenchShell key={JSON.stringify([project?.repo, project?.projectId, project?.dir])} home={home} />
  );
}

function WorkbenchShell({ home }: { home: Workspace }) {
  const chat = useChatSession();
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
  const reader = useRef({ article: '', expanded: new Map<string, boolean>() });
  const save = useRef<(() => Promise<void>) | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [shares, setShares] = useState<ShareStatus[]>([]);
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
  useEffect(() => api.onShares(setShares), []);
  const [tasks, setTasks] = useState({ count: 0, stale: false });
  useEffect(() => {
    if (!home.project?.personal) return;
    const unsubscribe = api.onPersonalActivity(({ items, stale }) => {
      setTasks({ count: items.filter((item) => item.myAction).length, stale });
    });
    void api.refreshActivity('personal').catch(() => {});
    return unsubscribe;
  }, [home.project?.dir, home.project?.personal]);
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
    const status = view === 'assistant' || view === 'curator' ? automation?.[view] : undefined;
    return (
      <button
        className="nav-item"
        type="button"
        ref={pathname === '/' + view ? selectedNav : undefined}
        data-act="nav"
        data-value={view}
        title={status ? `${labels[view]}（${status}）` : labels[view]}
        aria-label={labels[view]}
        onClick={() => go('/' + view)}
        aria-current={pathname === '/' + view ? 'page' : undefined}
        aria-description={
          view === 'tasks' && count
            ? (tasks.stale ? '上次查询有' : '有') + count + ' 项需要你处理'
            : view === 'tasks' && tasks.stale
              ? '待办状态暂未更新'
              : status
        }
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
      {projectPage ? (
        <div className="shell">
          <header
            className={'chrome workbench-bar' + (navigator.platform.startsWith('Mac') ? ' mac-titlebar' : '')}
          >
            {windows && brand}
          </header>
          <aside>
            {!windows && brand}
            <div className="sidebar-navigation">
              {home.team && !home.project && (
                <section className="setup-rail" aria-label="本地项目接入">
                  <strong>尚未连接本地目录</strong>
                  <p>连接后可浏览知识、使用 Agent 和分享草稿。</p>
                  <button
                    type="button"
                    className="nav-item"
                    aria-label="连接本地目录"
                    title="连接本地代码目录，打开完整工作台"
                    disabled={busy}
                    onClick={() =>
                      run(async () => navigate('/welcome', { state: { attach: true, returnTo: pathname } }))
                    }
                  >
                    <Icon name="folder" />
                    <span>连接目录</span>
                  </button>
                </section>
              )}
              {home.project && (
                <>
                  <nav className="nav-group" aria-label="项目导航">
                    {entry('home', 'home')}
                  </nav>
                  <nav className="nav-group" aria-label="我的工作">
                    <div className="nav-label" aria-hidden="true">
                      我的工作
                    </div>
                    {entry('assistant', 'activity')}
                    {entry('tasks', 'tasks', tasks.count)}
                    {entry('drafts', 'drafts')}
                    {entry('submissions', 'submissions')}
                  </nav>
                </>
              )}
              {home.team && (
                <nav className="nav-group" aria-label="团队知识">
                  <div className="nav-label" aria-hidden="true">
                    团队知识
                  </div>
                  {home.project && (
                    <>
                      {entry('knowledge', 'book')}
                      {entry('ask', 'conversation')}
                      {entry('editor', 'file')}
                      {entry('bounties', 'bounty')}
                    </>
                  )}
                  {entry('reviews', 'reviews')}
                  {entry('curator', 'git')}
                </nav>
              )}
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
        {projectPage && <ShareIndicator />}
      </div>
    </WorkbenchContext.Provider>
  );
}
