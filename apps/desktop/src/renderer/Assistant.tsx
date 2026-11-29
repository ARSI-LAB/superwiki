import { useEffect, useState, type ReactNode } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText, labels } from './model';
import { Button, External, Heading, Status, TriggerModes } from './ui';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import './assistant.css';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Reply = Snapshot['replies'][number];

export function AssistantLoadError() {
  const message = errorText(useRouteError());
  const { revalidate, state } = useRevalidator();
  return (
    <section className="assistant-page">
      <Heading title={labels.assistant} />
      <div className="panel">
        <h2>助手暂时无法打开</h2>
        <p role="alert">{message}</p>
        <Button disabled={state !== 'idle'} action={() => void revalidate()}>
          重试
        </Button>
      </div>
    </section>
  );
}

function TaskPanel({
  id,
  title,
  icon,
  enabled,
  switchLabel,
  toggle,
  disabled,
  lastManualAt,
  detail,
  children,
  actions,
}: {
  id: string;
  title: string;
  icon: string;
  enabled: boolean;
  switchLabel: string;
  toggle(): void;
  disabled: boolean;
  lastManualAt?: string;
  detail: string;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <section className="assistant-task" aria-labelledby={id + '-heading'} data-task={id}>
      <header className="assistant-task-heading">
        <span className="assistant-task-icon">
          <Icon name={icon} />
        </span>
        <h2 id={id + '-heading'}>{title}</h2>
        <button
          type="button"
          className="assistant-switch"
          role="switch"
          aria-checked={enabled}
          aria-label={switchLabel}
          disabled={disabled}
          onClick={toggle}
        >
          <span>{switchLabel}</span>
          <span className="assistant-switch-track" aria-hidden="true" />
        </button>
      </header>
      <div className="assistant-once">
        <p>{detail}</p>
        <div className="actions">{actions}</div>
        <p>
          上次手动启动　
          {lastManualAt ? <time dateTime={lastManualAt}>{when(lastManualAt)}</time> : '尚无记录'}
        </p>
      </div>
      <div className="assistant-task-form">{children}</div>
    </section>
  );
}

