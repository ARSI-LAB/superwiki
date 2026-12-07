import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatResult } from '../shared';
import { AgentEdit } from './AgentEdit';
import { QuestionForm } from './HomeQuestion';
import { Icon } from './Icon';
import { api, labels } from './model';
import { Button, CopyPrompt, External } from './ui';
import { useWorkbench } from './workbench';

const suggestions = [
  { label: '查知识库', prompt: '项目有哪些开发约定？', icon: 'search' },
  { label: '把经验提交到知识库', prompt: '我想分享一条项目经验，帮我整理并提交到知识库。', icon: 'addFile' },
  { label: '修改知识库格式', prompt: '帮我修改知识库格式规范。', icon: 'rename' },
  { label: '向团队提问', prompt: '我想向团队提问，帮我起草一个团队问题。', icon: 'bounty' },
];

function Reply({ result, askTeam, pending }: { result: ChatResult; askTeam(): void; pending: boolean }) {
  const { run } = useWorkbench();
  const sources = result.answer ? result.sources : result.checked;
  return (
    <>
      <p className="chat-answer">
        {result.answer ||
          (result.proposals.length || result.operations.length
            ? ''
            : '这次查阅的资料里没有足够依据，可以请同事帮忙。')}
      </p>
      {result.proposals.map((proposal) => (
        <AgentEdit key={proposal.token} proposal={proposal} />
      ))}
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

export function KnowledgeChat() {
  const { home, busy, chat } = useWorkbench();
  const { turns, pending, readingPosition } = chat;
  const lastId = turns.at(-1)?.id ?? '';
  const composer = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const latest = useRef<HTMLElement>(null);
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
      <header className="chat-header">
        <h1 tabIndex={-1}>{labels.ask}</h1>
        <span title={home.project?.repo}>
          <Icon name="git" />
          {home.project?.repo}
        </span>
        <Button
          icon="plus"
          disabled={busy || pending || (!turns.length && !chat.draft)}
          action={() => {
            chat.startNew();
            composer.current?.querySelector('textarea')?.focus({ preventScroll: true });
          }}
        >
          新对话
        </Button>
      </header>
      <div className="chat-body">
        <div className="chat-scroll" role="log" aria-label="当前对话" ref={viewport}>
          <div ref={messages}>
            {!turns.length && (
              <div className="chat-empty">
                <span>
                  <Icon name="conversation" />
                </span>
                <h2>今天想做什么？</h2>
                <p>查团队知识、分享验证过的做法，或请同事帮忙。</p>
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
                  <p className="meta">正在处理…</p>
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
          placeholder={turns.length ? '继续对话…' : '告诉 Agent 你想做什么…'}
          onSend={chat.send}
        />
      </div>
    </section>
  );
}
