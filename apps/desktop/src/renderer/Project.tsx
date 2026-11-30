import { desktopPrompt } from '@superwiki/core/onboarding';
import { TeamTaskCard } from './TeamTaskCard';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { ProjectChoices } from './ProjectSwitcher';
import { useCuratorStatus } from './useCuratorStatus';
import type { settingsLoader } from './loaders';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from './Icon';
import { api, base, curatorOwnerHint, errorText, labels, when } from './model';
import { Button, SyncKnowledgeButton, CopyPrompt, Heading, Modal, Status } from './ui';
import { useWorkbench } from './workbench';

export function Projects() {
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="form-page project-picker">
        <h1 tabIndex={-1}>切换项目</h1>
        <ProjectChoices />
      </div>
    </main>
  );
}

export function Welcome() {
  const { home, go, run } = useWorkbench();
  const navigate = useNavigate();
  function choice(path: string, icon: string, label: string, hint: string) {
    return (
      <button className="choice" onClick={() => go(path)}>
        <Icon name={icon} />
        <span>
          <strong>{label}</strong>
          <small>{hint}</small>
        </span>
        <Icon name="right" />
      </button>
    );
  }
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="welcome-inner">
        <span className="mark">
          <Icon name="brand" />
        </span>
        <h1 tabIndex={-1}>{home.teams.length ? '添加项目' : 'SuperWiki'}</h1>
        <p>将代码项目连接到团队共享的知识库。</p>
        <div className="choices">
          <button
            className="choice"
            onClick={() =>
              run(async () => {
                const dir = await api.chooseDirectory();
                if (!dir) return;
                if (await api.openDirectory(dir)) window.location.reload();
                else await navigate('/join', { state: { dir } });
              })
            }
          >
            <Icon name="folder" />
            <span>
              <strong>打开本地项目</strong>
              <small>选择代码目录，自动识别已有的 Wiki 绑定</small>
            </span>
            <Icon name="right" />
          </button>
          {choice('/create', 'create', '创建团队知识库', '为团队准备 GitHub 仓库和接入说明')}
          {choice('/join', 'join', '加入已有知识库', '将本地项目连接到团队仓库')}
        </div>
        <div className="local-settings">
          <EnvironmentDiagnostics />
          <DesktopUpdater />
        </div>
        {home.teams.length > 0 && (
          <Button kind="link" action={() => go('/projects')}>
            返回项目列表
          </Button>
        )}
      </div>
    </main>
  );
}

