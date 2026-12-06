import { useRef, useState } from 'react';
import { createPath, useLocation, useNavigate } from 'react-router-dom';
import type { ProjectSelection } from '../shared';
import { Icon } from './Icon';
import { api, base } from './model';
import { Button } from './ui';
import { useWorkbench } from './workbench';

function ProjectChoices({ dismiss }: { dismiss: () => void }) {
  const { home, run, busy } = useWorkbench();
  const location = useLocation();
  const navigate = useNavigate();
  const [unavailable, setUnavailable] = useState<ProjectSelection | null>(null);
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
      {home.teams.map(({ repo, projectId, dirs }) => (
        <section key={repo + '/' + projectId} aria-label={repo + ' / ' + projectId}>
          <div className="choices">
            {(dirs.length ? dirs : [null]).map((dir) => {
              const current =
                home.team?.repo === repo &&
                home.team.projectId === projectId &&
                (home.project?.dir ?? null) === dir;
              return (
                <button
                  key={dir ?? repo}
                  type="button"
                  className="choice"
                  disabled={busy}
                  ref={(button) => {
                    // Chromium reads the native attribute when opening a popover.
                    // React's autoFocus only requests focus when the button mounts.
                    button?.toggleAttribute('autofocus', current);
                  }}
                  title={dir ?? undefined}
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
                  <Icon name={dir ? 'folder' : 'book'} />
                  <span>
                    <strong>{projectId}</strong>
                    <small>{dir ? base(dir) + ' · ' + repo : repo}</small>
                    {dir && duplicateNames.has(base(dir)) && <small>{home.parentLabels[dir]}</small>}
                  </span>
                  {current && <Icon name="check" />}
                </button>
              );
            })}
          </div>
        </section>
      ))}
      {unavailable && (
        <div className="project-unavailable">
          <p>无法打开 {unavailable.dir ?? unavailable.repo}</p>
          <Button
            action={() =>
              run(async () => {
                await api.removeProject(unavailable);
                window.location.reload();
              })
            }
          >
            从工作台移除该记录
          </Button>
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

export function ProjectSwitcher() {
  const { home, busy } = useWorkbench();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const name = home.team?.projectId ?? '打开已有项目';
  return (
    <div className="project-switch" role="group" aria-label="当前项目">
      <button
        type="button"
        className="project-trigger"
        aria-label="切换项目"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="project-popup"
        popoverTarget="project-popup"
        disabled={busy}
        title={['切换项目', home.team?.repo, home.project?.dir].filter(Boolean).join(' · ')}
      >
        <Icon name={home.project ? 'folder' : 'book'} />
        <strong>{name}</strong>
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
