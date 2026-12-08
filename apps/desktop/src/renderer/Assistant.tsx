import { SessionDraftPrompt } from './SessionDraftPrompt';
import { startTransition, useEffect, useOptimistic, useState } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText, labels } from './model';
import { Button, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import { TaskPanel, ScheduleFields } from './TaskPanel';
import { useSettingsSave } from './useSettingsSave';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Reply = Snapshot['replies'][number];

export function AssistantLoadError() {
  const message = errorText(useRouteError());
  const { revalidate, state } = useRevalidator();
  return (
    <section className="assistant-page">
      <Heading title={labels.assistant} />
      <div className="panel">
        <h2>个人自动化暂时无法打开</h2>
        <p role="alert">{message}</p>
        <Button disabled={state !== 'idle'} action={() => void revalidate()}>
          重试
        </Button>
      </div>
    </section>
  );
}

function ReplyEditor({ reply, refresh }: { reply: Reply; refresh(): Promise<void> }) {
  const [body, edit] = useState(reply.body);
  const { busy, run, report } = useWorkbench();
  const act = (action: 'save' | 'send' | 'dismiss' | 'draft') =>
    run(async () => {
      await api.assistantReply(reply.number, reply.version, body, action);
      await refresh();
      report(
        action === 'draft'
          ? '已保存到待分享，可在草稿中核对材料'
          : action === 'send'
            ? '已回复原 Issue'
            : action === 'save'
              ? '已保存本地回复'
              : '已略过这版讨论',
      );
    });
  return (
    <article className="assistant-reply">
      <h3>
        <span className="assistant-issue">#{reply.number}</span>
        {reply.title}
      </h3>
      <div className="assistant-reply-body">
        <External url={reply.url}>查看原讨论</External>
        <label>
          回复内容
          <textarea
            id={`assistant-reply-${reply.number}`}
            value={body}
            onChange={(e) => edit(e.target.value)}
            rows={8}
          />
        </label>
        <div className="actions">
          <Button kind="primary" disabled={busy || !body.trim()} action={() => act('send')}>
            确认回复原 Issue
          </Button>
          <Button disabled={busy || !body.trim() || body === reply.body} action={() => act('save')}>
            保存编辑
          </Button>
          <Button disabled={busy || !body.trim()} action={() => act('draft')}>
            存为待分享材料
          </Button>
          <Button disabled={busy} action={() => act('dismiss')}>
            略过此版
          </Button>
        </div>
      </div>
    </article>
  );
}

const runStates = {
  running: '运行中',
  completed: '已完成',
  failed: '失败',
  interrupted: '已中断',
  partial: '部分失败',
};

function runSummary(run: Snapshot['runs'][number]) {
  if (run.task !== 'scan' || run.status !== 'completed') return run.message;
  const counts = new Map<string, number>();
  for (const { outcome } of run.discussions) {
    if (outcome) counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  }
  if (run.discussions.length === 1 && run.discussions[0].outcome)
    return `#${run.discussions[0].number} · ${run.discussions[0].outcome}`;
  return Array.from(counts, ([outcome, count]) => `${outcome} ${count} 项`).join(' · ') || run.message;
}

function RunHistory({ runs, replies }: Pick<Snapshot, 'runs' | 'replies'>) {
  const [limit, setLimit] = useState(8);
  const { go } = useWorkbench();
  return (
    <section className="assistant-inbox" aria-labelledby="assistant-history-title">
      <header>
        <h2 id="assistant-history-title">任务运行历史</h2>
      </header>
      {!runs.length && <p>暂无任务运行历史。</p>}
      {runs.slice(0, limit).map((run) => (
        <details className="assistant-run" key={run.task + run.startedAt}>
          <summary>
            <strong>{run.task === 'review' ? '从 Agent 会话整理经验' : '回复团队提问'}</strong>
            <span>{runStates[run.status]}</span>
            <span className="assistant-run-result">{runSummary(run)}</span>
          </summary>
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
                  {item.outcome}
                  {item.kind === 'Issue' && replies.some((reply) => reply.url === item.url) && (
                    <Button
                      kind="link"
                      action={() => document.getElementById(`assistant-reply-${item.number}`)?.focus()}
                    >
                      编辑当前待确认回复
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      ))}
      {runs.length > limit && <Button action={() => setLimit(limit + 12)}>查看更多记录</Button>}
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
      report((enabled ? '已开启' : '已关闭') + (task === 'review' ? '自动整理经验' : '自动回复分给我的问题'));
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
        <div>
          <h1 tabIndex={-1}>{labels.assistant}</h1>
          <p className="assistant-project">
            <Icon name="folder" />
            {home.project?.dir}
          </p>
        </div>
      </header>
      <div className="assistant-header">
        <div>
          <h2>自动化设置</h2>
          <div className="assistant-save-status">
            <p className="assistant-project" style={{ visibility: saving ? 'hidden' : undefined }}>
              {!config.enabled && !canStart
                ? '打开下方任一自动化开关，即可启动对应任务。'
                : '整理项目经验并跟进分派给你的提问。'}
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
            disabled={busy || (!config.enabled && !canStart)}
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
          disabled={busy}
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
            runPending={state.taskBusy.review}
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
          {!progress.errors.review && progress.result && <p>{progress.result}</p>}
        </TaskPanel>
        <TaskPanel
          id="bounty"
          title="回复团队提问"
          icon="bounty"
          enabled={bountyOn}
          switchLabel="自动回复分给我的问题"
          toggle={() => toggleTask('scan', !bountyOn)}
          disabled={busy}
          lastManualAt={progress.scanManualAt ?? null}
          error={progress.errors.scan}
          detail="开启后，Agent 可以用你的账号在 GitHub 上直接回答分给你的问题，也可以向提问人追问。"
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
            runPending={state.taskBusy.scan}
          />
          {progress.lastScan && <p>上次检查　{when(progress.lastScan)}</p>}
          {progress.nextScan && <p>下次检查　{when(progress.nextScan)}</p>}
        </TaskPanel>
      </div>
      {showPrompt && <SessionDraftPrompt close={() => setShowPrompt(false)} />}
      <section className="assistant-inbox" aria-labelledby="assistant-inbox-title">
        <header>
          <h2 id="assistant-inbox-title">
            待确认回复{state.replies.length > 0 && <span>{state.replies.length}</span>}
          </h2>
          <span className="assistant-target">
            <Icon name="git" />
            {home.project?.repo} / {home.project?.projectId}
          </span>
        </header>
        {state.replies.length ? (
          state.replies.map((reply) => (
            <ReplyEditor key={reply.number + reply.version} reply={reply} refresh={refresh} />
          ))
        ) : (
          <p className="assistant-empty-note">当前没有待确认的回复。</p>
        )}
      </section>
      {progress.activity && (
        <p className="assistant-notice" role="status">
          <Icon name="activity" />
          {progress.activity}
        </p>
      )}
      <RunHistory runs={state.runs} replies={state.replies} />
    </div>
  );
}
