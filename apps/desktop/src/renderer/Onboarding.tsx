import { ProjectSwitcher } from './ProjectSwitcher';
import { WikiPicker } from './WikiPicker';
import type { DesktopApi } from '../shared';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDetails, useEnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { Icon } from './Icon';
import { api, base, errorText } from './model';
import { Button, Modal, TriggerModes } from './ui';
import { useWorkbench } from './workbench';
import './onboarding.css';

type Directory = Awaited<ReturnType<DesktopApi['inspectDirectory']>>;
interface AccessState {
  dir?: string;
  preparedRepo?: string;
  repo?: string;
  projectId?: string;
  recover?: boolean;
  returnTo?: string;
}

type StepState = '可选' | '待选择' | '待添加' | '待就绪' | '检查中' | '需处理' | '已完成';

function StepStatus({ state, label = state }: { state: StepState; label?: string }) {
  return (
    <span className="setup-step-status" data-state={state} role="img" aria-label={label}>
      {state === '已完成' && <Icon name="check" />}
      {label}
    </span>
  );
}

function ProjectNameField({ initial = '' }: { initial?: string }) {
  return (
    <label>
      项目名称
      <input name="title" required pattern={'.*\\S.*'} title="请输入项目名称" defaultValue={initial} />
    </label>
  );
}

