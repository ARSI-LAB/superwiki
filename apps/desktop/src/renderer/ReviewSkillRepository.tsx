import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { api } from './model';
import { useWorkbench } from './workbench';

export function ReviewSkillRepository({
  repo,
  history,
  enabled,
}: {
  repo: string;
  history?: string;
  enabled: boolean;
}) {
  const { run } = useWorkbench();
  const [target, setTarget] = useState<string>();
  useEffect(() => {
    let live = true;
    api.reviewSkillStatus().then(
      (state) => {
        if (live) setTarget(state.target);
      },
      () => {
        if (live) setTarget(undefined);
      },
    );
    return () => {
      live = false;
    };
  }, [repo, history, enabled]);
  const url = 'https://github.com/' + target;

  return (
    <>
      {target === '' && <p>启用或执行时，将从已接入的本地代码项目识别主仓。</p>}
      {target && (
        <dl className="assistant-repository">
          <dt>项目主仓</dt>
          <dd>
            <a
              href={url}
              onClick={(event) => {
                event.preventDefault();
                run(() => api.open(url));
              }}
            >
              <span>{target}</span>
              <Icon name="external" />
            </a>
          </dd>
        </dl>
      )}
    </>
  );
}
