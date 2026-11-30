import { useEffect, useState } from 'react';
import { api } from './model';
import { External } from './ui';

export function ReviewSkillRepository({
  repo,
  history,
  webhook,
  enabled,
}: {
  repo: string;
  history?: string;
  webhook: boolean;
  enabled: boolean;
}) {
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

  return (
    <>
      {target === '' && <p>启用或执行时，将从已接入的本地代码项目识别主仓。</p>}
      {target && (
        <p>
          项目主仓 <External url={'https://github.com/' + target}>{target}</External>
        </p>
      )}
      {webhook && target && (
        <External url={'https://github.com/' + target + '/settings/hooks'}>
          打开项目主仓的 Webhook 设置
        </External>
      )}
    </>
  );
}
