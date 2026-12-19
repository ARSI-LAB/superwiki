import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ChatResult } from '../shared';
import { AgentEdit } from './AgentEdit';
import { QuestionForm } from './HomeQuestion';
import { Icon } from './Icon';
import { api, labels } from './model';
import { Button, CopyPrompt, External, Heading } from './ui';
import { useWorkbench } from './workbench';

function AgentEmblem() {
  return (
    <svg
      className="agent-emblem"
      viewBox="0 0 132 84"
      fill="none"
      aria-hidden="true"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path fill="var(--active)" d="m17 59 43-17 51 17-43 21z" />
      <path fill="var(--primary)" d="M19 53 57 37l10 6 40-6 5 17-45 20-48-16z" />
      <g stroke="currentColor" strokeWidth="1.4" fill="var(--paper)">
        <path d="m21 51 3-5 40 14 40-14 5 6-42 18z" />
        <path d="M22 48 36 25q21 2 31 20 12-18 34-18l7 20Q82 49 67 66 51 52 22 48Z" />
        <path d="M67 45v21M35 35q17 3 25 15m-28-9q16 2 24 10M76 50q8-8 22-10" />
      </g>
      <path
        d="M64 6h30a8 8 0 0 1 8 8v11a8 8 0 0 1-8 8H76l-12 9v-9a8 8 0 0 1-8-8V14a8 8 0 0 1 8-8Z"
        fill="var(--primary)"
      />
      <g fill="var(--on)">
        <circle cx="69" cy="20" r="2" />
        <circle cx="79" cy="20" r="2" />
        <circle cx="89" cy="20" r="2" />
      </g>
      <path
        fill="currentColor"
        d="M22 9q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10Zm94 15q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7Z"
      />
      <path stroke="currentColor" d="M40 6v8m-4-4h8m64 53v8m-4-4h8" />
    </svg>
  );
}

const suggestions = [
  {
    label: '查知识库',
    prefix: '帮我查查知识库：',
    prompt: '帮我查查知识库，提交代码前要做哪些检查？',
    icon: 'search',
  },
  {
    label: '处理 PR',
    prefix: '帮我检查这个 PR：',
    secondary: true,
    prompt: '帮我看看这个 PR 改了什么，还有哪些问题需要我处理。PR 链接或编号：',
    icon: 'tasks',
  },
  {
    label: '整理经验',
    prefix: '帮我把以下做法整理成经验草稿：',
    prompt: '我想分享一个试过管用的做法，帮我写进知识库。',
    icon: 'addFile',
  },
  {
    label: '向团队提问',
    prefix: '我想问问同事，帮我把这个问题说清楚：',
    prompt: '我想问问同事，帮我把这个问题说清楚：',
    icon: 'bounty',
  },
  {
    label: '修改知识库格式',
    prefix: '我想修改知识库的写作规则：',
    secondary: true,
    prompt: '我想改一下知识库里写文档的规矩。以后写的时候要注意这一点：',
    icon: 'rename',
  },
];

