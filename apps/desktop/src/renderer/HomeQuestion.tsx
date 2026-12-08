import { useRef, type FormEvent } from 'react';
import { Icon } from './Icon';
import { labels } from './model';
import { useWorkbench } from './workbench';

export function QuestionForm({
  input,
  setInput,
  onSend,
  pending = false,
  placeholder,
  suggestions,
}: {
  input: string;
  setInput(value: string): void;
  onSend(question: string): void;
  pending?: boolean;
  placeholder: string;
  suggestions?: { label: string; prompt: string; icon: string }[];
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || input.length > 2000 || pending) return;
    onSend(text);
    setInput('');
    field.current?.focus();
  }
  return (
    <>
      <form onSubmit={submit} className="home-question-form">
        <textarea
          aria-label="给 Agent 的消息"
          placeholder={placeholder}
          rows={1}
          aria-invalid={input.length > 2000 || undefined}
          ref={field}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <span className="home-question-shortcut">
          Shift + Enter 换行
          {input.length >= 1800 &&
            (input.length > 2000
              ? ' · 超出 ' + (input.length - 2000) + ' 个字符，请分段发送'
              : ' · 还可输入 ' + (2000 - input.length) + ' 个字符')}
        </span>
        <button
          type="submit"
          className="primary"
          aria-label="发送消息"
          title="发送消息"
          disabled={pending || !input.trim() || input.length > 2000}
        >
          <Icon name="sendUp" />
        </button>
      </form>
      {suggestions && (
        <div className="chat-suggestions" role="group" aria-label="常用场景">
          {suggestions.map(({ label, prompt, icon }) => (
            <button
              key={label}
              type="button"
              onClick={() => {
                setInput(prompt);
                field.current?.focus();
              }}
            >
              <Icon name={icon} />
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function HomeQuestion() {
  const { chat, go, busy } = useWorkbench();
  const { draft: input, setDraft: setInput } = chat;
  return (
    <section className="home-question" aria-labelledby="home-question-heading">
      <h2 id="home-question-heading">{labels.ask}</h2>
      <QuestionForm
        input={input}
        setInput={setInput}
        placeholder={
          chat.pending ? 'Agent 正在回答，可以先写下一个问题…' : '例如，提交改动前需要跑哪些测试？'
        }
        pending={busy || chat.pending}
        onSend={(question) => {
          chat.send(question);
          go('/ask');
        }}
      />
    </section>
  );
}
