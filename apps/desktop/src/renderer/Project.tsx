import type { settingsLoader, curatorLoader } from './loaders';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useLocation, useNavigate } from 'react-router-dom';
import { Icon } from './Icon';
import { api, errorText, states, when } from './model';
import { Button, CopyPrompt, Heading, Refresh } from './ui';
import { useWorkbench } from './workbench';

export function Welcome() {
  const { go } = useWorkbench();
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
        <h1>SuperWiki</h1>
        <p>将代码项目连接到团队共享的知识库。</p>
        <div className="choices">
          {choice('/create', 'create', '创建团队知识库', '为团队准备 GitHub 仓库和接入说明')}
          {choice('/join', 'join', '加入已有知识库', '将本地项目连接到团队仓库')}
        </div>
      </div>
    </main>
  );
}

export function Onboarding() {
  const { home, go, run, report, error } = useWorkbench();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const team = home.team?.repo ?? '';
  const join = pathname === '/join',
    create = pathname === '/create';
  const title = join ? (team ? '加入本地代码项目' : '加入已有知识库') : '创建团队知识库';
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
        <h1>{title}</h1>
        <form
          key={pathname}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const value = (key: string) => String(data.get(key) ?? '').trim();
            run(async () => {
              if (join) await api.join(value('dir'), team || value('repo'));
              else if (create)
                await api.create(
                  value('owner'),
                  value('name'),
                  value('visibility') as 'private' | 'public',
                );
              else await api.initialize(value('repo'));
              if (join) await navigate('/knowledge', { state: { justJoined: true } });
              else await navigate('/');
              if (!join) report('知识库已初始化');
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
          <div className="actions">
            <button className="primary" type="submit">
              {join ? '加入并同步' : create ? '创建并初始化' : '初始化仓库'}
            </button>
            {!join && (
              <Button kind="link" action={() => go(create ? '/init' : '/create')}>
                {create ? '使用已有空仓库' : '新建 GitHub 仓库'}
              </Button>
            )}
          </div>
          <div className="error" role="alert">
            {error}
          </div>
        </form>
      </div>
    </main>
  );
}

export function Settings() {
  const { home, go, run, report } = useWorkbench();
  const navigate = useNavigate();
  const { info, prompt } = useLoaderData<typeof settingsLoader>();
  const [login, setLogin] = useState('正在读取…');
  useEffect(() => {
    let current = true;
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
  }, [info]);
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
            <dt>GitHub 登录账号</dt>
            <dd data-login aria-live="polite">
              {login}
            </dd>
            <dt>本地代码目录</dt>
            <dd>{home.project ? <code>{home.project.dir}</code> : '尚未加入'}</dd>
            {home.project && (
              <>
                <dt>知识快照</dt>
                <dd>
                  {snapshot ? (
                    <>
                      <span className={snapshot.stale ? 'warning' : 'snapshot-synced'}>
                        {snapshot.stale ? '离线快照' : '已同步'}
                      </span>{' '}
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
            <Button kind="primary" action={() => go('/join')}>
              加入本地代码项目
            </Button>
          )}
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

export function Curator() {
  const status = useLoaderData<typeof curatorLoader>();
  const { home, run, report } = useWorkbench();
  const navigate = useNavigate();
  return (
    <>
      <Heading title="Curator" desc="本机运行状态">
        <Refresh to="/curator" />
      </Heading>
      <section className="section">
        <p className="state">{status.running ? '正在运行' : '尚未运行'}</p>
        <p className="meta">最近轮询　{when(status.lastPollAt)}</p>
        {status.lastError && <p className="error">{status.lastError}</p>}
        <p className="meta log-path">
          日志位置　<span className="source">{status.logFile}</span>
        </p>
        {!status.running && (
          <div className="actions">
            <Button
              kind="primary"
              action={() =>
                run(async () => {
                  await api.start(home.team!.repo);
                  await navigate('/curator');
                  report('已取得 Curator 运行状态');
                })
              }
            >
              启动本机 Curator
            </Button>
          </div>
        )}
      </section>
      <section className="section">
        <h2>最近处理</h2>
        {status.recent.length ? (
          status.recent.map((r) => (
            <button key={r.url} className="row-action" onClick={() => run(() => api.open(r.url))}>
              <span>
                <strong>
                  {r.kind === 'bounty' ? '团队提问' : '投稿 PR'} #{r.number}　{states[r.status] || r.status}
                </strong>
                <small>{r.summary}</small>
              </span>
              <Icon name="external" />
            </button>
          ))
        ) : (
          <p className="muted">尚无本机处理记录。</p>
        )}
      </section>
    </>
  );
}
