import { startTransition, useEffect, useOptimistic, useState } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText, labels } from './model';
import { Button, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import { TaskPanel, ScheduleFields, WebhookSettings } from './TaskPanel';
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
          回复预览
          <textarea value={body} onChange={(e) => edit(e.target.value)} rows={8} />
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

export function Assistant() {
  const initial = useLoaderData() as Snapshot;
  const [state, setState] = useState(initial);
  type Options = Parameters<typeof api.configureAssistant>[1];
  const [webhookPending, setWebhookPending] = useState(false);
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof api.listDreamSessions>> | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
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
  const bountyMode = webhookPending ? 'webhook' : selected.bountyMode;
  const reviewOn = config.enabled && config.reviewEnabled;
  const bountyOn = config.enabled && config.bountyEnabled;
  const canStart = !webhookPending && (config.reviewEnabled || config.bountyEnabled);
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
  const changeOptions = (options: Omit<Options, 'secret'>) => {
    const saved = saveOptions(options);
    startTransition(async () => {
      selectOptions(options);
      await saved;
    });
  };
  const toggleTask = (task: 'review' | 'scan', enabled: boolean) =>
    run(async () => {
      setState(await api.configureAssistant({ task, enabled }, {}));
      report((enabled ? '已开启' : '已关闭') + (task === 'review' ? '自动整理经验' : '自动跟进提问'));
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
          <p className="assistant-project">整理项目经验并跟进分派给你的提问。</p>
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
            kind={config.enabled ? 'destructive' : 'primary'}
            disabled={busy || (!config.enabled && !canStart)}
            action={toggle}
          >
            {toggleLabel || (config.enabled ? '关闭个人自动化' : '开启个人自动化')}
          </Button>
        </div>
        <div className="assistant-feedback">
          {saveError || loadError ? (
            <p role="alert" className="message error">
              {saveError || loadError}
            </p>
          ) : (
            <p className="assistant-notice" role="status">
              {saving ? (
                '正在保存设置…'
              ) : progress.activity ? (
                <>
                  <Icon name="activity" />
                  {progress.activity}
                </>
              ) : (
                !config.enabled &&
                !canStart &&
                (webhookPending ? '请填写 Webhook 密钥。' : '打开下方任一自动化开关，即可启动对应任务。')
              )}
            </p>
          )}
        </div>
      </div>
      <div className="assistant-task-grid">
        <TaskPanel
          id="review"
          title="本地 Dreaming"
          icon="book"
          enabled={reviewOn}
          switchLabel="自动整理经验"
          toggle={() => toggleTask('review', !reviewOn)}
          disabled={busy}
          lastManualAt={progress.reviewManualAt ?? null}
          error={progress.errors.review}
          detail="从本项目新增或续写的 Codex 会话提取经验，草稿会出现在「待分享」。"
          actions={
            <>
              <Button
                kind="secondary"
                pending={state.taskBusy.review}
                disabled={busy}
                action={() =>
                  run(async () => {
                    setSessions(await api.listDreamSessions());
                    setChosen([]);
                  })
                }
              >
                选择会话
              </Button>
              {sessions && (
                <fieldset>
                  <legend>选择本项目的 Codex 会话</legend>
                  {sessions.length === 0 && <p>当前项目暂无可整理的会话。</p>}
                  {sessions.map((s) => (
                    <label key={s.id} style={{ display: 'block' }}>
                      <input
                        type="checkbox"
                        checked={chosen.includes(s.id)}
                        onChange={(e) =>
                          setChosen(e.target.checked ? [...chosen, s.id] : chosen.filter((id) => id !== s.id))
                        }
                      />{' '}
                      {when(s.updated)} · {s.branch} · {s.id}
                    </label>
                  ))}
                  <Button
                    disabled={busy || !chosen.length}
                    action={() =>
                      run(async () => {
                        const count = await api.dreamSessions(chosen);
                        setSessions(null);
                        report('已整理 ' + chosen.length + ' 个会话，新增或更新 ' + count + ' 份草稿');
                      })
                    }
                  >
                    整理所选会话
                  </Button>
                  <Button disabled={busy} action={() => setSessions(null)}>
                    取消
                  </Button>
                </fieldset>
              )}
              <Button kind="link" action={() => go('/drafts')}>
                预览草稿 PR
              </Button>
            </>
          }
        >
          <ScheduleFields
            label="整理触发方式"
            intervalLabel="整理间隔（分钟）"
            webhook={false}
            disabled={busy}
            mode={selected.frequency === 'interval' ? 'poll' : 'daily'}
            minutes={config.reviewMinutes || ''}
            time={config.time}
            changeMode={(mode) => changeOptions({ frequency: mode === 'daily' ? 'daily' : 'interval' })}
            changeTime={(time) => saveOptions({ time })}
            changeMinutes={(value) => saveOptions({ reviewMinutes: Number(value) })}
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
              <span>整理后自动分享草稿</span>
            </label>
            <p id="auto-share-description">
              手动或定时整理后，将全部待分享草稿和 Skill 提交到 {home.project?.repo} /{' '}
              {home.project?.projectId}，包括已有草稿。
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
          switchLabel="自动跟进提问"
          toggle={() => toggleTask('scan', !bountyOn)}
          disabled={busy || (webhookPending && !bountyOn)}
          lastManualAt={progress.scanManualAt ?? null}
          error={progress.errors.scan}
          detail="检查分派给你的团队提问，核对依据并准备回复。"
          actions={
            <Button
              kind="secondary"
              pending={state.taskBusy.scan}
              disabled={busy || webhookPending}
              action={() => task('scan')}
            >
              {state.taskBusy.scan ? '检查中…' : '立即检查'}
            </Button>
          }
        >
          <label className="checkbox-choice">
            <input
              type="checkbox"
              checked={selected.autoReply}
              disabled={busy}
              onChange={(e) => changeOptions({ autoReply: e.target.checked })}
            />
            允许 Agent 直接回复分派给我的 Issue
          </label>
          <ScheduleFields
            label="提问触发方式"
            mode={bountyMode}
            disabled={busy}
            time={config.bountyTime}
            minutes={config.pollMinutes}
            changeMode={(next) => {
              const needsSecret = next === 'webhook' && !config.hasSecret;
              setWebhookPending(needsSecret);
              if (!needsSecret) changeOptions({ bountyMode: next });
            }}
            changeTime={(bountyTime) => saveOptions({ bountyTime })}
            changeMinutes={(value) => saveOptions({ pollMinutes: Number(value) })}
          >
            <WebhookSettings
              port={config.port}
              hasSecret={config.hasSecret}
              disabled={busy}
              commit={async (patch) => {
                const saved = await saveOptions({ bountyMode: 'webhook', ...patch });
                if (saved) setWebhookPending(false);
                return saved;
              }}
            />
          </ScheduleFields>
          {bountyMode === 'webhook' && (
            <p>
              将公网 HTTPS 回调转发至 <code>http://127.0.0.1:{config.port}/github</code>。在团队 Wiki 仓库
              Webhooks 中选择 application/json、Issues 和 Issue comments，填写相同密钥。
            </p>
          )}
          {progress.lastScan && <p>上次检查　{when(progress.lastScan)}</p>}
          {progress.nextScan && <p>下次检查　{when(progress.nextScan)}</p>}
          {config.bountyMode === 'webhook' && <p>最近收到签名事件　{when(progress.lastDelivery)}</p>}
        </TaskPanel>
      </div>
      <section className="assistant-inbox" aria-labelledby="assistant-inbox-title">
        <header>
          <h2 id="assistant-inbox-title">
            待确认的提问回复 <span>{state.replies.length}</span>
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
          <div className="assistant-inbox-empty">
            <Icon name="drafts" />
            <div>
              <strong>暂无待确认的回复</strong>
              <p>回复草稿生成后，你可以在这里预览、编辑，再发到原 Issue。</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
