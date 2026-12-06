import { useState } from 'react';
import { Icon } from './Icon';
import { TeamTaskCard } from './TeamTaskCard';
import { api, curatorOwnerHint, labels, when } from './model';
import { Button, Status } from './ui';
import { useCuratorStatus } from './useCuratorStatus';
import { useSettingsSave } from './useSettingsSave';
import { useWorkbench } from './workbench';

export function Curator() {
  const { status, setStatus, readError } = useCuratorStatus();
  const { busy, run, report, home } = useWorkbench();
  const { saveSetting, saveError, saving } = useSettingsSave();
  const { repo } = status;
  const [starting, setStarting] = useState(false);
  const [stopPid, setStopPid] = useState<number>();
  const stopping = status.running && (status.stopping || (stopPid !== undefined && status.pid === stopPid));

  const hasTasks = Object.values(status.tasks).some(Boolean);
  function start() {
    run(async () => {
      setStarting(true);
      setStopPid(undefined);
      try {
        setStatus(await api.start(repo));
      } finally {
        setStarting(false);
      }
    });
  }
  function stop() {
    run(async () => {
      setStopPid(status.pid);
      try {
        await api.controlCurator(repo, 'stop');
        setStatus(await api.status(repo));
      } catch (error) {
        setStopPid(undefined);
        throw error;
      }
      report('已请求停止，当前处理结束后可修改配置');
    });
  }
  return (
    <div className="assistant-page">
      <header className="assistant-header">
        <div>
          <h1 tabIndex={-1}>{labels.curator}</h1>
          <p className="assistant-project">
            <Icon name="git" />
            {repo}
          </p>
        </div>
      </header>
      <div className="assistant-header">
        <div>
          <h2>自动化设置</h2>
          <p className="assistant-project">整理团队分享、跟进提问，按项目经验更新检视 Skill。</p>
          <p className="assistant-project">
            上次开启　
            {status.lastEnabledAt ? (
              <time dateTime={status.lastEnabledAt}>{when(status.lastEnabledAt)}</time>
            ) : (
              '尚无记录'
            )}
          </p>
        </div>
        <div className="actions">
          <Status tone={status.running ? 'success' : 'neutral'}>
            {status.running ? '运行中' : '已关闭'}
          </Status>
          <Button
            pending={Boolean(starting || stopping)}
            kind={status.running ? 'destructive' : 'primary'}
            disabled={busy || status.scanningOnce || (!status.running && !hasTasks)}
            action={() => (status.running ? stop() : start())}
          >
            {starting
              ? '正在启动…'
              : stopping
                ? '正在停止…'
                : status.running
                  ? '关闭团队自动化'
                  : '开启团队自动化'}
          </Button>
        </div>
        <div className="assistant-feedback">
          {saveError || readError || status.lastError ? (
            <p className="message error" role="alert">
              {saveError || readError || status.lastError}
            </p>
          ) : (
            <p className="assistant-notice" role="status">
              {saving ? '正在保存设置…' : !hasTasks ? '请先选择需要自动处理的任务。' : curatorOwnerHint}
            </p>
          )}
        </div>
      </div>
      <div className="assistant-task-grid">
        {(['submission', 'dreaming', 'bounty', 'reviewSkill'] as const).map((kind) => (
          <TeamTaskCard
            key={repo + kind + (home.project?.dir ?? '')}
            kind={kind}
            status={status}
            update={setStatus}
            stopping={Boolean(stopping)}
            saveSetting={saveSetting}
          />
        ))}
      </div>
    </div>
  );
}
