import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { Icon } from './Icon';
import { ProjectChoices } from './ProjectSwitcher';
import { api, errorText } from './model';
import { Button } from './ui';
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
