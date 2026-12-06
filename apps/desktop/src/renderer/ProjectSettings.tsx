import { desktopPrompt } from '@superwiki/core/onboarding';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useNavigate } from 'react-router-dom';
import { DesktopUpdater } from './DesktopUpdater';
import { EnvironmentDiagnostics } from './EnvironmentDiagnostics';
import { Icon } from './Icon';
import type { settingsLoader } from './loaders';
import { api, base, errorText, when } from './model';
import { Button, CopyPrompt, Heading, Modal, Status, SyncKnowledgeButton } from './ui';
import { useWorkbench } from './workbench';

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
          <h2>{project ? base(project.dir) : home.team?.title}</h2>
        </header>
        <dl className="settings-facts">
          <div>
            <dt>团队知识库</dt>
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
                  <span>尚未连接。选择代码目录后，即可打开项目首页并使用个人工作区。</span>
                  <Button
                    kind="primary"
                    icon="folder"
                    action={() =>
                      run(async () =>
                        navigate('/welcome', { state: { attach: true, returnTo: '/settings' } }),
                      )
                    }
                  >
                    加入本地代码项目
                  </Button>
                </>
              )}
            </dd>
          </div>
          {project && (
            <div>
              <dt>知识库中的项目</dt>
              <dd>
                {home.team?.title ?? project.projectId}
                <Button
                  action={() =>
                    run(async () =>
                      navigate('/welcome', { state: { project, repo: project.repo, returnTo: '/settings' } }),
                    )
                  }
                >
                  更换绑定项目
                </Button>
              </dd>
            </div>
          )}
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
                      <span>{info.status === 'rejected' ? '无法读取' : '接入未完成'}</span>
                      <Button
                        action={() =>
                          run(async () =>
                            navigate('/welcome', {
                              state: {
                                project,
                                repo: project.repo,
                                projectId: project.projectId,
                                returnTo: '/settings',
                              },
                            }),
                          )
                        }
                      >
                        完成成员接入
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
              ? '项目会从工作台列表移除。之后可通过「本地代码目录」重新添加。'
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
              ? `本地代码、Wiki 绑定、草稿和已安装的 Skill 都会保留。${project.personal ? '该项目的个人自动化会关闭。' : ''}`
              : '这条记录将从本机工作台移除，GitHub 仓库会保留。'}
          </p>
        </Modal>
      )}
    </div>
  );
}
