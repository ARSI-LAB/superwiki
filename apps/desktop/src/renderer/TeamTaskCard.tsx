import { startTransition, useOptimistic, useState } from 'react';
import { api, when } from './model';
import { TaskPanel, ScheduleFields, WebhookSettings } from './TaskPanel';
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
      title: '归档投稿',
      task: '归档',
      detail: '将成员的记忆、手写经验和 Skill 归档到团队 Wiki 的本人成员目录。',
      run: '立即归档',
    },
    bounty: {
      title: '跟进团队提问',
      task: '提问',
      detail: '查找已有答案、分派查证并跟进回复，由提问者或维护者确认解决。',
      run: '立即检查',
    },
    dreaming: {
      title: 'Dreaming 整理 Wiki',
      task: '整理',
      detail: '整理整个 Wiki，可结合团队讨论或发起求证。',
      run: '立即整理',
    },
    reviewSkill: {
      title: '自我改进检视Skill',
      task: '检视',
      detail: '从团队 Wiki 和已合并的代码 PR 自动提炼检视规则。候选通过回放评测后，自动向项目主仓提交 PR。',
      run: '立即更新',
    },
  }[kind];
  const review = kind === 'submission';
  const skill = kind === 'reviewSkill';

  const [webhookPending, setWebhookPending] = useState(false);
  const schedule = status.schedules[kind];
  const [selectedMode, selectMode] = useOptimistic(schedule.mode);
  const [viaFork, selectViaFork] = useOptimistic(config.reviewSkillViaFork ?? false);
  const mode = webhookPending ? 'webhook' : selectedMode;
  const history = status.history?.[kind];
  const lastRun = history?.lastRun ?? [history?.lastScan, history?.lastManual].filter(Boolean).sort().at(-1);
  const locked = busy || status.running || Boolean(status.scanningOnce);
  const scan = () =>
    run(async () => {
      await api.controlCurator(repo, 'scan', kind);
      update(await api.status(repo));
      report('已请求' + labels.title);
    });
  const save = (
    patch: Partial<Schedule>,
    options: { port?: number; publicUrl?: string; secret?: string; reviewSkillViaFork?: boolean } = {},
  ) =>
    saveSetting(async () => {
      const current = await api.status(repo);
      await api.configureCurator(repo, {
        mode: current.config.mode,
        port: current.config.port,
        publicUrl: current.config.publicUrl,
        secret: '',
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
        kind === 'bounty' ? '自动跟进提问' : kind === 'dreaming' ? '自动整理 Wiki' : '自动' + labels.title
      }
      enabled={status.tasks[kind]}
      disabled={busy || stopping}
      toggle={() => run(async () => update(await api.setCuratorTask(repo, kind, !status.tasks[kind])))}
      actions={
        <>
          <Button disabled={busy || stopping || status.scanningOnce || webhookPending} action={scan}>
            {labels.run}
          </Button>
          {!skill && kind !== 'dreaming' && (
            <Button kind="link" action={() => go(review ? '/reviews' : '/bounties')}>
              {review ? '查看待审阅分享' : '查看团队提问'}
            </Button>
          )}
        </>
      }
    >
      <ScheduleFields
        webhook={kind !== 'dreaming'}
        label={labels.task + '触发方式'}
        mode={mode}
        time={schedule.time}
        minutes={
          schedule.intervalMinutes ??
          (status.intervals[kind] === undefined ? '' : status.intervals[kind] / 60000)
        }
        disabled={locked}
        changeMode={(next) => {
          const needsSecret = next === 'webhook' && !config.hasSecret;
          setWebhookPending(needsSecret);
          if (needsSecret) return;
          const saved = save({ mode: next });
          startTransition(async () => {
            selectMode(next);
            await saved;
          });
        }}
        changeTime={(time) => save({ time })}
        changeMinutes={(value) => save({ intervalMinutes: Number(value) })}
      >
        <WebhookSettings
          port={config.port}
          publicUrl={config.publicUrl}
          hasSecret={config.hasSecret}
          disabled={locked}
          commit={async (options) => {
            const saved = await save({ mode: 'webhook' }, options);
            if (saved) setWebhookPending(false);
            return saved;
          }}
        />
      </ScheduleFields>
      {mode === 'webhook' && (
        <>
          <p>
            团队任务共用一个 Webhook 地址和签名密钥。将公网 HTTPS 回调转发至{' '}
            <code>http://127.0.0.1:{config.port}/github</code>，订阅
            {skill
              ? '团队 Wiki 的 Pushes 和项目主仓的 Pull requests'
              : review
                ? ' Pull requests、Pull request reviews、Pull request review comments 和 Issue comments'
                : ' Issues 和 Issue comments'}
            。
          </p>
          <Button
            kind="link"
            action={() => run(() => api.open('https://github.com/' + repo + '/settings/hooks'))}
          >
            {skill ? '打开 Wiki 的 Webhook 设置' : '打开 GitHub Webhook 设置'}
          </Button>
        </>
      )}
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
      {skill && (
        <ReviewSkillRepository
          repo={repo}
          history={lastRun}
          webhook={mode === 'webhook'}
          enabled={status.tasks.reviewSkill}
        />
      )}
      <p>上次运行　{lastRun ? <time dateTime={lastRun}>{when(lastRun)}</time> : '尚无记录'}</p>
    </TaskPanel>
  );
}