export function Onboarding() {
  const { home, go, run, report, error, busy } = useWorkbench();
  const { pathname, state } = useLocation();
  const team = state?.attach ? (home.team?.repo ?? '') : '';
  const join = pathname === '/join',
    create = pathname === '/create';
  const title = join
    ? team
      ? '加入本地代码项目'
      : '加入已有知识库'
    : create
      ? '创建团队知识库'
      : '初始化已有仓库';
  const owner = useRef<HTMLInputElement>(null);
  const dir = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const field = owner.current;
    if (field)
      api
        .login()
        .then((login) => {
          if (field.isConnected && !field.value) field.value = login;
        })
        .catch((err) => {
          if (field.isConnected) report(errorText(err));
        });
  }, [create, report]);
  return (
    <main className="welcome">
      <div className="chrome" />
      <div className="form-page">
        <Button kind="link" icon="back" action={() => go('/')}>
          返回
        </Button>
        <h1 tabIndex={-1}>{title}</h1>
        <form
          key={pathname}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (key: string) => String(data.get(key) ?? '').trim();
            run(async () => {
              if (join) {
                const joined = await api.join(value('dir'), team || value('repo'), data.has('readOnly'));
                sessionStorage.setItem('joinedProject', joined.projectDir);
              } else if (create)
                await api.create(value('owner'), value('name'), value('visibility') as 'private' | 'public');
              else await api.initialize(value('repo'));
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
                defaultValue={team}
                readOnly={!!team}
              />
            </label>
          )}
          {join && (
            <label>
              本地代码项目
              <span className="field-row">
                <input
                  required
                  ref={dir}
                  name="dir"
                  defaultValue={state?.dir ?? ''}
                  aria-label="本地代码项目"
                  placeholder="/path/to/project"
                />
                <Button
                  action={() =>
                    run(async () => {
                      const path = await api.chooseDirectory();
                      if (path && dir.current) dir.current.value = path;
                    })
                  }
                >
                  选择目录
                </Button>
              </span>
            </label>
          )}
          {join && (
            <section className="join-details" aria-labelledby="join-details-heading">
              <h2 id="join-details-heading">加入时会执行的操作</h2>
              <label className="checkbox-choice">
                <input type="checkbox" name="readOnly" />
                <span>只读接入，跳过个人账号和目录设置</span>
              </label>
              <ul>
                <li>绑定所选项目与团队 Wiki，并从 GitHub 同步知识快照到本地。</li>
                <li>
                  在项目根目录安装 Agent Skill <code>.agents/skills/superwiki/SKILL.md</code>。
                </li>
                <li>
                  在 <code>.superwiki/</code> 保存项目配置和知识缓存，创建草稿目录，并将该目录加入 Git
                  本地忽略规则。
                </li>
              </ul>
            </section>
          )}
          <div className="actions">
            <button className="primary" type="submit" disabled={busy}>
              {join ? '加入并同步' : create ? '创建并初始化' : '初始化仓库'}
            </button>
            {!join && (
              <Button kind="link" action={() => go(create ? '/init' : '/create')}>
                {create ? '使用已有空仓库' : '新建 GitHub 仓库'}
              </Button>
            )}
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

const onboardingModes = ['桌面客户端 + CLI', '仅 CLI'] as const;

function OnboardingSnippet({ cliPrompt }: { cliPrompt: string }) {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const text = active === 0 ? desktopPrompt(cliPrompt) : cliPrompt;
  return (
    <div className="onboarding-snippet">
      <div className="snippet-toolbar">
        <div className="snippet-tabs" role="tablist" aria-label="接入方式">
          {onboardingModes.map((label, index) => (
            <button
              key={label}
              id={'onboarding-tab-' + index}
              type="button"
              role="tab"
              aria-selected={active === index}
              aria-controls="onboarding-content"
              tabIndex={active === index ? 0 : -1}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              onClick={() => setActive(index)}
              onKeyDown={(event) => {
                let next;
                switch (event.key) {
                  case 'ArrowLeft':
                  case 'ArrowRight':
                    next = 1 - index;
                    break;
                  case 'Home':
                    next = 0;
                    break;
                  case 'End':
                    next = 1;
                    break;
                  default:
                    return;
                }
                event.preventDefault();
                setActive(next);
                tabs.current[next]?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <CopyPrompt key={text} text={text} kind="secondary" />
      </div>
      <div id="onboarding-content" role="tabpanel" aria-labelledby={'onboarding-tab-' + active}>
        <textarea
          className="settings-prompt"
          aria-label="成员接入说明"
          readOnly
          spellCheck={false}
          value={text}
        />
      </div>
    </div>
  );
}

export function Settings() {
  const { home, run, busy } = useWorkbench();
  const navigate = useNavigate();
  const { info, prompt } = useLoaderData<typeof settingsLoader>();
  const [login, setLogin] = useState('正在读取…');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  useEffect(() => {
    let current = true;
    if (!home.project?.personal) return;
    api.login().then(
      (value) => {
        if (current) setLogin('@' + value);
      },
      () => {
        if (current) setLogin('无法读取，请检查网络和 gh 登录状态');
      },
    );
    return () => {
      current = false;
    };
  }, [info, home.project?.personal]);
  const snapshot = info.status === 'fulfilled' ? info.value?.snapshot : null;
  const team = home.team?.repo || home.project?.repo;
  const url = 'https://github.com/' + team;
  const project = home.project;
  return (
    <div className="project-settings">
      <Heading title="项目设置" />
      <section className="settings-connection" aria-label="项目连接">
        <header className="settings-repository">
          <Icon name={project ? 'folder' : 'book'} />
          <h2>{project ? base(project.dir) : '团队知识库'}</h2>
        </header>
        <dl className="settings-facts">
          <div>
            <dt>团队 Wiki</dt>
            <dd>
              <a
                href={url}
                onClick={(event) => {
                  event.preventDefault();
                  run(() => api.open(url));
                }}
              >
                {team} <Icon name="external" />
              </a>
            </dd>
          </div>
          <div>
            <dt>本地代码目录</dt>
            <dd>
              {project ? (
                <code>{project.dir}</code>
              ) : (
                <>
                  <span>尚未加入</span>
                  <Button
                    kind="primary"
                    icon="folder"
                    action={() => run(async () => navigate('/join', { state: { attach: true } }))}
                  >
                    加入本地代码项目
                  </Button>
                </>
              )}
            </dd>
          </div>
          {project && (
            <>
              <div>
                <dt>{project.personal ? 'GitHub 登录账号' : '成员身份'}</dt>
                <dd>
                  {project.personal ? (
                    <span data-login aria-live="polite">
                      {login}
                    </span>
                  ) : (
                    <>
                      <span>{info.status === 'rejected' ? '无法读取' : '只读接入'}</span>
                      <Button
                        action={() =>
                          run(async () => {
                            await api.join(project.dir, project.repo);
                            window.location.reload();
                          })
                        }
                      >
                        设置个人目录
                      </Button>
                    </>
                  )}
                </dd>
              </div>
              <div>
                <dt>知识同步</dt>
                <dd>
                  <div className="settings-snapshot">
                    {snapshot ? (
                      <>
                        <Status tone={snapshot.stale ? 'warning' : 'success'}>
                          {snapshot.stale ? '离线快照' : '已同步'}
                        </Status>
                        <span>
                          最近同步 <time dateTime={snapshot.syncedAt}>{when(snapshot.syncedAt)}</time>
                        </span>
                        <span>
                          版本 <code title={snapshot.commit}>{snapshot.commit.slice(0, 12)}</code>
                        </span>
                      </>
                    ) : info.status === 'rejected' ? (
                      <span className="error" role="alert">
                        {errorText(info.reason)}
                      </span>
                    ) : (
                      '尚未同步'
                    )}
                  </div>
                  <SyncKnowledgeButton afterSync={() => navigate('/settings')} />
                </dd>
              </div>
            </>
          )}
        </dl>
      </section>

      <div className="local-settings">
        <EnvironmentDiagnostics />
        <DesktopUpdater />
      </div>
      <section className="settings-members" aria-labelledby="onboarding-heading">
        <header className="settings-action-row">
          <div>
            <h2 id="onboarding-heading">成员接入</h2>
            <p>成员可将提示词粘贴到本地代码项目的 Agent 会话，加入团队知识库。</p>
          </div>
        </header>
        {prompt.status === 'fulfilled' ? (
          <OnboardingSnippet cliPrompt={prompt.value} />
        ) : (
          <p className="error" role="alert">
            {errorText(prompt.reason)}
          </p>
        )}
      </section>

      <section className="settings-removal settings-action-row" aria-labelledby="remove-project-heading">
        <div>
          <h2 id="remove-project-heading">{project ? '移除本地项目' : '移除知识库记录'}</h2>
          <p id="remove-project-hint">
            {project
              ? '项目会从工作台列表移除。之后可通过「打开本地项目」重新添加。'
              : '移除这台电脑上的知识库记录，GitHub 仓库会保留。'}
          </p>
        </div>
        <Button
          kind="secondary settings-remove"
          describedBy="remove-project-hint"
          disabled={busy}
          action={() => setConfirmRemoval(true)}
        >
          从工作台移除
        </Button>
      </section>
      {confirmRemoval && (
        <Modal
          title={project ? '从工作台移除此项目？' : '从工作台移除此知识库记录？'}
          close={() => setConfirmRemoval(false)}
          preventCancel={busy}
          actions={
            <>
              <Button disabled={busy} action={() => setConfirmRemoval(false)}>
                取消
              </Button>
              <Button
                kind="destructive"
                disabled={busy}
                action={() =>
                  run(async () => {
                    await api.removeProject();
                    window.location.reload();
                  })
                }
              >
                确认移除
              </Button>
            </>
          }
        >
          <div className="settings-removal-target">
            <strong>{team}</strong>
            {project && <code>{project.dir}</code>}
          </div>
          <p>
            {project
              ? `本地代码、Wiki 绑定、草稿和已安装的 Skill 都会保留。${project.personal ? '该项目的个人助手会关闭。' : ''}`
              : '这条记录将从本机工作台移除，GitHub 仓库会保留。'}
          </p>
        </Modal>
      )}
    </div>
  );
}

export function Curator() {
  const { status, setStatus, readError } = useCuratorStatus();
  const { busy, run, report, home } = useWorkbench();
  const { repo } = status;
  const [starting, setStarting] = useState(false);
  const [stopPid, setStopPid] = useState<number>();
  const stopping = status.running && (status.stopping || (stopPid !== undefined && status.pid === stopPid));

  const hasTasks = Object.values(status.tasks).some(Boolean);
  function start() {
    run(async () => {
      setStarting(true);
      setStopPid(undefined);
      try {
        setStatus(await api.start(repo));
      } finally {
        setStarting(false);
      }
    });
  }
  function stop() {
    run(async () => {
      setStopPid(status.pid);
      try {
        await api.controlCurator(repo, 'stop');
        setStatus(await api.status(repo));
      } catch (error) {
        setStopPid(undefined);
        throw error;
      }
      report('已请求停止，当前处理结束后可修改配置');
    });
  }
  return (
    <div className="assistant-page">
      <header className="assistant-header">
        <div>
          <h1 tabIndex={-1}>{labels.curator}</h1>
          <p className="assistant-project">
            <Icon name="git" />
            {repo}
          </p>
        </div>
      </header>
      <div className="assistant-header">
        <div>
          <h2>自动化设置</h2>
          <p className="assistant-project">整理团队分享、跟进提问，按项目经验更新检视 Skill。</p>
          <p className="assistant-project">
            上次开启　
            {status.lastEnabledAt ? (
              <time dateTime={status.lastEnabledAt}>{when(status.lastEnabledAt)}</time>
            ) : (
              '尚无记录'
            )}
          </p>
        </div>
        <div className="actions">
          <Status tone={status.running ? 'success' : 'neutral'}>
            {status.running ? '运行中' : '已关闭'}
          </Status>
          <Button
            pending={Boolean(starting || stopping)}
            kind={status.running ? 'destructive' : 'primary'}
            disabled={busy || status.scanningOnce || (!status.running && !hasTasks)}
            action={() => (status.running ? stop() : start())}
          >
            {starting
              ? '正在启动…'
              : stopping
                ? '正在停止…'
                : status.running
                  ? '关闭团队助手'
                  : '开启团队助手'}
          </Button>
        </div>
        <div className="assistant-feedback">
          {readError || status.lastError ? (
            <p className="message error" role="alert">
              {readError || status.lastError}
            </p>
          ) : (
            <p className="assistant-notice">
              {!hasTasks ? '请先选择需要自动处理的任务。' : curatorOwnerHint}
            </p>
          )}
        </div>
      </div>
      <div className="assistant-task-grid">
        {(['submission', 'dreaming', 'bounty', 'reviewSkill'] as const).map((kind) => (
          <TeamTaskCard
            key={repo + kind + (home.project?.dir ?? '')}
            kind={kind}
            status={status}
            update={setStatus}
            stopping={Boolean(stopping)}
          />
        ))}
      </div>
    </div>
  );
}
