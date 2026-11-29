import { useRef, useState, type FormEvent } from 'react';
import { Icon } from './Icon';
import { useWorkbench } from './workbench';

export function QuestionForm({
  onSend,
  pending = false,
  placeholder,
  suggestions,
}: {
  onSend(question: string): void;
  pending?: boolean;
  placeholder: string;
  suggestions?: string[];
}) {
  const [input, setInput] = useState('');
  const field = useRef<HTMLTextAreaElement>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || pending) return;
    onSend(text);
    setInput('');
    field.current?.focus();
  }
  return (
    <>
      <form onSubmit={submit} className="home-question-form">
        <textarea
          aria-label="知识库问题"
          placeholder={placeholder}
          rows={1}
          maxLength={2000}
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
        <span className="home-question-shortcut">Shift + Enter 换行</span>
        <button
          type="submit"
          className="primary"
          aria-label="发送问题"
          title="发送问题"
          disabled={pending || !input.trim()}
        >
          <Icon name="sendUp" />
        </button>
      </form>
      {suggestions && (
        <div className="chat-suggestions" role="group" aria-label="示例问题">
          {suggestions.map((question) => (
            <button
              type="button"
              key={question}
              onClick={() => {
                setInput(question);
                field.current?.focus();
              }}
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function HomeQuestion() {
  const { home, initialQuestion, go, busy } = useWorkbench();
  return (
    <section className="home-question" aria-labelledby="home-question-heading">
      <h2 id="home-question-heading">知识库问答</h2>
      <QuestionForm
        placeholder="例如，提交改动前需要跑哪些测试？"
        pending={busy}
        onSend={(question) => {
          initialQuestion.current = { dir: home.project?.dir, question };
          go('/ask');
        }}
      />
    </section>
  );
}
