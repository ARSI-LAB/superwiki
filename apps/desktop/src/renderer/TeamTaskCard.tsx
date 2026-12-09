import { startTransition, useOptimistic, useState } from 'react';
import { api, when } from './model';
import { TaskPanel, ScheduleFields } from './TaskPanel';
import { ReviewSkillRepository } from './ReviewSkillRepository';
import { Button, External, TriggerModes } from './ui';
import { useWorkbench } from './workbench';
import type { SaveSetting } from './useSettingsSave';

type Status = Awaited<ReturnType<typeof api.status>>;
type Schedule = Status['schedules']['submission'];

export function TeamTaskCard({
  kind,
  status,
  update,
  stopping,
  saveSetting,
}: {
  kind: 'submission' | 'bounty' | 'reviewSkill' | 'dreaming';
  status: Status;
  update(s: Status): void;
  stopping: boolean;
  saveSetting: SaveSetting;
}) {
  const { busy, run, go, report } = useWorkbench();
  const { repo, config } = status;
  const labels = {
    submission: {
      title: '合入成员 PR',
      detail: '仅自动合入作者自己成员目录内的改动。',
    },
    bounty: {
      title: '跟进团队提问',
      detail: '查阅回复、分派查证，将可复用结论整理进 Wiki，解决后关闭提问。',
    },
    dreaming: {
      title: '整理团队知识库',
      detail: '整理整个 Wiki，可结合团队讨论或发起求证。',
    },
    reviewSkill: {
      title: '改进代码审查规则',
      detail:
        '根据团队经验和已合并的代码 PR 提出新的审查规则。用历史改动验证通过后，会向项目代码仓库提交 PR。',
    },
  }[kind];
  const review = kind === 'submission';
  const skill = kind === 'reviewSkill';

  const schedule = status.schedules[kind];
  const [selectedMode, selectMode] = useOptimistic(schedule.mode);
  const [viaFork, selectViaFork] = useOptimistic(config.reviewSkillViaFork ?? false);
  const history = status.history?.[kind];
  const lastRun = history?.lastRun ?? [history?.lastScan, history?.lastManual].filter(Boolean).sort().at(-1);
  const locked = busy || status.running || Boolean(status.scanningOnce);
  const [requesting, setRequesting] = useState(false);
  const scan = () =>
    run(async () => {
      setRequesting(true);
      try {
        await api.controlCurator(repo, 'scan', kind);
        update(await api.status(repo));
        report('已请求' + labels.title);
      } finally {
        setRequesting(false);
      }
    });
  const save = (patch: Partial<Schedule>, options: { reviewSkillViaFork?: boolean } = {}) =>
    saveSetting(async () => {
      const current = await api.status(repo);
      await api.configureCurator(repo, {
        mode: current.config.mode,
        ...options,
        schedules: { [kind]: { ...current.schedules[kind], ...patch } },
      });
      update(await api.status(repo));
    });
  return (
    <TaskPanel
      id={kind}
      title={labels.title}
      icon={kind === 'bounty' ? 'bounty' : 'git'}
      detail={labels.detail}
      switchLabel={
        kind === 'bounty'
          ? '自动跟进提问'
          : kind === 'dreaming'
            ? '自动整理团队知识库'
            : '自动' + labels.title
      }
      enabled={status.tasks[kind]}
      disabled={busy || stopping}
      toggle={() => run(async () => update(await api.setCuratorTask(repo, kind, !status.tasks[kind])))}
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
        time={schedule.time}
        minutes={
          schedule.intervalMinutes ??
          (status.intervals[kind] === undefined ? '' : status.intervals[kind] / 60000)
        }
        disabled={locked}
        changeMode={(next) => {
          const saved = save({ mode: next });
          startTransition(async () => {
            selectMode(next);
            await saved;
          });
        }}
        changeTime={(time) => save({ time })}
        changeMinutes={(value) => save({ intervalMinutes: Number(value) })}
        runOnce={scan}
        runDisabled={busy || stopping || Boolean(status.scanningOnce)}
        runPending={requesting}
      />
      {skill && (
        <TriggerModes
          label="PR 提交方式"
          value={viaFork ? 'fork' : 'main'}
          disabled={locked}
          choices={[
            ['main', '主仓分支'],
            ['fork', '我的 fork'],
          ]}
          change={(choice) => {
            const reviewSkillViaFork = choice === 'fork';
            const saved = save({}, { reviewSkillViaFork });
            startTransition(async () => {
              selectViaFork(reviewSkillViaFork);
              await saved;
            });
          }}
        />
      )}
      {kind === 'dreaming' && status.dreaming && (
        <>
          <p>{status.dreaming.summary}</p>
          {status.dreaming.conflicts?.map((url) => (
            <External key={url} url={url}>
              查看裁决 {url.includes('/pull/') ? 'PR' : 'Issue'} #{url.split('/').at(-1)}
            </External>
          ))}
          {status.dreaming.questions?.map((url) => (
            <External key={url} url={url}>
              查看求证 Issue #{url.split('/').at(-1)}
            </External>
          ))}
        </>
      )}
      {skill && <ReviewSkillRepository repo={repo} history={lastRun} enabled={status.tasks.reviewSkill} />}
      <p>上次运行　{lastRun ? <time dateTime={lastRun}>{when(lastRun)}</time> : '尚无记录'}</p>
    </TaskPanel>
  );
}
