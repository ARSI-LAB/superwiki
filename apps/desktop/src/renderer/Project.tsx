import { desktopPrompt } from '@superwiki/core/onboarding';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { ProjectChoices } from './ProjectSwitcher';
import type { settingsLoader, curatorLoader } from './loaders';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from './Icon';
import { api, curatorOwnerHint, errorText, labels, states, when } from './model';
import { Button, CopyPrompt, Heading, Modal, Status, TriggerModes } from './ui';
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
        <EnvironmentDiagnostics />
        <DesktopUpdater />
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
  const { home, run, report, busy } = useWorkbench();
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
      <EnvironmentDiagnostics />
      <DesktopUpdater />
      <section className="settings-connection" aria-label="项目连接">
        <header className="settings-repository">
          <span className="settings-book">
            <Icon name="book" />
          </span>
          <div>
            <h2>GitHub 知识库</h2>
            <a
              href={url}
              onClick={(event) => {
                event.preventDefault();
                run(() => api.open(url));
              }}
            >
              {team} <Icon name="external" />
            </a>
          </div>
        </header>
        <dl className="settings-facts">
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
                <dt>知识快照</dt>
                <dd>
                  <div className="settings-snapshot">
                    {snapshot ? (
                      <>
                        <Status tone={snapshot.stale ? 'warning' : 'success'}>
                          {snapshot.stale ? '离线快照' : '已同步'}
                        </Status>
                        <code title={snapshot.commit}>{snapshot.commit.slice(0, 12)}</code>
                        <span>
                          最近同步 <time dateTime={snapshot.syncedAt}>{when(snapshot.syncedAt)}</time>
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
                  <Button
                    icon="refresh"
                    action={() =>
                      run(async () => {
                        const updated = await api.sync();
                        await navigate('/settings');
                        report(updated.stale ? '使用上次成功同步的版本' : '团队知识已刷新');
                      })
                    }
                  >
                    刷新知识
                  </Button>
                </dd>
              </div>
            </>
          )}
        </dl>
      </section>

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

const curatorStatusRefreshMs = 2_000;

