import { ProjectChoices } from './ProjectSwitcher';
import type { settingsLoader, curatorLoader } from './loaders';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from './Icon';
import { api, curatorOwnerHint, errorText, labels, states, when } from './model';
import { Button, CopyPrompt, Heading, Status } from './ui';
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
          <button className="choice" onClick={() => run(async () => {
            const dir = await api.chooseDirectory();
            if (!dir) return;
            if (await api.openDirectory(dir)) window.location.reload();
            else await navigate('/join', { state: { dir } });
          })}>
            <Icon name="folder" />
            <span><strong>打开本地项目</strong><small>选择代码目录，自动识别已有的 Wiki 绑定</small></span>
            <Icon name="right" />
          </button>
          {choice('/create', 'create', '创建团队知识库', '为团队准备 GitHub 仓库和接入说明')}
          {choice('/join', 'join', '加入已有知识库', '将本地项目连接到团队仓库')}
        </div>
        {home.teams.length > 0 && <Button kind="link" action={() => go('/projects')}>返回项目列表</Button>}
      </div>
    </main>
  );
}

export function Onboarding() {
  const { home, go, run, report, error, busy } = useWorkbench();
  const { pathname, state } = useLocation();
  const team = state?.attach ? home.team?.repo ?? '' : '';
  const join = pathname === '/join',
    create = pathname === '/create';
  const title = join ? (team ? '加入本地代码项目' : '加入已有知识库') : create ? '创建团队知识库' : '初始化已有仓库';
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
                await api.create(
                  value('owner'),
                  value('name'),
                  value('visibility') as 'private' | 'public',
                );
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
              <label><input type="checkbox" name="readOnly" /> 只读接入，跳过个人账号和目录设置</label>
              <ul>
                <li>绑定所选项目与团队 Wiki，并从 GitHub 同步知识快照到本地。</li>
                <li>
                  在项目根目录安装 Codex Skill <code>.agents/skills/superwiki/SKILL.md</code>。
                </li>
                <li>
                  在 <code>.superwiki/</code> 保存项目配置和知识缓存，创建草稿目录，并将该目录加入 Git 本地忽略规则。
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
          {error && <div className="error" role="alert">{error}</div>}
        </form>
      </div>
    </main>
  );
}