export function Welcome() {
  const { home, go, run, busy } = useWorkbench();
  const navigate = useNavigate();
  const state: AccessState = useLocation().state ?? {};
  const unavailable = home.unavailableProject;
  const initialDir = state.dir;
  const [project, setProject] = useState<Directory>();
  const [checkingDir, setCheckingDir] = useState(!!initialDir);
  const [dirError, setDirError] = useState('');
  const [joinError, setJoinError] = useState('');
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    if (!initialDir) return;
    let current = true;
    api
      .inspectDirectory(initialDir)
      .then((dir) => {
        if (current) setProject(dir);
      })
      .catch((cause) => {
        if (current) setDirError(errorText(cause));
      })
      .finally(() => {
        if (current) setCheckingDir(false);
      });
    return () => {
      current = false;
    };
  }, [initialDir]);
  const [wiki, setWiki] = useState(state.repo ?? unavailable?.repo ?? '');
  const [projectId, setProjectId] = useState(
    state.projectId ?? (state.repo ? '' : unavailable?.projectId) ?? '',
  );
  const [catalog, setCatalog] = useState<
    Awaited<ReturnType<DesktopApi['inspectWikiRepository']>> & {
      repo: string;
      revision: number;
      error?: string;
    }
  >();
  const [adding, setAdding] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    if (wiki)
      api
        .inspectWikiRepository(wiki)
        .then((result) => {
          if (!current) return;
          setCatalog({ repo: wiki, revision, ...result });
          if (result.initializationReason || result.permissionError) return;
          const { projects } = result;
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
        .catch((cause) => {
          if (current)
            setCatalog({
              repo: wiki,
              revision,
              projects: [],
              permissionError: null,
              error: errorText(cause),
            });
        });
    return () => {
      current = false;
    };
  }, [wiki, revision, project?.repo, project?.projectId]);

  const list = catalog?.repo === wiki && catalog.revision === revision ? catalog : undefined;
  const selected = list?.projects.find((p) => p.id === projectId);
  const diagnostics = useEnvironmentDiagnostics(true);
  const canJoin =
    !diagnostics.pending &&
    diagnostics.tools.some((t) => t.tool === 'git' && t.version) &&
    diagnostics.tools.some((t) => t.tool === 'gh' && t.login);
  const envPanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!diagnostics.pending && !canJoin && envPanel.current) envPanel.current.open = true;
  }, [canJoin, diagnostics.pending]);
  const conflict = !!(project?.repo && wiki && project.repo.toLowerCase() !== wiki.toLowerCase());
  const bound = !!(
    project?.personal &&
    wiki &&
    !conflict &&
    project.projectId === projectId &&
    (selected || list?.error || list?.permissionError)
  );
  const switching = !!(project?.personal && selected && (conflict || selected.id !== project.projectId));
  const canConnect = !!(project && wiki && (bound || (selected && canJoin)));
  const prepared = !!wiki && wiki === state.preparedRepo;
  const emptyWiki =
    !!list && !list.error && !list.permissionError && !list.initializationReason && !list.projects.length;
  const wikiState: StepState = !wiki
    ? '待选择'
    : !list
      ? '检查中'
      : list.error || list.permissionError || list.initializationReason
        ? '需处理'
        : '已完成';
  const projectState: StepState =
    wikiState !== '已完成' ? '待就绪' : emptyWiki ? '待添加' : selected ? '已完成' : '待选择';
  const directoryState: StepState = checkingDir
    ? '检查中'
    : dirError
      ? '需处理'
      : project
        ? '已完成'
        : '待选择';
  const connectionProblem = connecting
    ? ''
    : dirError
      ? '请重新选择本地项目仓库'
      : joinError
        ? '连接尚未完成'
        : !bound && list?.permissionError
          ? '需要知识库的 Write 权限'
          : !bound && list?.error
            ? '请检查知识库地址或访问权限'
            : !bound && selected && project && !diagnostics.pending && !canJoin
              ? '请检查本机环境'
              : '';
  function connectionStatus() {
    if (connecting) return '正在连接项目…';
    if (checkingDir) return '正在检查本地项目仓库…';
    if (bound) return selected ? '此目录已连接到「' + selected.title + '」' : '可以打开此目录已绑定的项目';
    if (!wiki) return '下一步：选择或创建团队知识库';
    if (!list) return '正在读取项目…';
    if (list.initializationReason) return '请先初始化团队知识库';
    if (!selected) return '请选择要连接的项目';
    if (!project) return '下一步：选择本地项目仓库';
    if (diagnostics.pending) return '正在检查本机环境…';
    if (switching) return '将「' + project.dir + '」切换到「' + selected.title + '」';
    return '将「' + project.dir + '」连接到「' + selected.title + '」';
  }
  async function open(dir: Directory) {
    if (!dir.repo || !dir.projectId) return;
    await api.openDirectory(dir.dir, dir.repo, dir.projectId);
    window.location.reload();
  }
  function pickProject() {
    run(async () => {
      const dir = await api.chooseDirectory();
      if (!dir) return;
      setDirError('');
      setJoinError('');
      setCheckingDir(true);
      let next: Directory;
      try {
        next = await api.inspectDirectory(dir);
      } catch (cause) {
        setProject(undefined);
        setDirError(errorText(cause));
        return;
      } finally {
        setCheckingDir(false);
      }
      setProject(next);
      if (next.repo && (!wiki || next.repo.toLowerCase() === wiki.toLowerCase())) {
        setWiki(next.repo);
        setProjectId((id) => (wiki && id ? id : (next.projectId ?? '')));
        if (!wiki && next.personal) await open(next);
      }
    });
  }
  function selectWiki(repo: string) {
    setJoinError('');
    if (repo !== wiki) {
      setWiki(repo);
      setProjectId('');
    }
    setChoosing(false);
  }
  function showWikiSetup(initializeSelected: boolean) {
    return navigate('/create', {
      state: {
        ...state,
        dir: project?.dir,
        repo: wiki,
        projectId,
        initializeSelected,
      },
    });
  }
  function connect() {
    if (!project || !canConnect) return;
    setJoinError('');
    run(async () => {
      setConnecting(true);
      try {
        if (bound) return await open(project);
        const joined = await api.join(project.dir, wiki, projectId);
        sessionStorage.setItem(
          'offerProjectSkill',
          JSON.stringify([joined.projectDir, joined.repo, joined.projectId]),
        );
        window.location.reload();
      } catch (cause) {
        setJoinError(errorText(cause));
        // Files may have changed after the user selected the directory.
        try {
          const refreshed = await api.inspectDirectory(project.dir);
          setProject(refreshed);
        } catch (inspectionError) {
          setProject(undefined);
          setDirError(errorText(inspectionError));
        }
      } finally {
        setConnecting(false);
      }
    });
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
        <header className="setup-heading">
          <h1 tabIndex={-1}>连接项目</h1>
          <p>
            {prepared && emptyWiki
              ? '团队知识库已就绪。你可以在库中添加项目，也可以稍后再来。'
              : unavailable && !project
                ? '上次连接的「' +
                  unavailable.title +
                  '」需要重新连接。请选择当前的本地项目仓库，或打开其他项目。'
                : '把本地项目仓库连到团队知识库，就能查看这个项目的文档和团队经验。'}
          </p>
        </header>
        <div className="access-board">
          <section className="access-row" aria-labelledby="bind-wiki-label">
            <StepStatus
              state={wikiState}
              label={
                list?.permissionError
                  ? '权限不足'
                  : wikiState === '需处理'
                    ? list?.initializationReason
                      ? '待初始化'
                      : '无法读取'
                    : wikiState
              }
            />
            <div className="access-value">
              <h2 id="bind-wiki-label">选择团队知识库</h2>
              <p>{wiki || '输入团队知识库的 GitHub 地址。如果团队还没有知识库，可以在这里创建。'}</p>
            </div>
            <div className="actions">
              <Button kind={wiki ? 'secondary' : 'primary'} disabled={busy} action={() => setChoosing(true)}>
                {wiki ? '更换知识库' : '选择知识库'}
              </Button>
              {!wiki && (
                <Button kind="link" icon="plus" disabled={busy} action={() => showWikiSetup(false)}>
                  创建团队知识库
                </Button>
              )}
            </div>
          </section>
          {wiki && (
            <section className="access-row project-row" aria-labelledby="bind-project-label">
              <StepStatus
                state={projectState}
                label={projectState === '待就绪' ? (list ? '先检查知识库' : '正在读项目') : projectState}
              />
              <div className="access-value">
                <h2 id="bind-project-label">选择要连接的项目</h2>
                {!list ? (
                  <p role="status">正在读取项目…</p>
                ) : list.permissionError ? (
                  <div className="setup-feedback" role="alert">
                    <p>{list.permissionError} 获得权限后，点击「刷新项目」重试。</p>
                  </div>
                ) : list.initializationReason ? (
                  <p role="status">{list.initializationReason} 初始化会写入当前 Wiki 格式。</p>
                ) : list.error ? (
                  <div className="setup-feedback" role="alert">
                    <p>
                      {bound
                        ? '暂时无法读取远端项目列表。你仍可打开本地已绑定的项目。'
                        : '无法读取项目。请检查网络、仓库地址及当前 GitHub 账号的 Write 权限，再点「刷新项目」。'}
                    </p>
                    <details>
                      <summary>查看错误详情</summary>
                      {list.error}
                    </details>
                  </div>
                ) : list.projects.length > 1 ? (
                  <div className="project-choice-field">
                    <Icon name="folder" />
                    <select
                      aria-labelledby="bind-project-label"
                      value={projectId}
                      disabled={busy}
                      onChange={(e) => {
                        setProjectId(e.target.value);
                        setJoinError('');
                      }}
                    >
                      <option value="" disabled>
                        请选择项目
                      </option>
                      {list.projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {list.projects.some((other) => other.id !== p.id && other.title === p.title)
                            ? p.title + '（' + p.id + '）'
                            : p.title}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <p>{list.projects[0]?.title ?? '知识库中还没有项目'}</p>
                )}
              </div>
              {wiki && (
                <div className="actions">
                  {list?.initializationReason ? (
                    <Button disabled={busy} action={() => showWikiSetup(true)}>
                      初始化知识库
                    </Button>
                  ) : (
                    <Button
                      kind={emptyWiki ? 'primary' : 'link'}
                      icon="plus"
                      disabled={busy || !list || !!list.error || !!list.permissionError}
                      action={() => run(async () => setAdding(true))}
                    >
                      添加项目
                    </Button>
                  )}
                  <button
                    type="button"
                    className="link refresh-projects"
                    aria-label="刷新项目"
                    title="刷新项目"
                    disabled={busy || !list}
                    onClick={() => setRevision((n) => n + 1)}
                  >
                    <Icon name="refresh" />
                  </button>
                </div>
              )}
            </section>
          )}
          {(!emptyWiki || project) && (
            <section className="access-row" aria-labelledby="bind-directory-label">
              <StepStatus
                state={directoryState}
                label={dirError ? '请重选目录' : conflict ? '已连到其他库' : directoryState}
              />
              <div className="access-value">
                <h2 id="bind-directory-label">选择本地项目仓库</h2>
                <p>
                  {project?.dir ??
                    (unavailable ? (
                      '上次的目录：' + unavailable.dir
                    ) : (
                      <>
                        选择这个项目在本机的 Git 仓库根目录。团队知识会同步到该目录下的{' '}
                        <code>.superwiki/</code>。
                      </>
                    ))}
                </p>
                {dirError && (
                  <div role="alert" className="setup-feedback">
                    <strong>无法使用这个目录</strong>
                    <p>
                      {/git/i.test(dirError)
                        ? '请选择包含项目代码的 Git 仓库，或先将代码克隆到本机。'
                        : dirError}
                    </p>
                    {/git/i.test(dirError) && (
                      <details>
                        <summary>查看错误详情</summary>
                        {dirError}
                      </details>
                    )}
                  </div>
                )}
              </div>
              <Button disabled={busy || checkingDir} action={pickProject}>
                {project ? '更换仓库' : '选择本地仓库'}
              </Button>
            </section>
          )}
          {joinError && (
            <div className="setup-feedback join-feedback" role="alert">
              <strong>连接未完成，已保留你的选择</strong>
              <p>{joinError}</p>
            </div>
          )}
          {!emptyWiki && (
            <footer className="access-status">
              <div role={connectionProblem ? undefined : 'status'}>
                {connectionProblem ? (
                  <strong className="access-status-problem">
                    <Icon name="alert" />
                    <span>{connectionProblem}</span>
                  </strong>
                ) : (
                  <strong>{connectionStatus()}</strong>
                )}
                <p>
                  {conflict
                    ? '连接后会覆盖此目录原有的 ' + project?.repo + ' 绑定。'
                    : bound
                      ? '打开此目录已连接的项目。'
                      : !canJoin && !diagnostics.pending
                        ? '请在下方查看本机环境，处理提示后重新检查。'
                        : switching
                          ? '原项目的个人草稿会保留。你可以随时在项目设置中切换回来。'
                          : selected && project
                            ? '同步后即可打开项目首页、知识库和个人工作区。'
                            : ''}
                </p>
              </div>
              <Button
                kind={canConnect ? 'primary' : 'secondary'}
                disabled={busy || !canConnect}
                pending={connecting}
                pendingLabel="正在连接…"
                action={connect}
              >
                {bound ? '打开已绑定项目' : switching ? '切换并同步' : '连接并同步'}
              </Button>
            </footer>
          )}
        </div>
        <details className="setup-tools" ref={envPanel}>
          <summary>本机环境与更新</summary>
          <div className="local-settings">
            <EnvironmentDetails {...diagnostics} />
            <DesktopUpdater />
          </div>
        </details>
      </div>
      {choosing && (
        <WikiPicker
          selected={wiki}
          select={selectWiki}
          create={() => showWikiSetup(false)}
          close={() => setChoosing(false)}
        />
      )}
      {adding && list && (
        <Modal
          title="添加项目"
          close={() => setAdding(false)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setAdding(false)}>
                取消
              </Button>
              <Button
                type="submit"
                form="add-project"
                kind="primary"
                disabled={busy}
                pending={busy}
                pendingLabel="正在创建…"
              >
                创建项目
              </Button>
            </>
          }
        >
          <form
            id="add-project"
            onSubmit={(event) => {
              event.preventDefault();
              const title = String(new FormData(event.currentTarget).get('title')).trim();
              run(async () => {
                if (list.projects.some((p) => p.title === title))
                  throw Error('此项目已存在，请选择已有项目或更换项目名称。');
                const added = await api.addWikiProject(wiki, title);
                setProjectId(added.projectId);
                setRevision((n) => n + 1);
                setAdding(false);
              });
            }}
          >
            <p className="setup-note">此项目将添加到 {wiki}。</p>
            <ProjectNameField initial={project ? base(project.dir) : undefined} />
          </form>
        </Modal>
      )}
    </main>
  );
}

