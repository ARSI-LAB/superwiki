import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KnowledgeAnswer } from '@superwiki/curator';
import { AskTeam } from './AskTeam';
import { QuestionForm } from './HomeQuestion';
import { Icon } from './Icon';
import { api, errorText } from './model';
import { CopyPrompt } from './ui';
import { useWorkbench } from './workbench';

interface Turn {
  question: string;
  result?: KnowledgeAnswer;
  error?: string;
}

function Reply({ question, result }: { question: string; result: KnowledgeAnswer }) {
  const { run } = useWorkbench();
  const sources = result.answer ? result.sources : result.checked;
  return (
    <>
      <p className="chat-answer">{result.answer || '这次查阅的资料里没有足够依据，可以请同事帮忙。'}</p>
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
      {!result.answer && (
        <AskTeam
          question={question}
          checked={
            sources.length
              ? sources.map((source) => source.title + ' ' + source.url).join('\n')
              : '当前知识库快照中没有可查阅的文章。'
          }
        />
      )}
    </>
  );
}

export function KnowledgeChat() {
  const { home } = useWorkbench();
  return <Conversation key={home.project?.dir} />;
}

function Conversation() {
  const { home, initialQuestion } = useWorkbench();
  const [turns, setTurns] = useState<Turn[]>(() => {
    const first = initialQuestion.current;
    return first && first.dir === home.project?.dir ? [{ question: first.question }] : [];
  });
  const viewport = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const latest = useRef<HTMLElement>(null);
  const pendingTurn = turns.at(-1);
  const pending = !!pendingTurn && !pendingTurn.result && !pendingTurn.error;

  useEffect(() => {
    initialQuestion.current = null;
  }, [initialQuestion]);
  useEffect(() => {
    if (!pending || !pendingTurn) return;
    let active = true;
    const context = turns
      .slice(0, -1)
      .filter((turn) => turn.result)
      .slice(-4)
      .map((turn) => ({ question: turn.question, answer: turn.result!.answer }));
    function finish(outcome: Partial<Turn>) {
      if (active)
        setTurns((previous) => [...previous.slice(0, -1), { ...previous[previous.length - 1], ...outcome }]);
    }
    void api.askKnowledge(pendingTurn.question, context).then(
      (result) => finish({ result }),
      (err) => finish({ error: errorText(err) || '请稍后重试。' }),
    );
    return () => {
      active = false;
    };
  }, [turns, pendingTurn, pending]);

  useLayoutEffect(() => {
    latest.current?.scrollIntoView({ block: 'start' });
  }, [turns.length]);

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
        <h1 tabIndex={-1}>知识库问答</h1>
        <span title={home.project?.repo}>
          <Icon name="git" />
          {home.project?.repo}
        </span>
      </header>
      <div className="chat-body">
        <div className="chat-scroll" role="log" aria-label="当前对话" ref={viewport}>
          <div ref={messages}>
            {!turns.length && (
              <div className="chat-empty">
                <span>
                  <Icon name="book" />
                </span>
                <h2>想了解项目里的哪件事？</h2>
                <p>从团队 Wiki 查找答案，附上可核对的原文。</p>
              </div>
            )}
            {turns.map((turn, index) => (
              <article
                className="chat-turn"
                key={index}
                ref={index === turns.length - 1 ? latest : undefined}
              >
                <h2 className="chat-question">{turn.question}</h2>
                <div className="chat-speaker">
                  <Icon name="book" />
                  知识库
                </div>
                {turn.result ? (
                  <Reply question={turn.question} result={turn.result} />
                ) : turn.error ? (
                  <div>
                    <p className="error">暂时无法回答。{turn.error}</p>
                    {index === turns.length - 1 && (
                      <button
                        className="secondary"
                        onClick={() => setTurns([...turns.slice(0, -1), { question: turn.question }])}
                      >
                        重试
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="meta">正在查阅知识库…</p>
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
      <div className="chat-compose">
        <QuestionForm
          suggestions={!turns.length ? ['提交改动前需要跑哪些测试？', '项目有哪些开发约定？'] : undefined}
          pending={pending}
          placeholder={turns.length ? '继续提问…' : '输入知识库问题…'}
          onSend={(question) => setTurns((previous) => [...previous, { question }])}
        />
      </div>
    </section>
  );
}
