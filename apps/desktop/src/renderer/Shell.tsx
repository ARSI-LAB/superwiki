import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet, useLoaderData, useLocation, useNavigate, useNavigation, useRevalidator } from 'react-router-dom';
import type { ShareStatus, Workspace } from '../shared';
import { api, errorText, labels, type ProjectView } from './model';
import { WorkbenchContext } from './workbench';
import { Icon } from './Icon';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ShareIndicator } from './ShareIndicator';

export function Shell() {
  const home = useLoaderData() as Workspace;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const previousPath = useRef(pathname);
  const navigation = useNavigation();
  const [working, setWorking] = useState(false);
  const [closing, setClosing] = useState(false);
  const locked = useRef(false);
  const reader = useRef({ article: '', expanded: new Map<string, boolean>() });
  const save = useRef<(() => Promise<void>) | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [tools, setTools] = useState<HTMLDivElement | null>(null);
  const [shares, setShares] = useState<ShareStatus[]>([]);
  useEffect(() => api.onShares(setShares), []);
  const { revalidate } = useRevalidator();
  const [tasks, setTasks] = useState({ count: 0, stale: false });
  useEffect(() => {
    if (!home.project) return;
    const unsubscribe = api.onPersonalActivity(({ items, stale }) => {
      setTasks({ count: items.filter(item => item.myAction).length, stale });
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
          setClosing(false);
          setError(errorText(err));
          throw err;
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
      document.querySelector<HTMLElement>('main h1[tabindex]')?.focus({ preventScroll: true });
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
  const entry = (view: ProjectView, icon: string, count = 0) => (
    <button
      className="nav-item"
      type="button"
      data-act="nav"
      data-value={view}
      title={labels[view]}
      aria-label={labels[view]}
      onClick={() => go('/' + view)}
      aria-current={pathname === '/' + view ? 'page' : undefined}
      aria-description={
        view === 'tasks' && count ? (tasks.stale ? '上次查询有' : '有') + count + ' 项需要你处理' :
        view === 'tasks' && tasks.stale ? '待办状态暂未更新' : undefined
      }
    >
      <Icon name={icon} />
      <span>{labels[view]}</span>
      {count > 0 && (
        <span className="nav-count" aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
  const projectPage = pathname.slice(1) in labels;
  const windows = document.documentElement.classList.contains('windows');
  const brand = (
    <div className="rail-brand" role="img" aria-label="SuperWiki" title="SuperWiki">
      <span className="mark"><Icon name="brand" /></span>
      <strong>SuperWiki</strong>
    </div>
  );
  return (
    <WorkbenchContext.Provider
      value={{ home, shares, busy, error, report: setNotice, run, go, reader, save, tools }}
    >
      {projectPage ? (
        <div className="shell">
          <header
            className={
              'chrome workbench-bar' + (navigator.platform.startsWith('Mac') ? ' mac-titlebar' : '')
            }
          >
            {windows && brand}
            <div className="workbench-tools flex items-center gap-2 shrink-0" ref={setTools} />
            {!windows && <ShareIndicator />}
          </header>
          <aside>
            {!windows && brand}
            <div className="sidebar-navigation">
              {home.project && (
                <>
                  <nav className="nav-group" aria-label="项目导航">{entry('home', 'home')}</nav>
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
                  <div className="nav-label" aria-hidden="true">团队知识</div>
                  {home.project && (
                    <>
                      {entry('knowledge', 'book')}
                      {entry('editor', 'file')}
                      {entry('bounties', 'bounty')}
                    </>
                  )}
                  {entry('reviews', 'reviews')}
                </nav>
              )}
              {home.adminMode && (
                <nav className="nav-group maintenance-nav" aria-label="维护">
                  <div className="nav-label" aria-hidden="true">
                    维护
                  </div>
                  {entry('curator', 'activity')}
                </nav>
              )}
            </div>
            <nav className="settings-nav" aria-label="设置">
              <button
                className="nav-item"
                type="button"
                aria-pressed={home.adminMode}
                title={home.adminMode ? '隐藏维护工具' : '显示维护工具'}
                disabled={busy}
                onClick={() => void run(async () => {
                  await api.setAdminMode(!home.adminMode);
                  if (home.adminMode && pathname === '/curator') {
                    await navigate(home.project ? '/knowledge' : '/settings', { replace: true });
                  } else {
                    await revalidate();
                  }
                })}
              >
                <Icon name={home.adminMode ? 'toggleOn' : 'toggleOff'} />
                <span>维护工具</span>
              </button>
              {entry('settings', 'admin')}
            </nav>
            <ProjectSwitcher />
          </aside>
          <main className="pane min-w-0 min-h-0 overflow-auto flex flex-col">
            <div className="page">
              <Outlet />
            </div>
          </main>
        </div>
      ) : (
        <Outlet />
      )}
      <div className="workbench-feedback">
        <div id="notice" role="status" aria-live="polite" hidden={!error && !notice} data-error={!!error}>
          {error || notice}
        </div>
        {windows && projectPage && <ShareIndicator floating />}
      </div>
      <div id="loading" role="status" aria-live="polite" hidden={!busy}>
        正在处理…
      </div>
    </WorkbenchContext.Provider>
  );
}
