import { useRef, useState } from 'react';
import { createPath, useLocation, useNavigate } from 'react-router-dom';
import type { ProjectSelection } from '../shared';
import { Icon } from './Icon';
import { api, base } from './model';
import { Button, Modal } from './ui';
import { useWorkbench } from './workbench';

function ProjectChoices({ dismiss }: { dismiss: () => void }) {
  const { home, run, busy } = useWorkbench();
  const location = useLocation();
  const navigate = useNavigate();
  const [unavailable, setUnavailable] = useState<ProjectSelection | null>(null);
  const [confirm, setConfirm] = useState(false);
  const choices = useRef<HTMLDivElement>(null);
  const names = new Set<string>();
  const duplicateNames = new Set<string>();
  for (const { dirs } of home.teams) {
    for (const dir of dirs) {
      const name = base(dir);
      if (names.has(name)) duplicateNames.add(name);
      names.add(name);
    }
  }
  return (
    <>
      {home.teams.map(({ repo, projectId, title, dirs }) => (
        <section key={repo + '/' + projectId} aria-label={repo + ' / ' + title}>
          <div className="choices">
            {dirs.map((dir) => {
              const current =
                home.team?.repo === repo && home.team.projectId === projectId && home.project?.dir === dir;
              return (
                <button
                  key={dir}
                  type="button"
                  className="choice"
                  disabled={busy}
                  ref={(button) => {
                    // Chromium reads the native attribute when opening a popover.
                    // React's autoFocus only requests focus when the button mounts.
                    button?.toggleAttribute('autofocus', current);
                  }}
                  title={dir}
                  aria-current={current || undefined}
                  onClick={() => {
                    if (current) {
                      dismiss();
                      return;
                    }
                    run(async () => {
                      try {
                        await api.switchProject({ repo, projectId, dir });
                        window.location.reload();
                      } catch (error) {
                        setUnavailable({ repo, projectId, dir });
                        throw error;
                      }
                    });
                  }}
                >
                  <Icon name="folder" />
                  <span>
                    <strong>{title}</strong>
                    <small>
                      {base(dir)} · {repo}
                    </small>
                    {duplicateNames.has(base(dir)) && <small>{home.parentLabels[dir]}</small>}
                  </span>
                  {current && <Icon name="check" />}
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {unavailable && (
        <div className="project-unavailable" ref={choices}>
          <p>无法打开项目目录</p>
          <code>{unavailable.dir}</code>
          <div className="actions">
            <Button
              disabled={busy}
              action={() =>
                run(async () => {
                  const dir = await api.chooseDirectory();
                  if (dir) {
                    await api.openDirectory(dir, unavailable.repo, unavailable.projectId, unavailable.dir);
                    window.location.reload();
                  }
                })
              }
            >
              重新选择代码文件夹
            </Button>
            <Button kind="link" disabled={busy} action={() => setConfirm(true)}>
              从工作台移除该记录
            </Button>
          </div>
          {confirm && choices.current && (
            <Modal
              container={choices.current}
              title="从工作台移除此项目？"
              close={() => setConfirm(false)}
              preventCancel={busy}
              actions={
                <>
                  <Button disabled={busy} action={() => setConfirm(false)}>
                    取消
                  </Button>
                  <Button
                    kind="destructive"
                    pending={busy}
                    pendingLabel="正在移除…"
                    action={() =>
                      run(async () => {
                        await api.removeProject(unavailable);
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
                <code>{unavailable.dir}</code>
              </div>
              <p>保留本地绑定和草稿。可访问的项目会关闭个人自动化。</p>
            </Modal>
          )}
        </div>
      )}
      {location.pathname !== '/welcome' && (
        <div className="project-actions actions">
          <Button
            kind="link"
            icon="plus"
            disabled={busy}
            action={() =>
              run(async () => navigate('/welcome', { state: { returnTo: createPath(location) } }))
            }
          >
            添加项目
          </Button>
        </div>
      )}
    </>
  );
}

export function ProjectSwitcher({ navigating = false }: { navigating?: boolean }) {
  const { home, busy } = useWorkbench();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const name = home.team?.title ?? '打开已有项目';
  return (
    <div className="project-switch" role="group" aria-label="当前项目" inert={navigating}>
      <button
        type="button"
        className="project-trigger"
        aria-label={'切换项目 · ' + name}
        aria-description={home.team?.repo}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="project-popup"
        popoverTarget="project-popup"
        disabled={busy}
        title={['切换项目', home.team?.title, home.team?.repo, home.project?.dir].filter(Boolean).join(' · ')}
      >
        <span className="mark">
          <Icon name="brand" />
        </span>
        <span className="project-identity">
          <strong>{name}</strong>
          {home.team && <small>{home.team.repo}</small>}
        </span>
        <Icon name="chevrons" />
      </button>
      <div
        id="project-popup"
        className="project-popup"
        popover="auto"
        ref={popup}
        role="dialog"
        aria-label="切换项目"
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        <ProjectChoices dismiss={() => popup.current?.hidePopover()} />
      </div>
    </div>
  );
}
