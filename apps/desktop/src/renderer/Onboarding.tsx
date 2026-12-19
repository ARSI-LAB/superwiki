import { ProjectSwitcher } from './ProjectSwitcher';
import { DirectoryStep, ProjectStep, WikiStep } from './ConnectionSteps';
import { useConnectionEnvironment, useProjectConnection } from './useProjectConnection';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDetails } from './EnvironmentDiagnostics';
import { Icon } from './Icon';
import { api, base } from './model';
import { Button, TriggerModes } from './ui';
import { useWorkbench } from './workbench';
import './onboarding.css';

interface AccessState {
  dir?: string;
  preparedRepo?: string;
  repo?: string;
  projectId?: string;
  recover?: boolean;
  returnTo?: string;
}

export function Welcome() {
  const { home, go, busy } = useWorkbench();
  const navigate = useNavigate();
  const state: AccessState = useLocation().state ?? {};
  const unavailable = home.unavailableProject;
  const { environment, wiki, projects, directory, connection } = useProjectConnection({
    dir: state.dir,
    repo: state.repo ?? unavailable?.repo ?? '',
    projectId: state.projectId ?? (state.repo ? '' : unavailable?.projectId) ?? '',
  });
  const { diagnostics, canJoin } = environment;
  const { project } = directory;
  const { emptyWiki, projectId } = projects;
  const { connectionProblem, status, detail, label, canConnect, joinError, connecting, connect } = connection;
  const envPanel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!diagnostics.pending && !canJoin && envPanel.current) envPanel.current.open = true;
  }, [canJoin, diagnostics.pending]);
  const prepared = !!wiki.repo && wiki.repo === state.preparedRepo;
  function showWikiSetup(initializeSelected: boolean) {
    return navigate('/create', {
      state: {
        ...state,
        dir: project?.dir,
        repo: wiki.repo,
        projectId,
        initializeSelected,
      },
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
                : '先选择 GitHub 上的团队知识库和库中的项目，再指定本机的代码目录。'}
          </p>
        </header>
        <div className="access-board">
          <WikiStep wiki={wiki} create={() => showWikiSetup(false)} />
          {wiki.repo && (
            <ProjectStep
              projects={projects}
              initialTitle={project ? base(project.dir) : undefined}
              initialize={() => showWikiSetup(true)}
            />
          )}
          {(!emptyWiki || project) && <DirectoryStep directory={directory} previousDir={unavailable?.dir} />}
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
                  <strong>{status}</strong>
                )}
                <p>{detail}</p>
              </div>
              <Button
                kind={canConnect ? 'primary' : 'secondary'}
                disabled={busy || !canConnect}
                pending={connecting}
                pendingLabel="正在连接…"
                action={connect}
              >
                {label}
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
    </main>
  );
}

const repoModes = [
  ['new', '新建 GitHub 仓库'],
  ['existing', '使用已有仓库'],
] as const;

export function Onboarding() {
  const { run, error, busy } = useWorkbench();
  const failure = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && !busy) {
      failure.current?.focus({ preventScroll: true });
      failure.current?.closest('footer')?.scrollIntoView({ block: 'nearest' });
    }
  }, [error, busy]);
  const navigate = useNavigate();
  const { initializeSelected, ...context }: AccessState & { initializeSelected?: boolean } =
    useLocation().state ?? {};
  const [mode, setMode] = useState<'new' | 'existing'>(initializeSelected ? 'existing' : 'new');
  const [owner, setOwner] = useState<string>();
  const [name, setName] = useState('team-wiki');
  const [visibility, setVisibility] = useState<'private' | 'public'>('private');
  const [address, setAddress] = useState(initializeSelected ? (context.repo ?? '') : '');
  const { diagnostics, git, gh, canJoin } = useConnectionEnvironment();
  const blocked = !canJoin;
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
              <div ref={failure} tabIndex={-1} className="error" role="alert">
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