function ReplyEditor({ reply, refresh }: { reply: Reply; refresh(): Promise<void> }) {
  const [body, edit] = useState(reply.body);
  const { busy, run, report } = useWorkbench();
  const act = (action: 'save' | 'send' | 'dismiss') =>
    run(async () => {
      await api.assistantReply(reply.number, reply.version, body, action);
      await refresh();
      report(action === 'send' ? '已回复原 Issue' : action === 'save' ? '已保存本地回复' : '已略过这版讨论');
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
  const [review, setReview] = useState<
    Pick<Options, 'frequency' | 'time' | 'reviewMinutes' | 'autoShare' | 'sensitiveCheck'>
  >({});
  const [bounty, setBounty] = useState<Pick<Options, 'bountyMode' | 'bountyTime' | 'pollMinutes' | 'port'>>(
    {},
  );
  const [secret, setSecret] = useState('');
  const [loadError, setLoadError] = useState('');
  const { home, busy, run, go, report } = useWorkbench();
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
  const options = { ...config, ...review, ...bounty };
  const reviewEdited = Object.entries(review).some(
    ([key, value]) => config[key as keyof typeof review] !== value,
  );
  const bountyEdited =
    Object.entries(bounty).some(([key, value]) => config[key as keyof typeof bounty] !== value) ||
    Boolean(secret);
  const reviewOn = config.enabled && config.reviewEnabled;
  const bountyOn = config.enabled && config.bountyEnabled;
  const canStart = !reviewEdited && !bountyEdited && (config.reviewEnabled || config.bountyEnabled);
  const [toggleLabel, setToggleLabel] = useState('');
  const toggle = () =>
    run(async () => {
      setToggleLabel(config.enabled ? '正在停止…' : '正在启动…');
      try {
        const data = await api.configureAssistant(!config.enabled, {});
        setState(data);
        report(data.config.enabled ? '助手已开启' : '助手已关闭');
      } finally {
        setToggleLabel('');
      }
    });
  const saveReview = (enabled?: boolean) =>
    run(async () => {
      const control = enabled === undefined ? undefined : { task: 'review' as const, enabled };
      setState(await api.configureAssistant(control, enabled === false ? {} : review));
      if (enabled !== false) setReview({});
      report(
        enabled === undefined ? '已保存整理设置' : enabled ? '已开启自动整理经验' : '已关闭自动整理经验',
      );
    });
  const saveBounty = (enabled?: boolean) =>
    run(async () => {
      const control = enabled === undefined ? undefined : { task: 'scan' as const, enabled };
      setState(await api.configureAssistant(control, enabled === false ? {} : { ...bounty, secret }));
      if (enabled !== false) {
        setBounty({});
        setSecret('');
      }
      report(
        enabled === undefined ? '已保存提问设置' : enabled ? '已开启自动跟进提问' : '已关闭自动跟进提问',
      );
    });
  const task = (kind: 'review' | 'scan') =>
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
          <p className="assistant-project">整理自己的项目经验，并为分派给自己的提问准备回复草稿。</p>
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
            {toggleLabel || (config.enabled ? '关闭个人助手' : '开启个人助手')}
          </Button>
        </div>
        <div className="assistant-feedback">
          {loadError || progress.error ? (
            <p role="alert" className="message error">
              {loadError || progress.error}
            </p>
          ) : (
            <p className="assistant-notice" role="status">
              {progress.activity ? (
                <>
                  <Icon name="activity" />
                  {progress.activity}
                </>
              ) : (
                !config.enabled &&
                !canStart &&
                (reviewEdited || bountyEdited
                  ? '请先保存或撤销修改。'
                  : '打开下方任一自动化开关，即可启动对应任务。')
              )}
            </p>
          )}
        </div>
      </div>
      <div className="assistant-task-grid">
        <TaskPanel
          id="review"
          title="整理经验"
          icon="book"
          enabled={reviewOn}
          switchLabel="自动整理经验"
          toggle={() => saveReview(!reviewOn)}
          disabled={busy}
          lastManualAt={progress.reviewManualAt}
          detail="从项目记忆和工作记录中提炼经验草稿。"
          actions={
            <>
              <Button
                kind="secondary"
                pending={state.taskBusy.review}
                disabled={busy}
                action={() => task('review')}
              >
                {state.taskBusy.review ? '整理中…' : '立即整理'}
              </Button>
              <Button kind="link" action={() => go('/drafts')}>
                预览 PR
              </Button>
            </>
          }
        >
          <div className="assistant-fields">
            <TriggerModes
              label="整理触发方式"
              value={options.frequency}
              disabled={busy}
              choices={[
                ['daily', '每天'],
                ['interval', '定时轮询'],
              ]}
              change={(frequency) => setReview({ ...review, frequency })}
            />
            {options.frequency === 'interval' ? (
              <label>
                整理间隔（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  value={options.reviewMinutes || ''}
                  onChange={(e) => setReview({ ...review, reviewMinutes: Number(e.target.value) })}
                />
              </label>
            ) : (
              <label>
                本机时间
                <input
                  type="time"
                  value={options.time}
                  onChange={(e) => setReview({ ...review, time: e.target.value })}
                />
              </label>
            )}
          </div>
          <div className="assistant-auto-share">
            <label className="checkbox-choice">
              <input
                type="checkbox"
                checked={options.autoShare}
                disabled={busy}
                aria-describedby="auto-share-description"
                onChange={(e) => setReview({ ...review, autoShare: e.target.checked })}
              />
              <span>整理后自动分享草稿</span>
            </label>
            <p id="auto-share-description">
              手动或定时整理后，将全部待分享草稿和 Skill 提交到 {home.project?.repo}，包括已有草稿。
            </p>
            {options.autoShare && (
              <label className="assistant-share-check">
                分享前检查
                <select
                  disabled={busy}
                  value={options.sensitiveCheck ? 'check' : 'skip'}
                  onChange={(e) => setReview({ ...review, sensitiveCheck: e.target.value === 'check' })}
                >
                  <option value="check">由 Agent 检查敏感信息</option>
                  <option value="skip">跳过检查，直接提交 PR</option>
                </select>
              </label>
            )}
          </div>
          <div className="assistant-form-actions">
            <Button
              kind={reviewEdited ? 'primary' : 'secondary'}
              disabled={busy || !reviewEdited}
              action={() => saveReview()}
            >
              保存整理设置
            </Button>
            {reviewEdited && (
              <Button kind="link" disabled={busy} action={() => setReview({})}>
                撤销修改
              </Button>
            )}
          </div>
          {progress.lastReview && <p>上次整理　{when(progress.lastReview)}</p>}
          {workers.review && progress.nextReview && <p>下次整理　{when(progress.nextReview)}</p>}
          {progress.result && <p>{progress.result}</p>}
        </TaskPanel>
        <TaskPanel
          id="bounty"
          title="回复团队提问"
          icon="bounty"
          enabled={bountyOn}
          switchLabel="自动跟进提问"
          toggle={() => saveBounty(!bountyOn)}
          disabled={busy}
          lastManualAt={progress.scanManualAt}
          detail="检查分派给你的团队提问，核对依据并准备回复。"
          actions={
            <Button
              kind="secondary"
              pending={state.taskBusy.scan}
              disabled={busy}
              action={() => task('scan')}
            >
              {state.taskBusy.scan ? '检查中…' : '立即检查'}
            </Button>
          }
        >
          <div className="assistant-fields">
            <TriggerModes
              label="提问触发方式"
              value={options.bountyMode}
              disabled={busy}
              choices={[
                ['daily', '每天'],
                ['poll', '定时轮询'],
                ['webhook', 'GitHub Webhook'],
              ]}
              change={(bountyMode) => {
                setBounty({ bountyMode });
                setSecret('');
              }}
            />
            {options.bountyMode === 'daily' && (
              <label>
                本机时间
                <input
                  type="time"
                  value={options.bountyTime}
                  onChange={(e) => setBounty({ ...bounty, bountyTime: e.target.value })}
                />
              </label>
            )}
            {options.bountyMode === 'poll' && (
              <label>
                轮询间隔（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  value={options.pollMinutes}
                  onChange={(e) => setBounty({ ...bounty, pollMinutes: Number(e.target.value) })}
                />
              </label>
            )}
            {options.bountyMode === 'webhook' && (
              <>
                <label>
                  监听端口
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={options.port}
                    onChange={(e) => setBounty({ ...bounty, port: Number(e.target.value) })}
                  />
                </label>
                <label>
                  Webhook 密钥
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={state.config.hasSecret ? '已设置，留空沿用' : ''}
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </label>
              </>
            )}
          </div>
          {options.bountyMode === 'webhook' && (
            <p>
              将公网 HTTPS 回调转发至 <code>http://127.0.0.1:{options.port}/github</code>。在团队 Wiki 仓库
              Webhooks 中选择 application/json、Issues 和 Issue comments，填写相同密钥。
            </p>
          )}
          <div className="assistant-form-actions">
            <Button
              kind={bountyEdited ? 'primary' : 'secondary'}
              disabled={busy || !bountyEdited}
              action={() => saveBounty()}
            >
              保存提问设置
            </Button>
            {bountyEdited && (
              <Button
                kind="link"
                disabled={busy}
                action={() => {
                  setBounty({});
                  setSecret('');
                }}
              >
                撤销修改
              </Button>
            )}
          </div>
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
            {home.project?.repo}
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
              <p>助手准备好草稿后，你可以在这里预览、编辑，再发到原 Issue。</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
