import { startTransition, useOptimistic } from 'react';
import { api, when } from './model';
import { TaskPanel, ScheduleFields, frequencyLabel } from './TaskPanel';
import { ReviewSkillRepository } from './ReviewSkillRepository';
import { Button, TriggerModes } from './ui';
import { useWorkbench } from './workbench';
import type { SaveSetting } from './useSettingsSave';

type Status = Awaited<ReturnType<typeof api.status>>;
type Change = Parameters<typeof api.configureCurator>[1];

export const teamTasks = {
  submission: {
    title: '合入成员 PR',
    icon: 'merge',
    detail: '仅自动合入作者自己成员目录内的改动。',
  },
  bounty: {
    title: '跟进团队提问',
    icon: 'conversation',
    detail: '查阅回复、分派查证，将可复用结论整理进 Wiki，解决后关闭提问。',
  },
  dreaming: {
    title: '整理团队知识库',
    icon: 'book',
    detail: '整理整个 Wiki，可结合团队讨论或发起求证。',
  },
  reviewSkill: {
    title: '改进代码审查规则',
    icon: 'code',
    detail: '根据团队经验和已合并的代码 PR 提出新的审查规则。用历史改动验证通过后，会向项目代码仓库提交 PR。',
  },
};

export function TeamTaskCard({
  kind,
  failed,
  status,
  update,
  stopping,
  scan,
  requesting,
  saveFailed,
  saveSetting,
}: {
  kind: 'submission' | 'bounty' | 'reviewSkill' | 'dreaming';
  status: Status;
  failed: boolean;
  update(s: Status): void;
  stopping: boolean;
  scan(): void;
  requesting: boolean;
  saveFailed: boolean;
  saveSetting: SaveSetting;
}) {
  const { busy, run, go } = useWorkbench();
  const { repo, config } = status;
  const labels = teamTasks[kind];
  const review = kind === 'submission';
  const skill = kind === 'reviewSkill';

  const schedule = config.tasks[kind].schedule;
  const [selectedMode, selectMode] = useOptimistic(schedule.mode);
  const [viaFork, selectViaFork] = useOptimistic(config.reviewSkillViaFork ?? false);
  const lastRun = status.history?.[kind]?.lastRun;
  const enabled = status.running && status.tasks[kind];
  const locked = busy || stopping || Boolean(status.scanningOnce);
  const save = (change: Change) =>
    saveSetting(async () => {
      await api.configureCurator(repo, change);
      update(await api.status(repo));
    });
  return (
    <TaskPanel
      id={kind}
      result={
        <>
          {failed
            ? '上次执行失败，请查看页面中的错误详情。'
            : lastRun
              ? '上次执行已结束'
              : '开启定时任务或手动运行后，这里会显示执行结果。'}
          {kind === 'submission' || kind === 'bounty'
            ? status.recent
                .filter((row) => row.kind === kind)
                .slice(0, 1)
                .map((row) => (
                  <div key={row.url}>
                    最近处理 #{row.number} · {row.summary}
                  </div>
                ))
            : null}
        </>
      }
      note={failed ? '运行失败' : undefined}
      title={labels.title}
      icon={labels.icon}
      controlLabel={'自动' + labels.title}
      frequency={frequencyLabel(
        schedule.mode,
        schedule.mode === 'daily' ? schedule.time : '',
        schedule.mode === 'poll' ? schedule.intervalMinutes : '',
      )}
      detail={labels.detail}
      enabled={enabled}
      disabled={locked || (saveFailed && !enabled)}
      toggle={() => run(async () => update(await api.setCuratorTask(repo, kind, !enabled)))}
      actions={
        !skill &&
        kind !== 'dreaming' && (
          <Button kind="link" action={() => go(review ? '/teamTasks' : '/bounties')}>
            {review ? '查看团队待办' : '查看团队提问'}
          </Button>
        )
      }
    >
      <ScheduleFields
        mode={selectedMode}
        time={schedule.mode === 'daily' ? schedule.time : ''}
        minutes={schedule.mode === 'poll' ? schedule.intervalMinutes : ''}
        disabled={locked}
        changeMode={(next) => {
          const saved = save({ kind, mode: next });
          startTransition(async () => {
            selectMode(next);
            await saved;
          });
        }}
        changeTime={(time) => save({ kind, schedule: { mode: 'daily', time } })}
        changeMinutes={(value) => save({ kind, schedule: { mode: 'poll', intervalMinutes: Number(value) } })}
        runOnce={scan}
        runDisabled={busy || stopping || saveFailed || Boolean(status.scanningOnce)}
        runPending={requesting}
      />
      {skill && (
        <TriggerModes
          label="PR 提交方式"
          value={viaFork ? 'fork' : 'main'}
          disabled={locked || status.running}
          choices={[
            ['main', '主仓分支'],
            ['fork', '我的 fork'],
          ]}
          change={(choice) => {
            const reviewSkillViaFork = choice === 'fork';
            const saved = save({ kind: 'reviewSkill', reviewSkillViaFork });
            startTransition(async () => {
              selectViaFork(reviewSkillViaFork);
              await saved;
            });
          }}
        />
      )}
      {skill && status.running && <p>如需更改 PR 提交方式，请先关闭团队自动化。</p>}
      {skill && <ReviewSkillRepository repo={repo} history={lastRun} enabled={enabled} />}
      {status.history?.[kind]?.nextScan && <p>下次运行　{when(status.history[kind].nextScan)}</p>}
      <p>上次运行　{lastRun ? <time dateTime={lastRun}>{when(lastRun)}</time> : '尚无记录'}</p>
    </TaskPanel>
  );
}
