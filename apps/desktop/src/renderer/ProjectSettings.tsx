import { desktopPrompt } from '@superwiki/core/onboarding';
import { useEffect, useRef, useState } from 'react';
import { useLoaderData, useNavigate } from 'react-router-dom';
import { ProjectSkill } from './ProjectSkill';
import { CollectorModelSettings } from './CollectorModelSettings';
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
  const { info, prompt, appearance: initialAppearance } = useLoaderData<typeof settingsLoader>();
  const [appearance, setAppearance] = useState(initialAppearance);
  const [login, setLogin] = useState('正在读取…');
  const [confirmRemoval, setConfirmRemoval] = useState(false);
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
  const project = home.project!;
  const team = project.repo;
  const url = 'https://github.com/' + team;
  function configureConnection() {
    return run(async () =>
      navigate('/welcome', {
        state: {
          dir: project.dir,
          repo: project.repo,
          projectId: project.projectId,
          returnTo: '/settings',
        },
      }),
    );
  }
  return (
    <div className="project-settings">
      <Heading title="项目设置" desc="查看这个项目连接的知识库、本地代码目录和 GitHub 账号。" />
      <section className="settings-members settings-action-row">
        <div>
          <h2>
            <label htmlFor="desktop-appearance">外观</label>
          </h2>
          <p>适用于这台设备上的所有 SuperWiki 项目。</p>
        </div>
        <select
          id="desktop-appearance"
          value={appearance}
          disabled={busy}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (value === 'system' || value === 'light' || value === 'dark')
              run(async () => {
                await api.setAppearance(value);
                setAppearance(value);
              }, false);
          }}
        >
          <option value="system">跟随系统</option>
          <option value="light">浅色</option>
          <option value="dark">深色</option>
        </select>
      </section>
      <section className="settings-connection" aria-label="项目连接">
        <header className="settings-repository">
          <Icon name="folder" />
          <h2>{base(project.dir)}</h2>
          <Button icon="connection" disabled={busy} action={configureConnection}>
            配置项目连接
          </Button>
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
            <dt>本地项目仓库</dt>
            <dd>
              <code>{project.dir}</code>
            </dd>
          </div>
          <div>
            <dt>知识库中的项目</dt>
            <dd>{home.team?.title ?? project.projectId}</dd>
          </div>
          <div>
            <dt>GitHub 登录账号</dt>
            <dd>
              <span data-login aria-live="polite">
                {login}
                {project.memberLogin &&
                  login.startsWith('@') &&
                  login.toLowerCase() !== '@' + project.memberLogin &&
                  '（本地绑定 @' + project.memberLogin + '，可通过「配置项目连接」重新接入）'}
              </span>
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
        </dl>
      </section>

      <section className="settings-members project-skill-card" aria-labelledby="project-skill-heading">
        <ProjectSkill key={JSON.stringify([project.dir, project.repo, project.projectId])} />
      </section>
      <CollectorModelSettings />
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
          <h2 id="remove-project-heading">移除本地项目</h2>
          <p id="remove-project-hint">
            项目会从工作台列表移除。之后可在「连接项目」中选择同一个本地仓库，重新添加。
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
          title="从工作台移除此项目？"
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
            <code>{project.dir}</code>
          </div>
          <p>本地代码、Wiki 绑定、草稿和已安装的 Skill 都会保留。该项目的个人自动化会关闭。</p>
        </Modal>
      )}
    </div>
  );
}
