import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Outlet, useLoaderData, useLocation, useNavigate, useNavigation, useRevalidator } from 'react-router-dom';
import type { Workspace } from '../shared';
import { api, base, errorText, labels, type ProjectView } from './model';
import { WorkbenchContext } from './workbench';
import { Icon } from './Icon';

export function Shell() {
  const home = useLoaderData() as Workspace;
  const team = home.team?.repo ?? home.project?.repo;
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
  const { revalidate } = useRevalidator();
  const [tasks, setTasks] = useState({ count: 0, stale: false });
  const busy = closing || working || navigation.state !== 'idle';

  useEffect(() => api.onTasksUpdated((count, stale) => setTasks({ count, stale })), []);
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
    if (home.project) void api.activity().catch(() => {});
  }, [home.project?.dir]);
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
  const entry = (view: ProjectView, icon: string) => (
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
        view === 'tasks'
          ? tasks.count
            ? (tasks.stale ? '上次查询有' : '有') + tasks.count + ' 项需要你处理'
            : tasks.stale
              ? '待办状态暂未更新'
              : undefined
          : undefined
      }
    >
      <Icon name={icon} />
      <span>{labels[view]}</span>
      {view === 'tasks' && (
        <span className="nav-count" aria-hidden="true" hidden={!tasks.count}>
          {tasks.count > 99 ? '99+' : tasks.count}
        </span>
      )}
    </button>
  );
  const projectPage = pathname.slice(1) in labels;
  return (
    <WorkbenchContext.Provider
      value={{ home, busy, error, report: setNotice, run, go, reader, save, tools }}
    >
      {projectPage ? (
        <div className="shell">
          <header
            className={
              'chrome workbench-bar' + (navigator.platform.startsWith('Mac') ? ' mac-titlebar' : '')
            }
          >
            <div className="project-summary" role="group" aria-label="当前项目">
              <Icon name={home.project ? 'folder' : 'book'} />
              <strong title={home.project?.dir}>
                {home.project ? base(home.project.dir) : '团队知识库'}
              </strong>
              <small title={team}>{team}</small>
            </div>
            <div className="workbench-tools flex items-center gap-2 shrink-0" ref={setTools} />
          </header>
          <aside>
            <div className="rail-brand" role="img" aria-label="SuperWiki" title="SuperWiki">
              <span className="mark">
                <Icon name="brand" />
              </span>
              <strong>SuperWiki</strong>
            </div>
            <div className="sidebar-navigation">
              {home.project && (
                <>
                  <nav className="nav-group" aria-label="我的工作">
                    <div className="nav-label" aria-hidden="true">
                      我的工作
                    </div>
                    {entry('tasks', 'tasks')}
                    {entry('drafts', 'drafts')}
                    {entry('submissions', 'submissions')}
                  </nav>
                  <nav className="nav-group" aria-label="团队知识">
                    <div className="nav-label" aria-hidden="true">
                      团队知识
                    </div>
                    {entry('knowledge', 'book')}
                    {entry('editor', 'file')}
                    {entry('bounties', 'bounty')}
                  </nav>
                </>
              )}
              {home.adminMode && (
                <nav className="nav-group maintenance-nav" aria-label="维护">
                  <div className="nav-label" aria-hidden="true">
                    维护
                  </div>
                  {entry('reviews', 'reviews')}
                  {entry('curator', 'activity')}
                </nav>
              )}
            </div>
            <nav className="settings-nav" aria-label="设置">
              <button
                className="nav-item"
                type="button"
                aria-pressed={home.adminMode}
                title={home.adminMode ? '关闭管理员模式' : '开启管理员模式'}
                disabled={busy}
                onClick={() => void run(async () => {
                  await api.setAdminMode(!home.adminMode);
                  if (home.adminMode && (pathname === '/reviews' || pathname === '/curator')) {
                    await navigate(home.project ? '/knowledge' : '/settings', { replace: true });
                  } else {
                    await revalidate();
                  }
                })}
              >
                <Icon name={home.adminMode ? 'toggleOn' : 'toggleOff'} />
                <span>管理员模式</span>
              </button>
              {entry('settings', 'admin')}
            </nav>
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
      <div id="notice" role="status" aria-live="polite" hidden={!error && !notice} data-error={!!error}>
        {error || notice}
      </div>
      <div id="loading" role="status" aria-live="polite" hidden={!busy}>
        正在处理…
      </div>
    </WorkbenchContext.Provider>
  );
}
