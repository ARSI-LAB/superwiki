import { useEffect, useState } from 'react';
import { useLoaderData, useRevalidator, useRouteError } from 'react-router-dom';
import { api, when, errorText } from './model';
import { Button, External, Heading, Status } from './ui';
import { useWorkbench } from './workbench';

type Snapshot = Awaited<ReturnType<typeof api.assistant>>;
type Reply = Snapshot['replies'][number];

export function AssistantLoadError() {
  const message = errorText(useRouteError());
  const { revalidate, state } = useRevalidator();
  const outdated = /No handler registered for ['"]superwiki:assistant['"]|\.assistant is not a function/i.test(message);
  return <section className="assistant-page">
    <Heading title="我的助手" />
    <div className="panel">
      <h2>{outdated ? '请重新启动 SuperWiki' : '助手暂时无法打开'}</h2>
      <p role="alert">{outdated
        ? '当前桌面进程缺少助手接口。请退出并重新打开 SuperWiki。如果通过终端启动，请重新运行 pnpm dev。'
        : message}</p>
      {!outdated && <Button disabled={state !== 'idle'} action={() => void revalidate()}>重试</Button>}
    </div>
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
  return <article className="panel">
    <h3>#{reply.number}　{reply.title}</h3>
    <External url={reply.url}>查看原讨论</External>
    <label>回复预览<textarea value={body} onChange={e => edit(e.target.value)} rows={8} /></label>
    <div className="actions">
      <Button kind="primary" disabled={busy || !body.trim()} action={() => act('send')}>确认回复原 Issue</Button>
      <Button disabled={busy || !body.trim() || body === reply.body} action={() => act('save')}>保存编辑</Button>
      <Button disabled={busy} action={() => act('dismiss')}>略过此版</Button>
    </div>
  </article>;
}

export function Assistant() {
  const initial = useLoaderData() as Snapshot;
  const [state, setState] = useState(initial);
  const [options, setOptions] = useState(initial.config);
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
  const save = (enabled: boolean, toggleOff = false) => run(async () => {
    const data = await api.configureAssistant(enabled, toggleOff ? {} : { ...options, secret });
    setState(data); setOptions(data.config); setSecret('');
    report(enabled ? '助手已开启，配置已保存' : '已保存，助手已关闭');
  });
  const task = (kind: 'review'|'scan') => run(async () => {
    await api.requestAssistant(kind); await refresh(); report('任务已排队');
  });
  return <div className="assistant-page">
    <Heading title="我的助手" desc={home.project?.dir}>
      <Status tone={state.running ? 'success' : 'neutral'}>{state.running ? '运行中' : state.config.enabled ? '等待启动' : '已关闭'}</Status>
    </Heading>
    <section className="panel">
      <h2>运行设置</h2>
      <p>使用本机 Codex 的项目上下文和记忆整理经验、准备回复。确认后才会提交到 {home.project?.repo}。</p>
      <div className="assistant-fields">
        <label>整理经验<select aria-label="整理经验" value={options.frequency} onChange={e => setOptions({ ...options, frequency: e.target.value as typeof options.frequency })}>
          <option value="weekdays">每个工作日</option><option value="daily">每天</option><option value="manual">仅手动</option>
        </select></label>
        {options.frequency !== 'manual' && <label>本机时间<input type="time" value={options.time} onChange={e => setOptions({ ...options, time: e.target.value })} /></label>}
        <label>Bounty 触发方式<select aria-label="Bounty 触发方式" value={options.bountyMode} onChange={e => setOptions({ ...options, bountyMode: e.target.value as typeof options.bountyMode })}>
          <option value="poll">定时轮询</option><option value="webhook">GitHub Webhook</option><option value="off">仅手动</option>
        </select></label>
        {options.bountyMode === 'poll' && <label>轮询间隔（分钟）<input type="number" min={1} max={10080} value={options.pollMinutes} onChange={e => setOptions({ ...options, pollMinutes: Number(e.target.value) })} /></label>}
        {options.bountyMode === 'webhook' && <>
          <label>监听端口<input type="number" min={1} max={65535} value={options.port} onChange={e => setOptions({ ...options, port: Number(e.target.value) })} /></label>
          <label>Webhook 密钥<input type="password" autoComplete="new-password" placeholder={state.config.hasSecret ? '已设置，留空沿用' : ''} value={secret} onChange={e => setSecret(e.target.value)} /></label>
        </>}
      </div>
      {options.bountyMode === 'webhook' && <p>将公网 HTTPS 回调转发至 <code>http://127.0.0.1:{options.port}/github</code>。在团队 Wiki 仓库 Webhooks 中选择 application/json、Issues 和 Issue comments，填写相同密钥。</p>}
      <div className="actions">
        <Button kind="primary" disabled={busy} action={() => save(true)}>{state.config.enabled ? '保存并应用' : '开启助手'}</Button>
        {state.config.enabled && <Button disabled={busy} action={() => save(false, true)}>关闭助手</Button>}
      </div>
    </section>
    <section className="panel"><h2>项目任务</h2>
      <p role="status">{state.progress.activity || state.progress.result || '尚无运行记录'}</p>
      {(loadError || state.progress.error) && <p role="alert" className="error">{loadError || state.progress.error}</p>}
      <dl><dt>上次整理</dt><dd>{when(state.progress.lastReview)}</dd>
      {state.running && state.progress.nextReview && <><dt>下次整理</dt><dd>{when(state.progress.nextReview)}</dd></>}
      <dt>上次检查 Bounty</dt><dd>{when(state.progress.lastScan)}</dd>
      {state.config.bountyMode === 'webhook' && <><dt>最近收到签名事件</dt><dd>{when(state.progress.lastDelivery)}</dd></>}</dl>
      <div className="actions"><Button disabled={busy || !state.running} action={() => task('review')}>现在整理经验</Button>
        <Button disabled={busy || !state.running} action={() => task('scan')}>检查 Bounty</Button>
        <Button action={() => go('/drafts')}>前往待分享，预览 PR</Button></div>
    </section>
    <section><h2>待回复的 Bounty · {state.replies.length}</h2>
      {state.replies.length ? state.replies.map(reply => <ReplyEditor key={reply.number + reply.version} reply={reply} refresh={refresh} />)
        : <p>分派给你的问题完成核实后，回复草稿会出现在这里。</p>}
    </section>
  </div>;
}
