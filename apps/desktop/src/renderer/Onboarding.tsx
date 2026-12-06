import { ProjectSwitcher } from './ProjectSwitcher';
import { WikiPicker } from './WikiPicker';
import type { DesktopApi } from '../shared';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDetails, useEnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { Icon } from './Icon';
import { api } from './model';
import { Button } from './ui';
import { useWorkbench } from './workbench';
import './onboarding.css';

type Directory = Awaited<ReturnType<DesktopApi['inspectDirectory']>>;
interface AccessState {
  project?: Directory;
  repo?: string;
  attach?: boolean;
  recover?: boolean;
  returnTo?: string;
}

export function Welcome() {
  const { home, go, run, busy } = useWorkbench();
  const navigate = useNavigate();
  const state: AccessState = useLocation().state ?? {};
  const [project, setProject] = useState(state.project);
  const [wiki, setWiki] = useState(state.repo ?? (state.attach ? (home.team?.repo ?? '') : ''));
  const [projectId, setProjectId] = useState('');
  const [catalog, setCatalog] = useState<{
    repo: string;
    projects: { id: string; title: string }[];
    error?: string;
  }>();
  const [adding, setAdding] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    if (wiki)
      api
        .listWikiProjects(wiki)
        .then((projects) => {
          if (!current) return;
          setCatalog({ repo: wiki, projects });
          setProjectId((id) =>
            projects.some((p) => p.id === id)
              ? id
              : project?.repo === wiki && projects.some((p) => p.id === project.projectId)
                ? project.projectId!
                : projects.length === 1
                  ? projects[0]!.id
                  : '',
          );
        })
        .catch((error) => {
          if (current) setCatalog({ repo: wiki, projects: [], error: String(error) });
        });
    return () => {
      current = false;
    };
  }, [wiki, revision, project?.repo, project?.projectId]);
  const ready = catalog?.repo === wiki && catalog.projects.some((p) => p.id === projectId);
  const [choosing, setChoosing] = useState(false);
  const diagnostics = useEnvironmentDiagnostics(true);
  const canJoin =
    !diagnostics.pending &&
    diagnostics.tools.some((t) => t.tool === 'git' && t.version) &&
    diagnostics.tools.some((t) => t.tool === 'gh' && t.login);
  const conflict = project?.repo && project.repo.toLowerCase() !== wiki.toLowerCase();

  async function open(project: Directory) {
    if (!project.repo) return;
    await api.openDirectory(project.dir, project.repo);
    window.location.reload();
  }
  function pickProject() {
    run(async () => {
      const dir = await api.chooseDirectory();
      if (!dir) return;
      const next = await api.inspectDirectory(dir);
      setProject(next);
      if (next.repo && (!wiki || next.repo.toLowerCase() === wiki.toLowerCase())) {
        setWiki(next.repo);
        setProjectId(next.projectId ?? '');
        if (!wiki) await open(next);
      }
    });
  }
  function selectWiki(repo: string) {
    setWiki(repo);
    setProjectId('');
    setAdding(false);
    setChoosing(false);
  }
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="access-page">
        {home.team && (
          <Button kind="link" icon="back" disabled={busy} action={() => go(state.returnTo ?? '/')}>
            返回当前项目
          </Button>
        )}
        {home.teams.length > 0 && (!home.team || state.recover) && <ProjectSwitcher />}
        <h1 tabIndex={-1}>连接项目知识库</h1>
        <p>选择本地代码目录和团队知识库，再选择要绑定的 Wiki 项目。</p>
        <div className="access-board">
          <div className="access-pair">
            <section aria-label="项目主仓库" className="access-card" data-selected={!!project}>
              <header>
                <Icon name="folder" />
                <small>{project ? '✓ 已选择' : '待选择'}</small>
              </header>
              <h2>项目主仓库</h2>
              <p>
                {project?.dir ??
                  '选择平时启动 Codex 的代码仓库。同一会话可访问的项目仓库可共用主仓的 Skill。'}
              </p>
              <Button disabled={busy} action={pickProject}>
                {project ? '更换主仓' : '选择本地目录'}
              </Button>
            </section>
            <span className="access-link" aria-hidden="true">
              <Icon name="connection" />
            </span>
            <section aria-label="团队知识库" className="access-card" data-selected={!!wiki}>
              <header>
                <Icon name="book" />
                <small>{wiki ? '✓ 已选择' : '待选择'}</small>
              </header>
              <h2>团队知识库</h2>
              <p>{wiki || '选择项目共用的知识库，或使用团队发来的 GitHub 仓库地址。'}</p>
              <div className="actions">
                <Button disabled={busy} action={() => setChoosing(true)}>
                  {wiki ? '更换知识库' : '选择知识库'}
                </Button>
                <Button
                  kind="link"
                  disabled={busy}
                  action={() =>
                    run(async () => navigate('/create', { state: { ...state, project, repo: wiki } }))
                  }
                >
                  创建团队知识库
                </Button>
              </div>
            </section>
          </div>
          {wiki && (
            <section className="access-card" aria-label="Wiki 项目">
              <h2>Wiki 中的项目</h2>
              <label>
                绑定项目
                <select
                  aria-label="绑定项目"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                >
                  <option value="">请选择项目</option>
                  {(catalog?.repo === wiki ? catalog.projects : []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}（{p.id}）
                    </option>
                  ))}
                </select>
              </label>
              {catalog?.repo === wiki && catalog.error && <p role="alert">{catalog.error}</p>}
              <Button disabled={busy} action={() => setRevision((n) => n + 1)}>
                刷新项目
              </Button>
              <Button disabled={busy} action={() => setAdding(!adding)}>
                {adding ? '取消添加' : '在 Wiki 中添加项目'}
              </Button>
              {adding && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const data = new FormData(e.currentTarget);
                    run(async () => {
                      const added = await api.addWikiProject(
                        wiki,
                        String(data.get('projectId')),
                        String(data.get('title')),
                      );
                      setProjectId(added.projectId);
                      setAdding(false);
                      setRevision((n) => n + 1);
                    });
                  }}
                >
                  <ProjectFields />
                  <button type="submit" disabled={busy}>
                    创建项目
                  </button>
                </form>
              )}
            </section>
          )}
          <div className="access-status">
            <div role="status">
              <strong>
                {conflict
                  ? '主仓已连接其他知识库'
                  : project?.repo && project.projectId === projectId
                    ? '已有绑定'
                    : project && wiki
                      ? '可以连接'
                      : '尚未连接'}
              </strong>
              <p>
                {conflict
                  ? '当前主仓已连接 ' + project.repo + '。可以打开原绑定，或更换主仓。'
                  : project && wiki && !canJoin && !diagnostics.pending
                    ? '请在下方检查 Git 和 GitHub CLI 登录状态，完成后重新检查。'
                    : '连接后将在主仓安装 Skill、创建个人目录并同步团队知识。'}
              </p>
            </div>
            <Button
              kind="primary"
              disabled={busy || !project || !wiki || (!conflict && (!ready || !canJoin))}
              action={() =>
                run(async () => {
                  if (!project || !wiki) return;
                  if (conflict || (project.repo === wiki && project.projectId === projectId))
                    return open(project);
                  const joined = await api.join(project.dir, wiki, projectId);
                  sessionStorage.setItem('joinedProject', joined.projectDir);
                  window.location.reload();
                })
              }
            >
              {conflict || (project?.repo === wiki && project?.projectId === projectId)
                ? '打开已绑定项目'
                : '连接并同步'}
            </Button>
          </div>
        </div>
        <div className="local-settings">
          <EnvironmentDetails {...diagnostics} />
          <DesktopUpdater />
        </div>
      </div>
      {choosing && <WikiPicker selected={wiki} select={selectWiki} close={() => setChoosing(false)} />}
    </main>
  );
}