export function Settings() {
  const { home, run, report, go } = useWorkbench();
  const navigate = useNavigate();
  const { info, prompt } = useLoaderData<typeof settingsLoader>();
  const [login, setLogin] = useState('正在读取…');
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
  return (
    <>
      <Heading title="项目设置" />
      <div className="settings-layout">
        <section className="settings-connection" aria-labelledby="connection-heading">
          <h2 id="connection-heading">项目连接</h2>
          <dl className="project-details">
            <dt>GitHub 知识库</dt>
            <dd>
              <a
                className="repository-link"
                href={url}
                onClick={(e) => {
                  e.preventDefault();
                  run(() => api.open(url));
                }}
              >
                {team} <Icon name="external" />
              </a>
            </dd>
            {home.project?.personal && <>
            <dt>GitHub 登录账号</dt>
            <dd data-login aria-live="polite">
              {login}
            </dd>
            </>}
            <dt>本地代码目录</dt>
            <dd>{home.project ? <code>{home.project.dir}</code> : '尚未加入'}</dd>
            {home.project && (
              <>
                <dt>知识快照</dt>
                <dd>
                  {snapshot ? (
                    <>
                      <Status tone={snapshot.stale ? 'warning' : 'success'}>
                        {snapshot.stale ? '离线快照' : '已同步'}
                      </Status>{' '}
                      <code className="commit-id" title={snapshot.commit}>
                        {snapshot.commit.slice(0, 12)}
                      </code>
                    </>
                  ) : info.status === 'rejected' ? (
                    <span className="error">{errorText(info.reason)}</span>
                  ) : (
                    '尚未同步'
                  )}
                </dd>
              </>
            )}
            {snapshot && (
              <>
                <dt>最近同步</dt>
                <dd>
                  <time dateTime={snapshot.syncedAt}>{when(snapshot.syncedAt)}</time>
                </dd>
              </>
            )}
          </dl>
          <div className="actions">
            {home.project ? (
              <Button
                icon="refresh"
                action={() =>
                  run(async () => {
                    const s = await api.sync();
                    await navigate('/settings');
                    report(s.stale ? '使用上次成功同步的版本' : '团队知识已刷新');
                  })
                }
              >
                刷新知识
              </Button>
            ) : (
              <Button kind="primary" action={() => run(async () => navigate('/join', { state: { attach: true } }))}>
                加入本地代码项目
              </Button>
            )}
            {home.project && !home.project.personal && <Button action={() => run(async () => {
              await api.join(home.project!.dir, home.project!.repo);
              window.location.reload();
            })}>设置个人目录</Button>}
            <Button action={() => go('/curator')}>{labels.curator}</Button>
            <Button action={() => run(async () => {
              await api.removeProject();
              window.location.reload();
            })}>从工作台移除</Button>
          </div>
          <p className="meta">{home.project
            ? '移除后仍可从本地目录重新打开。项目绑定、草稿和成员 Skill 都会保留。'
            : '移除只影响本机的工作台记录。'}</p>
        </section>
        <section className="settings-onboarding" aria-labelledby="onboarding-heading">
          <div className="onboarding-header">
            <h2 id="onboarding-heading">成员接入</h2>
            {prompt.status === 'fulfilled' && (
              <CopyPrompt key={prompt.value} text={prompt.value} kind="secondary" />
            )}
          </div>
          <p>在目标代码项目中打开 Agent 会话，粘贴以下说明。</p>
          {prompt.status === 'fulfilled' ? (
            <textarea
              className="member-prompt"
              aria-label="成员接入说明"
              readOnly
              spellCheck={false}
              value={prompt.value}
            />
          ) : (
            <p className="error" role="alert">
              {errorText(prompt.reason)}
            </p>
          )}
        </section>
      </div>
    </>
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

  useEffect(() => {
    setStatus(initial);
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await api.status(initial.repo);
        if (active) { setStatus(next); setReadError(''); }
      } catch (error) {
        if (active) setReadError(errorText(error));
      } finally {
        if (active) timer = setTimeout(refresh, curatorStatusRefreshMs);
      }
    }
    timer = setTimeout(refresh, curatorStatusRefreshMs);
    return () => { active = false; clearTimeout(timer); };
  }, [initial]);

  const selectedMode = status.running ? status.activeMode ?? config.mode : mode;
  const interval = status.pollIntervalMs === undefined ? null : `${status.pollIntervalMs / 1000} 秒`;
  const listenPort = status.running ? status.listenPort ?? config.port : port;

  function apply(start: boolean) {
    run(async () => {
      await api.configureCurator(repo, { mode, port: Number(port), publicUrl, secret });
      setSecret('');
      setStatus(start ? await api.start(repo) : await api.status(repo));
      report(start ? '本机已启动自动处理' : '触发配置已保存');
    });
  }
  function command(value: 'scan' | 'stop') {
    run(async () => {
      await api.controlCurator(repo, value);
      report(value === 'scan' ? '已请求补扫，请查看最近成功扫描时间' : '已请求停止，当前处理结束后可修改配置');
    });
  }
  return (
    <>
      <Heading title={labels.curator} desc={`启动后会在 ${repo} 的原 PR 中整理投稿，并在团队问题中引用已有答案，或请人查证。`} />
      <div className="curator-layout">
        <section className="panel curator-runtime" aria-labelledby="curator-runtime-heading">
          <div className="curator-panel-header">
            <h2 id="curator-runtime-heading">本机运行状态</h2>
            <span aria-live="polite">
              <Status tone={status.running ? 'success' : 'neutral'}>{status.running ? '正在运行' : '尚未运行'}</Status>
            </span>
          </div>
          {(readError || status.lastError) && <p className="message error" role="alert">{readError || status.lastError}</p>}
          <dl className="curator-metrics">
            {status.running && selectedMode === 'poll' && <div>
              <dt>轮询间隔</dt>
              <dd>{interval ?? '当前进程未报告'}</dd>
            </div>}
            <div>
              <dt>最近成功扫描</dt>
              <dd>{status.lastPollAt ? <time dateTime={status.lastPollAt}>{when(status.lastPollAt)}</time> : '尚无记录'}</dd>
            </div>
            {status.running && selectedMode === 'webhook' && <>
              <div>
                <dt>本机监听</dt>
                <dd>{status.listenPort ? <code>127.0.0.1:{status.listenPort}</code> : '尚未监听'}</dd>
              </div>
              <div>
                <dt>GitHub 投递</dt>
                <dd aria-live="polite">{status.delivery
                  ? '连接已验证 · ' + status.delivery.event + ' · ' + when(status.delivery.at)
                  : status.listenPort ? '等待首次签名投递（含 ping）' : '尚未验证'}</dd>
              </div>
            </>}
          </dl>
          <div className="curator-runtime-footer">
            {status.running && <div className="actions">
              <Button icon="refresh" kind="primary" action={() => command('scan')}>立即补扫</Button>
              <Button action={() => command('stop')}>停止本机自动处理</Button>
            </div>}
            <details className="curator-diagnostics">
              <summary>诊断信息</summary>
              <dl className="project-details">
                {status.delivery?.id && <><dt>投递 ID</dt><dd><code>{status.delivery.id}</code></dd></>}
                <dt>日志位置</dt><dd><code>{status.logFile}</code></dd>
              </dl>
            </details>
          </div>
        </section>
        <section className="panel curator-config" aria-labelledby="curator-config-heading">
          <h2 id="curator-config-heading">触发配置</h2>
          <fieldset disabled={status.running}>
            <label>触发方式
              <select value={selectedMode} onChange={e => setMode(e.target.value as typeof mode)} aria-describedby="curator-mode-hint">
                <option value="poll">定时轮询</option>
                <option value="webhook">GitHub Webhook</option>
              </select>
            </label>
            {selectedMode === 'webhook' && <>
              <label>公网 HTTPS 回调地址
                <input type="url" placeholder="https://wiki.example.com/github" value={status.running ? config.publicUrl : publicUrl} onChange={e => setPublicUrl(e.target.value)} />
              </label>
              <label>本机监听端口
                <input type="number" min="1" max="65535" value={listenPort} onChange={e => setPort(e.target.value)} />
              </label>
              <label>签名密钥
                <input type="password" autoComplete="new-password" value={secret} onChange={e => setSecret(e.target.value)}
                  placeholder={config.hasSecret ? '已设置，留空沿用' : '与 GitHub 仓库设置使用相同的密钥'} />
              </label>
            </>}
          </fieldset>
          {selectedMode === 'webhook' ? <>
            <p id="curator-mode-hint">启动时补扫一次，之后由 GitHub 事件触发。将公网回调转发至 <code>http://127.0.0.1:{listenPort}/github</code>。</p>
            <p>在仓库 Webhook 设置中选择 <code>application/json</code>，订阅 Pull requests、Pull request reviews、Pull request review comments、Issues 和 Issue comments。</p>
            <Button icon="external" action={() => run(() => api.open('https://github.com/' + repo + '/settings/hooks'))}>打开 GitHub Webhook 设置</Button>
          </> : <p id="curator-mode-hint">
            启动时立即扫描投稿和团队提问。{!status.running && (interval
              ? <>后续轮询间隔为 <strong>{interval}</strong>。</>
              : '请检查本机配置的轮询间隔。')}
          </p>}
          <p>{curatorOwnerHint}</p>
          {!status.running && <div className="actions">
            <Button kind="primary" action={() => apply(true)}>在本机启动 Curator</Button>
            <Button action={() => apply(false)}>保存配置</Button>
          </div>}
        </section>
        <section className="panel curator-recent" aria-labelledby="curator-recent-heading">
          <h2 id="curator-recent-heading">最近处理</h2>
          {status.recent.length ? (
            <div className="item-list">
              {status.recent.map((r) => (
                <button key={r.url} className="row-action" onClick={() => run(() => api.open(r.url))}>
                  <span>
                    <strong>{r.kind === 'bounty' ? '团队提问' : '投稿 PR'} #{r.number}</strong>
                    <small>{r.summary}</small>
                    <small>{states[r.status] || r.status} · <time dateTime={r.at}>{when(r.at)}</time></small>
                    {r.assignments?.map(event => (
                      <small key={event.id}>
                        {event.action === 'assigned' ? '指派给' : '解除指派'} @{event.login} · <time dateTime={event.at}>{when(event.at)}</time>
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