export function Curator() {
  const initial = useLoaderData<typeof curatorLoader>();
  const [status, setStatus] = useState(initial);
  const { run, report } = useWorkbench();
  const { repo, config } = status;
  const [mode, setMode] = useState(config.mode);
  const [port, setPort] = useState(String(config.port));
  const [publicUrl, setPublicUrl] = useState(config.publicUrl);
  const [secret, setSecret] = useState('');
  const [readError, setReadError] = useState('');
  const [starting, setStarting] = useState(false);
  const [stopPid, setStopPid] = useState<number>();
  const stopping = status.running && (status.stopping || (stopPid !== undefined && status.pid === stopPid));

  useEffect(() => {
    setStatus(initial);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.status(initial.repo);
        if (active) {
          setStatus(next);
          setReadError('');
        }
      } catch (error) {
        if (active) setReadError(errorText(error));
      } finally {
        if (active) timer = setTimeout(refresh, curatorStatusRefreshMs);
      }
    }
    timer = setTimeout(refresh, curatorStatusRefreshMs);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [initial]);

  const selectedMode = status.running ? (status.activeMode ?? config.mode) : mode;
  const interval = status.pollIntervalMs === undefined ? null : `${status.pollIntervalMs / 1000} 秒`;
  const listenPort = status.running ? (status.listenPort ?? config.port) : port;

  function apply(start: boolean) {
    run(async () => {
      setStarting(start);
      if (start) setStopPid(undefined);
      try {
        await api.configureCurator(repo, { mode, port: Number(port), publicUrl, secret });
        setSecret('');
        setStatus(start ? await api.start(repo) : await api.status(repo));
        report(start ? '本机已启动自动处理' : '触发配置已保存');
      } finally {
        setStarting(false);
      }
    });
  }
  function command(value: 'scan' | 'stop') {
    run(async () => {
      if (value === 'stop') setStopPid(status.pid);
      try {
        await api.controlCurator(repo, value);
      } catch (error) {
        if (value === 'stop') setStopPid(undefined);
        throw error;
      }
      report(
        value === 'scan' ? '已请求补扫，请查看最近成功扫描时间' : '已请求停止，当前处理结束后可修改配置',
      );
    });
  }
  return (
    <>
      <Heading
        title={labels.curator}
        desc={`启动后会在 ${repo} 的原 PR 中整理分享，并在团队问题中引用已有答案，或请人查证。`}
      />
      <div className="curator-layout">
        <section className="panel curator-runtime" aria-labelledby="curator-runtime-heading">
          <div className="curator-panel-header">
            <div className="actions">
              <h2 id="curator-runtime-heading">本机运行状态</h2>
              <span aria-live="polite">
                <Status tone={status.running ? 'success' : 'neutral'}>
                  {status.running ? '正在运行' : '尚未运行'}
                </Status>
              </span>
            </div>
            <Button
              kind={status.running && !starting ? 'destructive' : 'primary'}
              pending={starting || stopping}
              action={() => (status.running ? command('stop') : apply(true))}
            >
              {starting
                ? '正在启动…'
                : stopping
                  ? '正在停止…'
                  : status.running
                    ? '停止本机自动处理'
                    : '在本机启动团队助手'}
            </Button>
          </div>
          {(readError || status.lastError) && (
            <p className="message error" role="alert">
              {readError || status.lastError}
            </p>
          )}
          <dl className="curator-metrics">
            {status.running && selectedMode === 'poll' && (
              <div>
                <dt>轮询间隔</dt>
                <dd>{interval ?? '当前进程未报告'}</dd>
              </div>
            )}
            <div>
              <dt>最近成功扫描</dt>
              <dd>
                {status.lastPollAt ? (
                  <time dateTime={status.lastPollAt}>{when(status.lastPollAt)}</time>
                ) : (
                  '尚无记录'
                )}
              </dd>
            </div>
            {status.running && selectedMode === 'webhook' && (
              <>
                <div>
                  <dt>本机监听</dt>
                  <dd>{status.listenPort ? <code>127.0.0.1:{status.listenPort}</code> : '尚未监听'}</dd>
                </div>
                <div>
                  <dt>GitHub 投递</dt>
                  <dd aria-live="polite">
                    {status.delivery
                      ? '连接已验证 · ' + status.delivery.event + ' · ' + when(status.delivery.at)
                      : status.listenPort
                        ? '等待首次签名投递（含 ping）'
                        : '尚未验证'}
                  </dd>
                </div>
              </>
            )}
          </dl>
          <div className="curator-runtime-footer">
            {status.running && (
              <div className="actions">
                <Button icon="refresh" kind="primary" disabled={stopping} action={() => command('scan')}>
                  立即补扫
                </Button>
              </div>
            )}
            <details className="curator-diagnostics">
              <summary>诊断信息</summary>
              <dl className="project-details">
                {status.delivery?.id && (
                  <>
                    <dt>投递 ID</dt>
                    <dd>
                      <code>{status.delivery.id}</code>
                    </dd>
                  </>
                )}
                <dt>日志位置</dt>
                <dd>
                  <code>{status.logFile}</code>
                </dd>
              </dl>
            </details>
          </div>
        </section>
        <section className="panel curator-config" aria-labelledby="curator-config-heading">
          <h2 id="curator-config-heading">触发配置</h2>
          <TriggerModes<typeof mode>
            label="触发方式"
            value={selectedMode}
            disabled={status.running}
            describedBy="curator-mode-hint"
            choices={[
              ['poll', '定时轮询'],
              ['webhook', 'GitHub Webhook'],
            ]}
            change={setMode}
          />
          {selectedMode === 'webhook' && (
            <fieldset disabled={status.running}>
              <label>
                公网 HTTPS 回调地址
                <input
                  type="url"
                  placeholder="https://wiki.example.com/github"
                  value={status.running ? config.publicUrl : publicUrl}
                  onChange={(e) => setPublicUrl(e.target.value)}
                />
              </label>
              <label>
                本机监听端口
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={listenPort}
                  onChange={(e) => setPort(e.target.value)}
                />
              </label>
              <label>
                签名密钥
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder={config.hasSecret ? '已设置，留空沿用' : '与 GitHub 仓库设置使用相同的密钥'}
                />
              </label>
            </fieldset>
          )}
          {selectedMode === 'webhook' ? (
            <>
              <p id="curator-mode-hint">
                启动时补扫一次，之后由 GitHub 事件触发。将公网回调转发至{' '}
                <code>http://127.0.0.1:{listenPort}/github</code>。
              </p>
              <p>
                在仓库 Webhook 设置中选择 <code>application/json</code>，订阅 Pull requests、Pull request
                reviews、Pull request review comments、Issues 和 Issue comments。
              </p>
              <Button
                icon="external"
                action={() => run(() => api.open('https://github.com/' + repo + '/settings/hooks'))}
              >
                打开 GitHub Webhook 设置
              </Button>
            </>
          ) : (
            <p id="curator-mode-hint">
              启动时立即扫描分享和团队提问。
              {!status.running &&
                (interval ? (
                  <>
                    后续轮询间隔为 <strong>{interval}</strong>。
                  </>
                ) : (
                  '请检查本机配置的轮询间隔。'
                ))}
            </p>
          )}
          <p>{curatorOwnerHint}</p>
          {!status.running && (
            <div className="actions">
              <Button action={() => apply(false)}>保存配置</Button>
            </div>
          )}
        </section>
        <section className="panel curator-recent" aria-labelledby="curator-recent-heading">
          <h2 id="curator-recent-heading">最近处理</h2>
          {status.recent.length ? (
            <div className="item-list">
              {status.recent.map((r) => (
                <button key={r.url} className="row-action" onClick={() => run(() => api.open(r.url))}>
                  <span>
                    <strong>
                      {r.kind === 'bounty' ? '团队提问' : '分享 PR'} #{r.number}
                    </strong>
                    <small>{r.summary}</small>
                    <small>
                      {states[r.status] || r.status} · <time dateTime={r.at}>{when(r.at)}</time>
                    </small>
                    {r.assignments?.map((event) => (
                      <small key={event.id}>
                        {event.action === 'assigned' ? '指派给' : '解除指派'} @{event.login} ·{' '}
                        <time dateTime={event.at}>{when(event.at)}</time>
                      </small>
                    ))}
                  </span>
                  <Icon name="external" />
                </button>
              ))}
            </div>
          ) : (
            <p className="muted">尚无本机处理记录。</p>
          )}
        </section>
      </div>
    </>
  );
}
