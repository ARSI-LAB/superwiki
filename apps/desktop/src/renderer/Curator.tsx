import { useState } from 'react';
import { Icon } from './Icon';
import { TeamTaskCard } from './TeamTaskCard';
import { validSchedule } from './TaskPanel';
import { api, curatorOwnerHint, labels, when } from './model';
import { Button, Status } from './ui';
import { useLoaderData } from 'react-router-dom';
import type { curatorLoader } from './loaders';
import { useAutomationPage } from './useAutomationStatus';
import { useSettingsSave } from './useSettingsSave';
import { useWorkbench } from './workbench';

export function Curator() {
  const { busy, run, report, home, automation } = useWorkbench();
  const initial = useLoaderData<typeof curatorLoader>();
  const { status, setStatus, readError } = useAutomationPage(automation.curator, initial);
  const { saveSetting, saveError, saving } = useSettingsSave();
  const { repo } = status;
  const [starting, setStarting] = useState(false);
  const [stopPid, setStopPid] = useState<number>();
  const stopping = status.running && (status.stopping || (stopPid !== undefined && status.pid === stopPid));

  const hasTasks = Object.values(status.tasks).some(Boolean);
  function start() {
    if (!validSchedule()) return;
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
          <p className="assistant-project">整理团队分享、跟进提问，用项目经验改进代码审查规则。</p>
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
            pendingLabel={starting || !status.running ? '正在启动…' : '正在停止…'}
            kind={status.running ? 'destructive' : 'primary'}
            disabled={busy || status.scanningOnce || (!status.running && (!hasTasks || !!saveError))}
            action={() => (status.running ? stop() : start())}
          >
            {status.running ? '关闭团队自动化' : '开启团队自动化'}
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
            saveFailed={!!saveError}
            saveSetting={saveSetting}
          />
        ))}
      </div>
    </div>
  );
}