function ProjectFields() {
  return (
    <>
      <label>
        项目标识
        <input name="projectId" required pattern="[a-z0-9][a-z0-9_\-]{0,41}" placeholder="storefront" />
      </label>
      <label>
        项目名称
        <input name="title" required placeholder="商城" />
      </label>
    </>
  );
}
export function Onboarding() {
  const { run, error, busy } = useWorkbench();
  const navigate = useNavigate();
  const { pathname, state } = useLocation();
  const context: AccessState = state ?? {};
  const create = pathname === '/create';
  const title = create ? '创建团队知识库' : '初始化已有仓库';
  const owner = useRef<HTMLInputElement>(null);
  const diagnostics = useEnvironmentDiagnostics(true);
  const git = diagnostics.tools.find((item) => item.tool === 'git');
  const gh = diagnostics.tools.find((item) => item.tool === 'gh');
  const blocked = diagnostics.pending || !git?.version || !gh?.login;
  useEffect(() => {
    if (create && owner.current && !owner.current.value && gh?.login) owner.current.value = gh.login;
  }, [create, gh?.login]);
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="form-page">
        <Button
          kind="link"
          icon="back"
          disabled={busy}
          action={() => run(async () => navigate('/welcome', { state: context }))}
        >
          返回
        </Button>
        <h1 tabIndex={-1}>{title}</h1>
        <form
          key={pathname}
          onSubmit={(event) => {
            event.preventDefault();
            if (blocked || busy) return;
            const data = new FormData(event.currentTarget);
            const value = (key: string) => String(data.get(key) ?? '').trim();
            run(async () => {
              const keepSelection = !!context.project;
              const team = create
                ? await api.create(
                    value('owner'),
                    value('name'),
                    value('visibility') as 'private' | 'public',
                    value('projectId'),
                    value('title'),
                    keepSelection,
                  )
                : await api.initialize(value('repo'), value('projectId'), value('title'), keepSelection);
              if (keepSelection) {
                await navigate('/welcome', { state: { ...context, repo: team.repo } });
                return;
              }
              window.location.reload();
            });
          }}
        >
          {create ? (
            <>
              <label>
                GitHub 账号或组织
                <input required name="owner" ref={owner} autoComplete="off" placeholder="owner" />
              </label>
              <label>
                仓库名称
                <input required name="name" autoComplete="off" placeholder="team-wiki" />
              </label>
              <label>
                仓库可见性
                <select name="visibility">
                  <option value="private">私有</option>
                  <option value="public">公开</option>
                </select>
              </label>
            </>
          ) : (
            <label>
              团队知识库地址
              <input
                required
                name="repo"
                autoComplete="off"
                placeholder="https://github.com/owner/team-wiki"
              />
            </label>
          )}
          <ProjectFields />
          {diagnostics.pending ? (
            <p role="status">正在检查本机接入环境…</p>
          ) : (
            (diagnostics.error || git?.detail || gh?.detail) && (
              <section aria-label="接入环境">
                <div role="status">
                  {diagnostics.error && <p>{diagnostics.error}</p>}
                  {git?.detail && <p>Git · {git.detail}</p>}
                  {gh?.detail && <p>GitHub CLI · {gh.detail}</p>}
                </div>
                <Button icon="refresh" action={diagnostics.check}>
                  重新检查
                </Button>
              </section>
            )
          )}
          <div className="actions">
            <button className="primary" type="submit" disabled={busy || blocked}>
              {create ? '创建并初始化' : '初始化仓库'}
            </button>
            <Button
              kind="link"
              disabled={busy}
              action={() => run(async () => navigate(create ? '/init' : '/create', { state: context }))}
            >
              {create ? '使用已有空仓库' : '新建 GitHub 仓库'}
            </Button>
          </div>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </form>
      </div>
    </main>
  );
}