function Reply({ result, askTeam, pending }: { result: ChatResult; askTeam(): void; pending: boolean }) {
  const { run } = useWorkbench();
  const sources = result.answer ? result.sources : result.checked;
  return (
    <>
      <p className="chat-answer">
        {result.snapshot?.stale && '本次同步失败，回答参考的是上次同步的本地副本。'}
        {result.answer ||
          (result.proposals.length || result.operations.length
            ? ''
            : '这次查阅的资料里没有足够依据，可以请同事帮忙。')}
      </p>
      {result.proposals.map((proposal) => (
        <AgentEdit key={proposal.token} proposal={proposal} />
      ))}
      {result.operations.length > 0 && (
        <div className="chat-operations">
          {result.operations.map((op, i) =>
            op.url ? (
              <External key={i} url={op.url}>
                {op.title}
              </External>
            ) : (
              <p key={i} role="status">
                {op.title}
                {op.file ? ' · ' + op.file : ''}
              </p>
            ),
          )}
        </div>
      )}
      {sources.length > 0 && (
        <div className="chat-sources">
          <h3>{result.answer ? '参考原文' : '已查阅的原文'}</h3>
          <ul>
            {sources.map((source) => (
              <li key={source.url}>
                <a
                  href={source.url}
                  onClick={(event) => {
                    event.preventDefault();
                    run(() => api.open(source.url));
                  }}
                >
                  <Icon name="file" />
                  <span>{source.title}</span>
                  <Icon name="external" />
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result.answer && (
        <CopyPrompt
          kind="secondary"
          label="复制回答和引用"
          copiedLabel="已复制回答和引用"
          text={[result.answer, ...sources.map((source) => source.title + ' ' + source.url)].join('\n\n')}
        />
      )}
      {!result.answer && !result.proposals.length && !result.operations.length && (
        <Button action={askTeam} disabled={pending}>
          向团队提问
        </Button>
      )}
    </>
  );
}

function Waiting({ id }: { id: string }) {
  const { run } = useWorkbench();
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="chat-waiting actions">
      <span className="meta">
        正在处理… <small>{seconds} 秒</small>
      </span>
      <Button action={() => run(() => api.stopAgentTurn(id))}>停止本轮</Button>
    </div>
  );
}
export function KnowledgeChat() {
  const { busy, chat } = useWorkbench();
  const { turns, pending, readingPosition } = chat;
  const lastId = turns.at(-1)?.id ?? '';
  const composer = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const latest = useRef<HTMLElement>(null);
  // A restored thread mounts with completed turns. Only animate a pending
  // question we haven't shown yet, or its reply while this view is open.
  const waitingFor = useRef('');
  useLayoutEffect(() => {
    const node = latest.current;
    const reply = lastId && waitingFor.current === lastId && turns.at(-1)?.result;
    waitingFor.current = pending ? lastId : '';
    if (!node) return;
    if (reply) node.dataset.arrival = 'reply';
    else if (pending && readingPosition.current.turnId !== lastId) node.dataset.arrival = 'question';
    return () => {
      delete node.dataset.arrival;
    };
  }, [lastId, pending, readingPosition, turns]);

  useLayoutEffect(() => {
    const frame = viewport.current;
    if (!frame) return;
    if (readingPosition.current.turnId === lastId) frame.scrollTop = readingPosition.current.top;
    else latest.current?.scrollIntoView({ block: 'start' });
    return () => {
      readingPosition.current = { turnId: lastId, top: frame.scrollTop };
    };
  }, [lastId, readingPosition]);

  useLayoutEffect(() => {
    const frame = viewport.current;
    const content = messages.current;
    if (!frame || !content) return;
    function measure() {
      if (frame) setAwayFromEnd(frame.scrollHeight - frame.clientHeight - frame.scrollTop > 80);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    observer.observe(content);
    frame.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      frame.removeEventListener('scroll', measure);
    };
  }, []);

  return (
    <section className="knowledge-chat" data-empty={!turns.length}>
      <Heading title={labels.ask}>
        <div className="chat-header-actions actions">
          {!!turns.length && (
            <Button
              icon="plus"
              disabled={busy || pending}
              action={() => {
                chat.startNew();
                composer.current?.querySelector('textarea')?.focus({ preventScroll: true });
              }}
            >
              新对话
            </Button>
          )}
          {chat.canRestore && <Button action={chat.restore}>恢复上段对话</Button>}
        </div>
      </Heading>
      <div className="chat-body">
        <div className="chat-scroll" role="log" aria-label="当前对话" ref={viewport}>
          <div ref={messages}>
            {!turns.length && (
              <div className="chat-empty">
                <AgentEmblem />
                <h2>这次想解决什么问题？</h2>
                <p>查阅经验、整理草稿，或明确要求 Agent 在 GitHub 提交 Issue 或 PR。</p>
              </div>
            )}
            {turns.map((turn, index) => (
              <article
                className="chat-turn"
                key={turn.id}
                ref={index === turns.length - 1 ? latest : undefined}
              >
                <h2 className="chat-question">{turn.question}</h2>
                <div className="chat-speaker">
                  <Icon name="book" />
                  {labels.ask}
                </div>
                {turn.result ? (
                  <Reply
                    result={turn.result}
                    pending={pending}
                    askTeam={() => chat.send('帮我向团队提问：' + turn.question)}
                  />
                ) : turn.error ? (
                  <div>
                    <p className="error">{turn.error}</p>
                    {index === turns.length - 1 && (
                      <button className="secondary" onClick={chat.retry}>
                        重试
                      </button>
                    )}
                  </div>
                ) : (
                  <Waiting id={turn.id} />
                )}
              </article>
            ))}
          </div>
        </div>
        {awayFromEnd && (
          <button
            className="chat-jump"
            type="button"
            onClick={() => {
              const frame = viewport.current;
              if (frame) frame.scrollTop = frame.scrollHeight;
              frame?.closest('section')?.querySelector('textarea')?.focus({ preventScroll: true });
            }}
          >
            跳到最新消息 <Icon name="sendUp" />
          </button>
        )}
      </div>
      <div className="chat-compose" ref={composer}>
        <QuestionForm
          input={chat.draft}
          setInput={chat.setDraft}
          suggestions={suggestions}
          pending={pending}
          placeholder={turns.length ? '继续对话…' : '例如，提交代码前要做哪些检查？'}
          onSend={chat.send}
        />
      </div>
    </section>
  );
}
