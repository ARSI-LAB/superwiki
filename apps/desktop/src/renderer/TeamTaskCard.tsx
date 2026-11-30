import { useState } from 'react';
import { api, when } from './model';
import { TaskPanel, ScheduleFields } from './TaskPanel';
import { ReviewSkillRepository } from './ReviewSkillRepository';
import { Button, TriggerModes } from './ui';
import { useWorkbench } from './workbench';

type Status = Awaited<ReturnType<typeof api.status>>;
type Schedule = NonNullable<NonNullable<Status['config']['schedules']>['submission']>;

export function TeamTaskCard({
  kind,
  status,
  update,
  stopping,
}: {
  kind: 'submission' | 'bounty' | 'reviewSkill' | 'dreaming';
  status: Status;
  update(s: Status): void;
  stopping: boolean;
}) {
  const { busy, run, go, report } = useWorkbench();
  const { repo, config } = status;
  const labels = {
    submission: {
      title: '归档投稿',
      task: '归档',
      detail: '将成员的原始笔记和 Skill 合入本人 inbox，保留原文。',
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
      detail: '依据当前 Wiki 和归档材料更新正式页面。证据不足或结论冲突时保留原文。',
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

  const saved: Schedule = config.schedules?.[kind] ?? {
    mode: skill || kind === 'dreaming' ? 'daily' : config.mode,
    time: '18:00',
    intervalMinutes: skill || kind === 'dreaming' ? 1440 : config.intervalMinutes,
  };
  const [edit, setEdit] = useState<Partial<Schedule>>({});
  const [hook, setHook] = useState<{ port?: string; publicUrl?: string; secret?: string }>({});
  const [editedFork, setEditedFork] = useState<boolean>();
  const savedFork = config.reviewSkillViaFork ?? false;
  const viaFork = editedFork ?? savedFork;
  const schedule = { ...saved, ...edit };
  const history = status.history?.[kind];
  const lastRun = history?.lastRun ?? [history?.lastScan, history?.lastManual].filter(Boolean).sort().at(-1);
  const locked = busy || status.running || Boolean(status.scanningOnce);
  const dirty =
    (skill && viaFork !== savedFork) ||
    Object.entries(edit).some(([key, v]) => v !== saved[key as keyof Schedule]) ||
    (schedule.mode === 'webhook' &&
      (hook.secret ||
        (hook.port !== undefined && Number(hook.port) !== config.port) ||
        (hook.publicUrl !== undefined && hook.publicUrl !== config.publicUrl)));
  const scan = () =>
    run(async () => {
      await api.controlCurator(repo, 'scan', kind);
      update(await api.status(repo));
      report('已请求' + labels.title);
    });
  const save = () =>
    run(async () => {
      await api.configureCurator(repo, {
        mode: config.mode,
        port: Number(hook.port ?? config.port),
        publicUrl: hook.publicUrl ?? config.publicUrl,
        secret: hook.secret ?? '',
        schedules: { [kind]: schedule },
        ...(skill && { reviewSkillViaFork: viaFork }),
      });
      update(await api.status(repo));
      setEdit({});
      setHook({});
      setEditedFork(undefined);
      report('已保存' + labels.title + '设置');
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
          <Button
            disabled={busy || stopping || status.scanningOnce || (skill && Boolean(dirty))}
            action={scan}
          >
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
        mode={schedule.mode}
        time={schedule.time}
        minutes={schedule.intervalMinutes ?? (status.intervals[kind] ?? 180000) / 60000}
        disabled={locked}
        changeMode={(mode) => setEdit({ ...edit, mode })}
        changeTime={(time) => setEdit({ ...edit, time })}
        changeMinutes={(value) => setEdit({ ...edit, intervalMinutes: Number(value) })}
      >
        <label>
          公网 HTTPS 回调地址
          <input
            type="url"
            disabled={locked}
            value={hook.publicUrl ?? config.publicUrl}
            onChange={(e) => setHook({ ...hook, publicUrl: e.target.value })}
          />
        </label>
        <label>
          本机监听端口
          <input
            type="number"
            min="1"
            max="65535"
            disabled={locked}
            value={hook.port ?? config.port}
            onChange={(e) => setHook({ ...hook, port: e.target.value })}
          />
        </label>
        <label>
          签名密钥
          <input
            type="password"
            autoComplete="new-password"
            disabled={locked}
            placeholder={config.hasSecret ? '已设置，留空沿用' : ''}
            value={hook.secret ?? ''}
            onChange={(e) => setHook({ ...hook, secret: e.target.value })}
          />
        </label>
      </ScheduleFields>
      {schedule.mode === 'webhook' && (
        <>
          <p>
            团队任务共用一个 Webhook 地址和签名密钥。将公网 HTTPS 回调转发至{' '}
            <code>http://127.0.0.1:{hook.port ?? config.port}/github</code>，订阅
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
          change={(mode) => setEditedFork(mode === 'fork')}
        />
      )}
      {kind === 'dreaming' && status.dreaming && <p>{status.dreaming.summary}</p>}
      {skill && (
        <ReviewSkillRepository
          repo={repo}
          history={lastRun}
          webhook={schedule.mode === 'webhook'}
          enabled={status.tasks.reviewSkill}
        />
      )}
      <div className="assistant-form-actions">
        <Button disabled={locked || !dirty} action={save}>
          {'保存' + labels.task + '设置'}
        </Button>
        {dirty && (
          <Button
            kind="link"
            disabled={locked}
            action={() => {
              setEdit({});
              setHook({});
              setEditedFork(undefined);
            }}
          >
            撤销修改
          </Button>
        )}
      </div>
      <p>上次运行　{lastRun ? <time dateTime={lastRun}>{when(lastRun)}</time> : '尚无记录'}</p>
    </TaskPanel>
  );
}
