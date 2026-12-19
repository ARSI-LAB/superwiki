import { SessionDraftPrompt } from './SessionDraftPrompt';
import { startTransition, useEffect, useLayoutEffect, useOptimistic, useRef, useState } from 'react';
import { useLoaderData } from 'react-router-dom';
import { api, when, labels, states } from './model';
import { Modal, Button, CompactTime, External, Status } from './ui';
import { useWorkbench } from './workbench';
import { AutomationHeader, AutomationNotice, AutomationReport, AutomationTasks } from './Automation';
import { Icon } from './Icon';
import { TaskPanel, ScheduleFields, validSchedule, frequencyLabel } from './TaskPanel';
import { useAutomationPage } from './useAutomationStatus';
import { useSettingsSave } from './useSettingsSave';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Activity = Awaited<ReturnType<typeof api.refreshActivity>>;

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
  if (run.status === 'failed') return '查看失败详情';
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
                  <CompactTime value={run.startedAt} />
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
                {run.status === 'failed' && <p>{run.message}</p>}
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
  const { pending, home, busy, run, go, report, automation } = useWorkbench();
  const {
    status: state,
    setStatus: setState,
    readError: loadError,
  } = useAutomationPage(automation.assistant, initial);
  type Options = Parameters<typeof api.configureAssistant>[1];
  const [showPrompt, setShowPrompt] = useState(false);
  const { saveSetting, saveError, saving } = useSettingsSave();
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
      setState(await api.assistant());
      report('任务已排队');
    });

  const [confirm, setConfirm] = useState<'enable' | 'skip' | 'run' | null>(null);
  const unchecked = confirm === 'skip' || !selected.sensitiveCheck;
  const scope =
    pending.draftWarning || !pending.drafts
      ? '现有待分享数量未核实'
      : '当前待分享 ' + pending.drafts.length + ' 项';
  const runReview = () => (selected.autoShare ? setConfirm('run') : task('review'));
  const counts = progress.reviewCounts;
  const reviewFrequency = selected.frequency === 'interval' ? 'poll' : 'daily';
  const restoring = [
    config.reviewEnabled ? '整理经验' : '',
    config.bountyEnabled ? '跟进 Issue 和 PR' : '',
  ].filter(Boolean);
  return (
    <div className="assistant-page automation-page">
      {confirm && (
        <Modal
          title={
            confirm === 'enable'
              ? '开启自动提交？'
              : confirm === 'skip'
                ? '跳过敏感信息检查？'
                : '整理并提交全部待分享内容？'
          }
          close={() => setConfirm(null)}
          actions={
            <>
              <Button action={() => setConfirm(null)}>取消</Button>
              <Button
                kind="primary"
                disabled={busy || saving}
                action={() => {
                  setConfirm(null);
                  if (confirm === 'run') task('review');
                  else changeOptions(confirm === 'enable' ? { autoShare: true } : { sensitiveCheck: false });
                }}
              >
                {confirm === 'run'
                  ? '确认整理并提交'
                  : confirm === 'skip'
                    ? '确认跳过检查'
                    : '确认开启自动提交'}
              </Button>
            </>
          }
        >
          <p>
            提交到{' '}
            <strong>
              {home.project?.repo} / {home.project?.projectId}
            </strong>
          </p>
          <p>
            {scope}。每次整理结束后，已有和新增的待分享草稿与 Skill 都会尝试提交到
            GitHub，其他仓库成员可以查看。
          </p>
          {unchecked ? (
            <p role="alert" className="share-warning">
              将跳过 Agent 敏感信息检查。已有和后续草稿可能包含不应分享的内容。
            </p>
          ) : (
            <p>提交前由 Agent 检查敏感信息，未通过的内容留在本机。</p>
          )}
        </Modal>
      )}
      <AutomationHeader
        title={labels.assistant}
        active={config.enabled}
        running={state.running}
        state={state.running ? '运行中' : config.enabled ? '等待启动' : '已关闭'}
        lastEnabledAt={config.lastEnabledAt}
        pending={toggleLabel}
        startLabel="开启个人自动化"
        disabled={busy || (!config.enabled && (!canStart || !!saveError))}
        onToggle={() => {
          if (config.enabled || validSchedule()) toggle();
        }}
      >
        <p>关闭个人自动化会保留当前任务选择和运行频率。</p>
      </AutomationHeader>
      <AutomationReport
        title="从 Agent 会话整理经验"
        at={progress.reviewStartedAt}
        metrics={
          counts && { 整理草稿: counts.drafts, 提交审阅: counts.submitted, 待核对: pendingDrafts.length }
        }
        hint={!counts && (progress.result || '整理本项目的 Codex 会话，生成可核对、可分享的经验草稿。')}
        actions={
          <Button kind="link" action={() => setShowPrompt(true)}>
            整理单个会话
          </Button>
        }
      >
        {progress.result && (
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
      </AutomationReport>
      {saveError && <AutomationNotice context="设置未保存" error={saveError} />}
      {loadError && (
        <AutomationNotice context="状态读取失败" error={loadError}>
          <Button
            kind="link"
            icon="refresh"
            disabled={busy}
            action={() => run(async () => setState(await api.assistant()))}
          >
            重试
          </Button>
        </AutomationNotice>
      )}
      {(['review', 'scan'] as const).map(
        (kind) =>
          progress.errors[kind] && (
            <AutomationNotice
              key={kind}
              context={kind === 'review' ? '经验整理异常' : '跟进分派事项失败'}
              error={progress.errors[kind]}
            >
              <Button
                kind="link"
                icon="refresh"
                disabled={busy || !!saveError || state.taskBusy[kind]}
                action={() => {
                  if (validSchedule()) {
                    if (kind === 'review') runReview();
                    else task(kind);
                  }
                }}
              >
                {kind === 'review' && config.autoShare ? '重试整理并自动提交' : '重试'}
              </Button>
            </AutomationNotice>
          ),
      )}
      {progress.activity && (
        <p className="assistant-notice" role="status">
          <Icon name="activity" />
          {progress.activity}
        </p>
      )}
      <AutomationTasks
        saving={saving}
        selected={Number(reviewOn) + Number(bountyOn)}
        total={2}
        lastEnabledAt={config.lastEnabledAt}
        history={<RunHistory runs={state.runs} />}
      >
        <TaskPanel
          id="review"
          result={progress.result || '尚无整理结果'}
          title="从 Agent 会话整理经验"
          icon="book"
          enabled={reviewOn}
          controlLabel="自动整理经验"
          toggle={() => toggleTask('review', !reviewOn)}
          disabled={busy || (!reviewOn && !!saveError)}
          lastManualAt={progress.reviewManualAt ?? null}
          frequency={frequencyLabel(reviewFrequency, config.time, config.reviewMinutes)}
          note={
            selected.autoShare
              ? selected.sensitiveCheck
                ? '整理后自动提交'
                : '自动提交 · 跳过敏感信息检查'
              : undefined
          }
          detail="开启后，按设定时间从本项目新增或续写的 Codex 会话中提取经验，生成的草稿可在「待分享」查看。"
          actions={
            <Button kind="link" action={() => go('/drafts')}>
              查看待分享草稿
            </Button>
          }
        >
          <ScheduleFields
            disabled={busy}
            mode={reviewFrequency}
            minutes={config.reviewMinutes || ''}
            time={config.time}
            changeMode={(mode) => changeOptions({ frequency: mode === 'daily' ? 'daily' : 'interval' })}
            changeTime={(time) => saveOptions({ time })}
            changeMinutes={(value) => saveOptions({ reviewMinutes: Number(value) })}
            runLabel={selected.autoShare ? '整理并提交全部待分享内容' : '立即整理经验'}
            runOnce={runReview}
            runDisabled={busy || !!saveError}
            runPending={state.taskBusy.review}
          />
          <div className="assistant-auto-share">
            {selected.autoShare && !selected.sensitiveCheck && (
              <p className="share-warning" role="alert">
                自动提交将跳过敏感信息检查
              </p>
            )}
            <label className="checkbox-choice">
              <input
                type="checkbox"
                checked={selected.autoShare}
                disabled={busy}
                aria-describedby="auto-share-description"
                onChange={(e) =>
                  e.target.checked ? setConfirm('enable') : changeOptions({ autoShare: false })
                }
              />
              <span>整理后自动提交全部待分享内容</span>
            </label>
            <p id="auto-share-description">
              {scope}。每次整理结束后，已有和本次新增的待分享草稿、Skill 都会提交到 {home.project?.repo} /{' '}
              {home.project?.projectId}。
            </p>
            {selected.autoShare && (
              <label className="assistant-share-check">
                分享前检查
                <select
                  disabled={busy}
                  value={selected.sensitiveCheck ? 'check' : 'skip'}
                  onChange={(e) =>
                    e.target.value === 'skip' ? setConfirm('skip') : changeOptions({ sensitiveCheck: true })
                  }
                >
                  <option value="check">由 Agent 检查敏感信息</option>
                  <option value="skip">跳过检查，直接提交 PR</option>
                </select>
              </label>
            )}
          </div>
          {progress.lastReview && <p>上次整理　{when(progress.lastReview)}</p>}
          {workers.review && progress.nextReview && <p>下次整理　{when(progress.nextReview)}</p>}
        </TaskPanel>
        <TaskPanel
          id="bounty"
          result={state.runs.find((row) => row.task === 'scan')?.message || '尚无跟进结果'}
          title="跟进 Issue 和 PR"
          icon="bounty"
          enabled={bountyOn}
          controlLabel="自动跟进分派给我的事项"
          toggle={() => toggleTask('scan', !bountyOn)}
          disabled={busy || (!bountyOn && !!saveError)}
          lastManualAt={progress.scanManualAt ?? null}
          frequency={frequencyLabel(bountyMode, config.bountyTime, config.pollMinutes)}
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
          />
          {progress.lastScan && <p>上次检查　{when(progress.lastScan)}</p>}
          {progress.nextScan && <p>下次检查　{when(progress.nextScan)}</p>}
        </TaskPanel>
      </AutomationTasks>
      {!config.enabled && (
        <p className="assistant-notice owner-hint">
          {canStart
            ? '开启个人自动化将恢复' + restoring.join('、') + '。也可以单独打开任务开关。'
            : '打开任务开关即可启动对应的自动化。'}
        </p>
      )}
      {showPrompt && <SessionDraftPrompt close={() => setShowPrompt(false)} />}
    </div>
  );
}
