import { useRef, useState } from 'react';
import type { ProjectSelection } from '../shared';
import { Icon } from './Icon';
import { api, base } from './model';
import { Button } from './ui';
import { useWorkbench } from './workbench';

export function ProjectChoices({ dismiss }: { dismiss?: () => void }) {
  const { home, go, run, busy } = useWorkbench();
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
      {home.teams.map(({ repo, dirs }) => (
        <section key={repo} aria-label={repo}>
          <div className="choices">
            {(dirs.length ? dirs : [null]).map((dir) => {
              const current = home.team?.repo === repo && (home.project?.dir ?? null) === dir;
              return (
                <button
                  key={dir ?? repo}
                  type="button"
                  className="choice"
                  disabled={busy}
                  ref={(button) => {
                    // Chromium reads the native attribute when opening a popover.
                    // React's autoFocus only requests focus when the button mounts.
                    button?.toggleAttribute('autofocus', Boolean(dismiss && current));
                  }}
                  title={dir ?? undefined}
                  aria-current={current || undefined}
                  onClick={() => {
                    if (current && dismiss) {
                      dismiss();
                      return;
                    }
                    run(async () => {
                      try {
                        await api.switchProject({ repo, dir });
                        window.location.reload();
                      } catch (error) {
                        setUnavailable({ repo, dir });
                        throw error;
                      }
                    });
                  }}
                >
                  <Icon name={dir ? 'folder' : 'book'} />
                  <span>
                    <strong>{dir ? base(dir) : repo}</strong>
                    <small>{dir ? '团队 Wiki · ' + repo : '尚未接入本地项目'}</small>
                    {dir && duplicateNames.has(base(dir)) && <small>{home.parentLabels[dir]}</small>}
                  </span>
                  {current &&
                    (dismiss ? <Icon name="check" /> : <small className="current-project">当前</small>)}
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
      <div className="project-actions actions">
        <Button kind={dismiss ? 'link' : 'primary'} icon="plus" action={() => go('/welcome')}>
          添加项目
        </Button>
        {!dismiss && home.team && <Button action={() => go('/')}>返回当前项目</Button>}
      </div>
    </>
  );
}

export function ProjectSwitcher() {
  const { home, busy } = useWorkbench();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const name = home.project ? base(home.project.dir) : (home.team?.repo ?? '团队知识库');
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
