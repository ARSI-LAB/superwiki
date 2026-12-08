import { useRef, useState } from 'react';
import type { ChatResult } from '../shared';
import { api, errorText } from './model';

interface Turn {
  id: string;
  question: string;
  result?: ChatResult;
  error?: string;
}

function agentContext(result: ChatResult | undefined, published: Record<string, string>) {
  if (!result) return '';
  return [
    result.answer,
    ...(result.sources.length ? result.sources : result.checked).map((s) => s.title + ' ' + s.url),
    ...result.proposals.map((p) => JSON.stringify({ ...p, submittedUrl: published[p.token] })),
    ...result.operations.map((op) => JSON.stringify(op)),
  ]
    .filter(Boolean)
    .join('\n');
}

export function useChatSession(projectKey: string) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, updateDraft] = useState(() => localStorage.getItem(projectKey) ?? '');
  function setDraft(text: string) {
    updateDraft(text);
    if (text) localStorage.setItem(projectKey, text);
    else localStorage.removeItem(projectKey);
  }
  const [previous, setPrevious] = useState<{ turns: Turn[]; published: Record<string, string> }>();
  const [published, setPublished] = useState<Record<string, string>>({});
  const readingPosition = useRef({ turnId: '', top: 0 });
  const inFlight = useRef(false);
  const last = turns.at(-1);
  const pending = !!last && !last.result && !last.error;

  async function request(earlier: Turn[], turn: Turn) {
    if (inFlight.current) return;
    inFlight.current = true;
    setTurns([...earlier, turn]);
    try {
      const context = earlier.map(({ question, result }) => ({
        question,
        answer: agentContext(result, published),
      }));
      const result = await api.agentTurn(turn.id, turn.question, context);
      setTurns([...earlier, { ...turn, result }]);
    } catch (error) {
      setTurns([...earlier, { ...turn, error: errorText(error) || '请稍后重试。' }]);
    } finally {
      inFlight.current = false;
    }
  }

  return {
    turns,
    pending,
    draft,
    setDraft,
    readingPosition,
    published,
    recordPublication(token: string, url: string) {
      setPublished((previous) => ({ ...previous, [token]: url }));
    },
    send(question: string) {
      void request(turns, { id: crypto.randomUUID(), question });
    },
    retry() {
      if (last?.error) void request(turns.slice(0, -1), { id: last.id, question: last.question });
    },
    canRestore: !!previous && !turns.length,
    restore() {
      if (!previous || turns.length) return;
      setTurns(previous.turns);
      setPublished(previous.published);
      setPrevious(undefined);
    },
    startNew() {
      if (inFlight.current) return;
      setPrevious({ turns, published });
      setTurns([]);
      // Keep unsent text when starting a fresh conversation.
      setPublished({});
      readingPosition.current = { turnId: '', top: 0 };
    },
  };
}