const repoModes = [
  ['new', '新建 GitHub 仓库'],
  ['existing', '使用已有仓库'],
] as const;

export function Onboarding() {
  const { run, error, busy } = useWorkbench();
  const navigate = useNavigate();
  const { initializeSelected, ...context }: AccessState & { initializeSelected?: boolean } =
    useLocation().state ?? {};
  const [mode, setMode] = useState<'new' | 'existing'>(initializeSelected ? 'existing' : 'new');
  const [owner, setOwner] = useState<string>();
  const [name, setName] = useState('team-wiki');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [address, setAddress] = useState(initializeSelected ? (context.repo ?? '') : '');
  const diagnostics = useEnvironmentDiagnostics(true);
  const git = diagnostics.tools.find((item) => item.tool === 'git');
  const gh = diagnostics.tools.find((item) => item.tool === 'gh');
  const blocked = diagnostics.pending || !git?.version || !gh?.login;
  const create = mode === 'new';
  const account = owner ?? gh?.login ?? '';
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="access-page create-page">
        <Button
          kind="link"
          icon="back"
          disabled={busy}
          action={() => run(async () => navigate('/welcome', { state: context }))}
        >
          返回
        </Button>
        <header className="setup-heading">
          <h1 tabIndex={-1}>{initializeSelected ? '初始化知识库' : '创建团队知识库'}</h1>
          <p>
            {initializeSelected
              ? '将在所选仓库的默认分支补齐知识库的公共文件。'
              : '先准备存放团队知识的 GitHub 仓库。建库后可以按需添加项目。'}
          </p>
        </header>
        <form
          className="access-board setup-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (blocked || busy) return;
            run(async () => {
              const { repo } = create
                ? await api.create(account.trim(), name.trim(), visibility)
                : await api.initialize(address.trim());
              await navigate('/welcome', {
                state: { ...context, repo, projectId: '', preparedRepo: repo },
              });
            });
          }}
        >
          <div className="setup-section repo-section">
            {!initializeSelected && (
              <TriggerModes
                label="GitHub 仓库"
                value={mode}
                choices={repoModes}
                disabled={busy}
                change={(next) => run(async () => setMode(next))}
              />
            )}
            {create ? (
              <div className="repo-fields">
                <div className="repo-path">
                  <label>
                    GitHub 账号或组织
                    <input
                      name="owner"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={account}
                      onChange={(e) => setOwner(e.target.value)}
                      placeholder="账号或组织名"
                    />
                  </label>
                  <span aria-hidden="true">/</span>
                  <label>
                    仓库名称
                    <input
                      name="name"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                </div>
                <div className="visibility-row">
                  <label>
                    仓库可见性
                    <select
                      value={visibility}
                      onChange={(e) => setVisibility(e.target.value as typeof visibility)}
                    >
                      <option value="private">私有</option>
                      <option value="public">公开</option>
                    </select>
                  </label>
                  <span className="setup-note">
                    {visibility === 'private'
                      ? '仅有仓库权限的成员可以查看。'
                      : '任何人都可以查看仓库中的知识。'}
                  </span>
                </div>
              </div>
            ) : (
              <label>
                团队知识库地址
                <input
                  required
                  aria-label="团队知识库地址"
                  aria-describedby="existing-repo-hint"
                  readOnly={initializeSelected}
                  autoComplete="off"
                  spellCheck={false}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="owner/team-wiki 或 GitHub 仓库地址"
                />
                <span id="existing-repo-hint" className="setup-note">
                  初始化会覆盖旧 Wiki 布局和冲突的模板路径。请确认你有仓库写入权限，且仓库已启用 Issues。
                </span>
              </label>
            )}
          </div>
          <footer className="setup-submit">
            {diagnostics.pending ? (
              <p className="setup-note" role="status">
                正在检查 Git 和 GitHub 登录状态…
              </p>
            ) : (
              blocked && (
                <div className="setup-problem" role="alert">
                  <div>
                    {diagnostics.error ||
                      [git?.detail, gh?.detail].filter(Boolean).join(' · ') ||
                      '请检查 Git 和 GitHub CLI 登录状态。'}
                  </div>
                  <Button icon="refresh" action={diagnostics.check}>
                    重新检查
                  </Button>
                </div>
              )
            )}
            {error && (
              <div className="error" role="alert">
                {error}
              </div>
            )}
            <Button
              type="submit"
              kind="primary"
              disabled={busy || blocked}
              pending={busy}
              pendingLabel="正在准备知识库…"
            >
              {create ? '创建知识库' : '初始化仓库'}
            </Button>
          </footer>
        </form>
      </div>
    </main>
  );
}
