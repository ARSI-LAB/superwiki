import { useId, useRef, type FormEvent } from 'react';
import { Icon } from './Icon';
import { labels } from './model';
import { useWorkbench } from './workbench';

import { useNarrowWindow } from './ui';

type Suggestion = { label: string; prompt: string; prefix: string; icon: string; secondary?: boolean };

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
  suggestions?: Suggestion[];
}) {
  const hint = useId();
  const menu = useId();
  const compact = useNarrowWindow();
  const extra = compact ? suggestions?.filter((item) => item.secondary) : undefined;
  const field = useRef<HTMLTextAreaElement>(null);
  const applied = useRef<{ text: string; original: string } | null>(null);
  function renderSuggestion({ label, prompt, prefix, icon }: Suggestion) {
    return (
      <button
        key={label}
        type="button"
        onClick={(event) => {
          event.currentTarget.closest<HTMLElement>(':popover-open')?.hidePopover();
          // Swap untouched suggestions, but never discard user edits.
          const original = applied.current?.text === input ? applied.current.original : input;
          const text = original.trim()
            ? original.startsWith(prefix)
              ? original
              : prefix + original
            : prompt;
          applied.current = { text, original };
          setInput(text);
          field.current?.focus();
        }}
      >
        <Icon name={icon} />
        {label}
      </button>
    );
  }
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
          aria-describedby={hint}
          ref={field}
          value={input}
          onChange={(e) => {
            applied.current = null;
            setInput(e.target.value);
          }}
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
        <span id={hint} className="home-question-shortcut">
          <kbd>Shift</kbd> + <kbd>Enter</kbd> 换行
          {input.length >= 1800 &&
            (input.length > 2000 ? (
              <strong className="error" role="alert">
                超出 {input.length - 2000} 个字符，请分段发送
              </strong>
            ) : (
              ' · 还可输入 ' + (2000 - input.length) + ' 个字符'
            ))}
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
          {suggestions.filter((item) => !compact || !item.secondary).map(renderSuggestion)}
          {!!extra?.length && (
            <>
              <button type="button" popoverTarget={menu} className="chat-more">
                更多
                <Icon name="right" />
              </button>
              <div id={menu} className="chat-menu" popover="auto">
                {extra.map(renderSuggestion)}
              </div>
            </>
          )}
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
      <h2 className="sr-only" id="home-question-heading">
        {labels.ask}
      </h2>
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
