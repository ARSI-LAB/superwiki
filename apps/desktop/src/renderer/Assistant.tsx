import { useEffect, useState, type ReactNode } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText, labels, curatorOwnerHint } from './model';
import { Button, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';
import { Icon } from './Icon';
import './assistant.css';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Reply = Snapshot['replies'][number];

function TeamCurator() {
  const { go } = useWorkbench();
  return <section className="panel assistant-curator" aria-labelledby="team-curator-title">
    <div><h2 id="team-curator-title">团队 Curator</h2>
      <p>在原 PR 中整理团队投稿，并为团队提问引用已有答案或分派查证。{curatorOwnerHint}</p>
    </div>
    <Button action={() => go('/curator')}>管理 Curator</Button>
  </section>;
}

export function AssistantLoadError() {
  const message = errorText(useRouteError());
  const { revalidate, state } = useRevalidator();
  const outdated = /No handler registered for ['"]superwiki:assistant['"]|\.assistant is not a function/i.test(message);
  return <section className="assistant-page">
    <Heading title={labels.assistant} />
    <TeamCurator />
    <div className="panel">
      <h2>{outdated ? '请重新启动 SuperWiki' : '助手暂时无法打开'}</h2>
      <p role="alert">{outdated
        ? '当前桌面进程缺少助手接口。请退出并重新打开 SuperWiki。如果通过终端启动，请重新运行 pnpm dev。'
        : message}</p>
      {!outdated && <Button disabled={state !== 'idle'} action={() => void revalidate()}>重试</Button>}
    </div>
  </section>;
}

function TaskPanel({ id, title, icon, enabled, running, lastManualAt, detail, children, actions }: {
  id: string; title: string; icon: string; enabled: boolean; running: boolean;
  lastManualAt?: string; detail: string; children: ReactNode; actions: ReactNode;
}) {
  return <section className="assistant-task" aria-labelledby={id + '-heading'} data-task={id}>
    <header className="assistant-task-heading">
      <span className="assistant-task-icon"><Icon name={icon} /></span>
      <h2 id={id + '-heading'}>{title}</h2>
      <span className="assistant-task-state" data-active={running}>
        {running ? '已启动' : enabled ? '随助手启动' : '已停用'}
      </span>
    </header>
    <div className="assistant-once">
      <p>{detail}</p>
      <div className="actions">{actions}</div>
      <p>上次手动启动　{lastManualAt ? <time dateTime={lastManualAt}>{when(lastManualAt)}</time> : '尚无记录'}</p>
    </div>
    <div className="assistant-task-form">{children}</div>
  </section>;
}

function ReplyEditor({ reply, refresh }: { reply: Reply; refresh(): Promise<void> }) {
  const [body, edit] = useState(reply.body);
  const { busy, run, report } = useWorkbench();
  const act = (action: 'save'|'send'|'dismiss') => run(async () => {
    await api.assistantReply(reply.number, reply.version, body, action);
    await refresh();
    report(action === 'send' ? '已回复原 Issue' : action === 'save' ? '已保存本地回复' : '已略过这版讨论');
  });
  return <article className="assistant-reply">
    <h3><span className="assistant-issue">#{reply.number}</span>{reply.title}</h3>
    <div className="assistant-reply-body">
    <External url={reply.url}>查看原讨论</External>
    <label>回复预览<textarea value={body} onChange={e => edit(e.target.value)} rows={8} /></label>
    <div className="actions">
      <Button kind="primary" disabled={busy || !body.trim()} action={() => act('send')}>确认回复原 Issue</Button>
      <Button disabled={busy || !body.trim() || body === reply.body} action={() => act('save')}>保存编辑</Button>
      <Button disabled={busy} action={() => act('dismiss')}>略过此版</Button>
    </div>
  </div></article>;
}

export function Assistant() {
  const initial = useLoaderData() as Snapshot;
  const [state, setState] = useState(initial);
  type Options = Parameters<typeof api.configureAssistant>[1];
  const [review, setReview] = useState<Pick<Options, 'reviewEnabled' | 'frequency' | 'time'>>({});
  const [bounty, setBounty] = useState<Pick<Options, 'bountyEnabled' | 'bountyMode' | 'pollMinutes' | 'port'>>({});
  const [secret, setSecret] = useState('');
  const [loadError, setLoadError] = useState('');
  const { home, busy, run, go, report } = useWorkbench();
  const refresh = async () => { setState(await api.assistant()); setLoadError(''); };
  useEffect(() => {
    let live = true;
    const timer = setInterval(() => void api.assistant().then(data => {
      if (live) { setState(data); setLoadError(''); }
    }, e => { if (live) setLoadError(errorText(e)); }), 5000);
    return () => { live = false; clearInterval(timer); };
  }, []);
  const options = { ...state.config, ...review, ...bounty };
  const reviewEdited = Object.entries(review).some(([key, value]) => state.config[key as keyof typeof review] !== value);
  const bountyEdited = Object.entries(bounty).some(([key, value]) => state.config[key as keyof typeof bounty] !== value) || Boolean(secret);
  const canStart = !reviewEdited && !bountyEdited && (state.config.reviewEnabled || state.config.bountyEnabled);
  const toggle = () => run(async () => {
    const data = await api.configureAssistant(!state.config.enabled, {});
    setState(data);
    report(data.config.enabled ? '助手已开启' : '助手已关闭');
  });
  const saveReview = () => run(async () => {
    setState(await api.configureAssistant(undefined, review));
    setReview({});
    report('已保存整理经验设置');
  });
  const saveBounty = () => run(async () => {
    setState(await api.configureAssistant(undefined, { ...bounty, secret }));
    setBounty({}); setSecret('');
    report('已保存 Bounty 设置');
  });
  const task = (kind: 'review'|'scan') => run(async () => {
    await api.requestAssistant(kind); await refresh(); report('任务已排队');
  });
  const { config, progress, workers } = state;
  return <div className="assistant-page">
    <header className="assistant-header">
      <div><h1 tabIndex={-1}>{labels.assistant}</h1>
        <p className="assistant-project"><Icon name="folder" />{home.project?.dir}</p>
      </div>
    </header>
    <TeamCurator />
    <div className="assistant-header">
      <div><h2>成员自动化</h2><p className="assistant-project">每位成员都可以整理自己的项目经验，并为分派给自己的 Bounty 准备回复草稿。</p>
        {config.lastEnabledAt && <p className="assistant-project">上次开启常驻助手　<time dateTime={config.lastEnabledAt}>{when(config.lastEnabledAt)}</time></p>}
      </div>
      <div className="actions">
        <Status tone={state.running ? 'success' : 'neutral'}>{state.running ? '运行中' : config.enabled ? '等待启动' : '已关闭'}</Status>
        <Button kind={config.enabled ? 'secondary' : 'primary'} disabled={busy || (!config.enabled && !canStart)} action={toggle}>
          {config.enabled ? '关闭成员助手' : '开启成员助手'}
        </Button>
      </div>
    </div>
    {!config.enabled && !canStart && <p className="assistant-notice" role="status">{reviewEdited || bountyEdited
      ? '保存或撤销修改后，即可开启助手。' : '在任务设置中启用至少一项，再开启助手。'}</p>}
    {(loadError || progress.error) && <p role="alert" className="message error">{loadError || progress.error}</p>}
    {progress.activity && <p className="assistant-notice" role="status"><Icon name="activity" />{progress.activity}</p>}
    <div className="assistant-task-grid">
    <TaskPanel id="review" title="整理经验" icon="book" enabled={config.reviewEnabled} running={workers.review}
      lastManualAt={progress.reviewManualAt} detail="从项目记忆和工作记录中提炼经验草稿。"
      actions={<><Button kind="primary" disabled={busy || state.taskBusy.review} action={() => task('review')}>{state.taskBusy.review ? '整理中…' : '单次触发'}</Button>
        <Button kind="link" action={() => go('/drafts')}>预览 PR</Button></>}>
      <label className="assistant-toggle"><input type="checkbox" checked={options.reviewEnabled} onChange={e => setReview({ ...review, reviewEnabled: e.target.checked })} />常驻整理经验</label>
      <div className="assistant-fields">
        <label>整理频率<select aria-label="整理频率" value={options.frequency} onChange={e => setReview({ ...review, frequency: e.target.value as typeof options.frequency })}>
          <option value="weekdays">每个工作日</option><option value="daily">每天</option><option value="manual">仅手动</option>
        </select></label>
        {options.frequency !== 'manual' && <label>本机时间<input type="time" value={options.time} onChange={e => setReview({ ...review, time: e.target.value })} /></label>}
      </div>
      <div className="assistant-form-actions">
        <Button disabled={busy || !reviewEdited} action={saveReview}>保存整理设置</Button>
        {reviewEdited && <Button kind="link" disabled={busy} action={() => setReview({})}>撤销修改</Button>}
      </div>
      {progress.lastReview && <p>上次整理　{when(progress.lastReview)}</p>}
      {workers.review && progress.nextReview && <p>下次整理　{when(progress.nextReview)}</p>}
      {progress.result && <p>{progress.result}</p>}
    </TaskPanel>
    <TaskPanel id="bounty" title="回复 Bounty" icon="bounty" enabled={config.bountyEnabled} running={workers.scan}
      lastManualAt={progress.scanManualAt} detail="检查分派给你的 Issue，核对依据并准备回复。"
      actions={<Button kind="primary" disabled={busy || state.taskBusy.scan} action={() => task('scan')}>{state.taskBusy.scan ? '检查中…' : '检查一次 Bounty'}</Button>}>
      <label className="assistant-toggle"><input type="checkbox" checked={options.bountyEnabled} onChange={e => setBounty({ ...bounty, bountyEnabled: e.target.checked })} />常驻跟进 Bounty</label>
      <div className="assistant-fields">
        <label>Bounty 触发方式<select aria-label="Bounty 触发方式" value={options.bountyMode} onChange={e => setBounty({ ...bounty, bountyMode: e.target.value as typeof options.bountyMode })}>
          <option value="poll">定时轮询</option><option value="webhook">GitHub Webhook</option><option value="off">仅手动</option>
        </select></label>
        {options.bountyMode === 'poll' && <label>轮询间隔（分钟）<input type="number" min={1} max={10080} value={options.pollMinutes} onChange={e => setBounty({ ...bounty, pollMinutes: Number(e.target.value) })} /></label>}
        {options.bountyMode === 'webhook' && <>
          <label>监听端口<input type="number" min={1} max={65535} value={options.port} onChange={e => setBounty({ ...bounty, port: Number(e.target.value) })} /></label>
          <label>Webhook 密钥<input type="password" autoComplete="new-password" placeholder={state.config.hasSecret ? '已设置，留空沿用' : ''} value={secret} onChange={e => setSecret(e.target.value)} /></label>
        </>}
      </div>
      {options.bountyMode === 'webhook' && <p>将公网 HTTPS 回调转发至 <code>http://127.0.0.1:{options.port}/github</code>。在团队 Wiki 仓库 Webhooks 中选择 application/json、Issues 和 Issue comments，填写相同密钥。</p>}
      <div className="assistant-form-actions">
        <Button disabled={busy || !bountyEdited} action={saveBounty}>保存 Bounty 设置</Button>
        {bountyEdited && <Button kind="link" disabled={busy} action={() => { setBounty({}); setSecret(''); }}>撤销修改</Button>}
      </div>
      {progress.lastScan && <p>上次检查　{when(progress.lastScan)}</p>}
      {config.bountyMode === 'webhook' && <p>最近收到签名事件　{when(progress.lastDelivery)}</p>}
    </TaskPanel>
    </div>
    <section className="assistant-inbox" aria-labelledby="assistant-inbox-title">
      <header><h2 id="assistant-inbox-title">待确认的 Bounty 回复 <span>{state.replies.length}</span></h2>
        <span className="assistant-target"><Icon name="git" />{home.project?.repo}</span>
      </header>
      {state.replies.length ? state.replies.map(reply => <ReplyEditor key={reply.number + reply.version} reply={reply} refresh={refresh} />)
        : <div className="assistant-inbox-empty"><Icon name="drafts" /><div><strong>暂无待确认的回复</strong>
          <p>助手准备好草稿后，你可以在这里预览、编辑，再发到原 Issue。</p></div></div>}
    </section>
  </div>;
}
