import { SessionDraftPrompt } from './SessionDraftPrompt';
import { startTransition, useEffect, useLayoutEffect, useOptimistic, useRef, useState } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText, labels, states } from './model';
import { Button, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import { TaskPanel, ScheduleFields } from './TaskPanel';
import { useSettingsSave } from './useSettingsSave';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Activity = Awaited<ReturnType<typeof api.refreshActivity>>;

export function AssistantLoadError() {
  const message = errorText(useRouteError());
  const { revalidate, state } = useRevalidator();
  return (
    <section className="assistant-page">
      <Heading title={labels.assistant} />
      <div className="panel">
        <h2>个人自动化暂时无法打开</h2>
        <p role="alert">{message}</p>
        <div className="actions">
          <Button disabled={state !== 'idle'} action={() => void revalidate()}>
            重试
          </Button>
        </div>
      </div>
    </section>
  );
}

const runStates = {
  running: ['运行中', 'neutral'],
  completed: ['已完成', 'success'],
  failed: ['失败', 'danger'],
  interrupted: ['已中断', 'warning'],
  partial: ['部分失败', 'warning'],
} as const;

function issueOutcome(outcome?: string) {
  return outcome === '待确认回复' ? '已生成回复草稿' : outcome;
}

function runSummary(run: Snapshot['runs'][number]) {
  if (run.task !== 'scan' || run.status !== 'completed') return run.message;
  const counts = new Map<string, number>();
  for (const item of run.discussions) {
    const outcome = issueOutcome(item.outcome);
    if (outcome) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  if (run.discussions.length === 1 && run.discussions[0].outcome)
    return `#${run.discussions[0].number} · ${issueOutcome(run.discussions[0].outcome)}`;
  return Array.from(counts, ([outcome, count]) => `${outcome} ${count} 项`).join(' · ') || run.message;
}

function RunHistory({ runs }: Pick<Snapshot, 'runs'>) {
  const [limit, setLimit] = useState(8);
  const runList = useRef<HTMLDivElement>(null);
  const firstAdded = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (firstAdded.current === null) return;
    runList.current?.children[firstAdded.current]?.querySelector('summary')?.focus();
    firstAdded.current = null;
  }, [limit]);
  const { go } = useWorkbench();
  const [activity, setActivity] = useState<Activity>();
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const prUrls = runs
    .flatMap((run) =>
      run.discussions.filter((item) => run.task === 'review' && item.kind === 'PR').map((item) => item.url),
    )
    .join('\n');
  const refreshPRs = async () => {
    setRefreshing(true);
    try {
      await api.refreshActivity('personal', true);
    } catch {
      setFailed(true);
    } finally {
      setRefreshing(false);
    }
  };
  useEffect(() => {
    if (!prUrls) return;
    const unsubscribe = api.onPersonalActivity((result) => {
      setActivity(result);
      setFailed(false);
    });
    void refreshPRs();
    return unsubscribe;
  }, [prUrls]);
  const submissions = new Map(
    activity?.items
      .filter((item) => item.kind === 'submission')
      .map((item) => [item.url.toLowerCase(), item]),
  );
  function prState(url: string) {
    const pr = submissions.get(url.toLowerCase());
    if (!pr) return refreshing ? '查询中' : states.unknown;
    return (states[pr.state] ?? states.unknown) + (failed || activity?.stale ? '（缓存）' : '');
  }
  return (
    <section className="assistant-inbox" aria-labelledby="assistant-history-title">
      <header>
        <h2 id="assistant-history-title">任务运行历史</h2>
        {prUrls && (
          <Button kind="link" disabled={refreshing} action={refreshPRs}>
            {refreshing ? '正在刷新…' : '刷新 PR 状态'}
          </Button>
        )}
      </header>
      {prUrls && (failed || activity?.stale) && <p role="status">暂时无法获取最新 PR 状态。</p>}
      {!runs.length && <p>暂无任务运行历史。</p>}
      {runs.length > 0 && (
        <div className="item-list" ref={runList}>
          {runs.slice(0, limit).map((run) => (
            <details className="assistant-run" key={run.task + run.startedAt}>
              <summary>
                <span className="assistant-run-heading">
                  <strong>{run.task === 'review' ? '从 Agent 会话整理经验' : '跟进 Issue 和 PR'}</strong>
                  <Status tone={runStates[run.status][1]}>{runStates[run.status][0]}</Status>
                </span>
                <span className="assistant-run-result">{runSummary(run)}</span>
                {run.discussions
                  .filter((item) => run.task === 'review' && item.kind === 'PR')
                  .map((item) => (
                    <span className="assistant-run-result" key={item.url}>
                      PR #{item.number} · {prState(item.url)}
                    </span>
                  ))}
              </summary>
              <div className="assistant-run-detail">
                <p>
                  {run.manual ? '手动启动' : '定时启动'} ·{' '}
                  <time dateTime={run.startedAt}>{when(run.startedAt)}</time>
                </p>
                {run.finishedAt && <p>结束时间　{when(run.finishedAt)}</p>}
                {run.task === 'review' && run.status !== 'running' && (
                  <Button kind="link" action={() => go('/drafts')}>
                    查看待分享
                  </Button>
                )}
                {run.discussions.length > 0 && (
                  <ul>
                    {run.discussions.map((item) => (
                      <li key={item.url}>
                        <External url={item.url} kind="link">
                          {item.kind} #{item.number} {item.title}
                        </External>{' '}
                        {run.task === 'review' && item.kind === 'PR'
                          ? prState(item.url)
                          : issueOutcome(item.outcome)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
          ))}
        </div>
      )}
      {runs.length > limit && (
        <footer className="list-footer actions">
          <Button
            action={() => {
              firstAdded.current = limit;
              setLimit(limit + 12);
            }}
          >
            查看更多记录
          </Button>
        </footer>
      )}
    </section>
  );
}

export function Assistant() {
  const initial = useLoaderData() as Snapshot;
  const [state, setState] = useState(initial);
  type Options = Parameters<typeof api.configureAssistant>[1];
  const [showPrompt, setShowPrompt] = useState(false);
  const [loadError, setLoadError] = useState('');
  const { home, busy, run, go, report } = useWorkbench();
  const { saveSetting, saveError, saving } = useSettingsSave();
  const refresh = async () => {
    setState(await api.assistant());
    setLoadError('');
  };
  useEffect(() => {
    let live = true;
    const timer = setInterval(
      () =>
        void api.assistant().then(
          (data) => {
            if (live) {
              setState(data);
              setLoadError('');
            }
          },
          (e) => {
            if (live) setLoadError(errorText(e));
          },
        ),
      5000,
    );
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  const { config, progress, workers } = state;
  const pendingDrafts = progress.pendingDrafts ?? [];
  const [selected, selectOptions] = useOptimistic(config, (value, patch: Options) => ({
    ...value,
    ...patch,
  }));
  const bountyMode = selected.bountyMode;
  const reviewOn = config.enabled && config.reviewEnabled;
  const bountyOn = config.enabled && config.bountyEnabled;
  const canStart = config.reviewEnabled || config.bountyEnabled;
  const [toggleLabel, setToggleLabel] = useState('');
  const toggle = () =>
    run(async () => {
      setToggleLabel(config.enabled ? '正在停止…' : '正在启动…');
      try {
        const data = await api.configureAssistant(!config.enabled, {});
        setState(data);
        report(data.config.enabled ? '个人自动化已开启' : '个人自动化已关闭');
      } finally {
        setToggleLabel('');
      }
    });
  const saveOptions = (options: Options) =>
    saveSetting(async () => setState(await api.configureAssistant(undefined, options)));
  const changeOptions = (options: Options) => {
    const saved = saveOptions(options);
    startTransition(async () => {
      selectOptions(options);
      await saved;
    });
  };
  const toggleTask = (task: 'review' | 'scan', enabled: boolean) =>
    run(async () => {
      setState(await api.configureAssistant({ task, enabled }, {}));
      report(
        (enabled ? '已开启' : '已关闭') + (task === 'review' ? '自动整理经验' : '自动跟进分派给我的事项'),
      );
    });
  const task = (kind: Parameters<typeof api.requestAssistant>[0]) =>
    run(async () => {
      await api.requestAssistant(kind);
      await refresh();
      report('任务已排队');
    });
  return (
    <div className="assistant-page">
      <header className="assistant-header">
        <h1 tabIndex={-1}>{labels.assistant}</h1>
      </header>
      <div className="assistant-header">
        <div>
          <h2>自动化设置</h2>
          <div className="assistant-save-status">
            <p className="assistant-project" style={{ visibility: saving ? 'hidden' : undefined }}>
              {!config.enabled && !canStart
                ? '打开下方任一自动化开关，即可启动对应任务。'
                : '整理项目经验并跟进分派给你的 Issue 和 PR。'}
            </p>
            <p className="assistant-project" role="status">
              {saving && '正在保存设置…'}
            </p>
          </div>
          <p className="assistant-project">
            上次开启　
            {config.lastEnabledAt ? (
              <time dateTime={config.lastEnabledAt}>{when(config.lastEnabledAt)}</time>
            ) : (
              '尚无记录'
            )}
          </p>
        </div>
        <div className="actions">
          <Status tone={state.running ? 'success' : 'neutral'}>
            {state.running ? '运行中' : config.enabled ? '等待启动' : '已关闭'}
          </Status>
          <Button
            pending={!!toggleLabel}
            pendingLabel={toggleLabel || (config.enabled ? '正在停止…' : '正在启动…')}
            kind={config.enabled ? 'destructive' : 'primary'}
            disabled={busy || (!config.enabled && (!canStart || !!saveError))}
            action={toggle}
          >
            {config.enabled ? '关闭个人自动化' : '开启个人自动化'}
          </Button>
        </div>
        {(saveError || loadError) && (
          <div className="assistant-feedback">
            <p role="alert" className="message error">
              {saveError || loadError}
            </p>
          </div>
        )}
      </div>
      <div className="assistant-task-grid">
        <TaskPanel
          id="review"
          title="从 Agent 会话整理经验"
          icon="book"
          enabled={reviewOn}
          switchLabel="自动整理经验"
          toggle={() => toggleTask('review', !reviewOn)}
          disabled={busy || (!reviewOn && !!saveError)}
          lastManualAt={progress.reviewManualAt ?? null}
          error={progress.errors.review}
          detail="开启后，按设定时间从本项目新增或续写的 Codex 会话中提取经验，生成的草稿可在「待分享」查看。"
          actions={
            <>
              <Button action={() => setShowPrompt(true)}>整理单个会话</Button>
              <Button kind="link" action={() => go('/drafts')}>
                查看待分享草稿
              </Button>
            </>
          }
        >
          <ScheduleFields
            disabled={busy}
            mode={selected.frequency === 'interval' ? 'poll' : 'daily'}
            minutes={config.reviewMinutes || ''}
            time={config.time}
            changeMode={(mode) => changeOptions({ frequency: mode === 'daily' ? 'daily' : 'interval' })}
            changeTime={(time) => saveOptions({ time })}
            changeMinutes={(value) => saveOptions({ reviewMinutes: Number(value) })}
            runOnce={() => task('review')}
            runDisabled={busy || !!saveError}
            runPending={state.taskBusy.review}
            runLabel="立即执行"
          />
          <div className="assistant-auto-share">
            <label className="checkbox-choice">
              <input
                type="checkbox"
                checked={selected.autoShare}
                disabled={busy}
                aria-describedby="auto-share-description"
                onChange={(e) => changeOptions({ autoShare: e.target.checked })}
              />
              <span>整理后自动提交全部待分享内容</span>
            </label>
            <p id="auto-share-description">
              每次整理结束后，已有和本次新增的待分享草稿、Skill 都会提交到 {home.project?.repo} /{' '}
              {home.project?.projectId}。
            </p>
            {selected.autoShare && (
              <label className="assistant-share-check">
                分享前检查
                <select
                  disabled={busy}
                  value={selected.sensitiveCheck ? 'check' : 'skip'}
                  onChange={(e) => changeOptions({ sensitiveCheck: e.target.value === 'check' })}
                >
                  <option value="check">由 Agent 检查敏感信息</option>
                  <option value="skip">跳过检查，直接提交 PR</option>
                </select>
              </label>
            )}
          </div>
          {progress.lastReview && <p>上次整理　{when(progress.lastReview)}</p>}
          {workers.review && progress.nextReview && <p>下次整理　{when(progress.nextReview)}</p>}
          {!progress.errors.review && progress.result && (
            <div>
              <p>{progress.result}</p>
              {pendingDrafts.length > 0 && (
                <ul aria-label="需要核对的草稿">
                  {pendingDrafts.map(({ file, title, reason, detail }) => (
                    <li key={file}>
                      <Button kind="link" action={() => go('/drafts?file=' + encodeURIComponent(file))}>
                        {title}
                      </Button>{' '}
                      <span>{reason}</span>
                      {detail && (
                        <details>
                          <summary>查看错误详情</summary>
                          <p>{detail}</p>
                        </details>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </TaskPanel>
        <TaskPanel
          id="bounty"
          title="跟进 Issue 和 PR"
          icon="bounty"
          enabled={bountyOn}
          switchLabel="自动跟进分派给我的事项"
          toggle={() => toggleTask('scan', !bountyOn)}
          disabled={busy || (!bountyOn && !!saveError)}
          lastManualAt={progress.scanManualAt ?? null}
          error={progress.errors.scan}
          detail="助手可分析并回复分派给你的 Issue 和 PR，不代签审批。开启自动分享后，可按审阅意见修订本人目录中的投稿。"
        >
          <ScheduleFields
            mode={bountyMode}
            disabled={busy}
            time={config.bountyTime}
            minutes={config.pollMinutes}
            changeMode={(next) => changeOptions({ bountyMode: next })}
            changeTime={(bountyTime) => saveOptions({ bountyTime })}
            changeMinutes={(value) => saveOptions({ pollMinutes: Number(value) })}
            runOnce={() => task('scan')}
            runDisabled={busy || !!saveError}
            runPending={state.taskBusy.scan}
            runLabel="立即执行"
          />
          {progress.lastScan && <p>上次检查　{when(progress.lastScan)}</p>}
          {progress.nextScan && <p>下次检查　{when(progress.nextScan)}</p>}
        </TaskPanel>
      </div>
      {showPrompt && <SessionDraftPrompt close={() => setShowPrompt(false)} />}
      {progress.activity && (
        <p className="assistant-notice" role="status">
          <Icon name="activity" />
          {progress.activity}
        </p>
      )}
      <RunHistory runs={state.runs} />
    </div>
  );
}
