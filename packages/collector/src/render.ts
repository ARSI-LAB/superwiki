import { createHash } from 'node:crypto';
import { record, sessionEvents, type RecordValue, type SessionFile } from './sessions.js';
import { privateCall, safeValue } from './privacy.js';

const priorities = [
  'human user',
  'assistant final',
  'other agent',
  'assistant commentary',
  'harness context',
  'tool',
] as const;
type Tier = (typeof priorities)[number];
const omitted = '[... response items omitted ...]\n';
const recentBytes = 8 * 1024 * 1024;
const renderBytes = 723_520; // Effective input budget used in the stage-one replay.
const bytes = Buffer.byteLength;
function trimMiddle(text: string, limit: number) {
  const buf = Buffer.from(text);
  if (buf.length <= limit) return text;
  let left = Math.floor((limit - 80) / 2),
    right = buf.length - left;
  while ((buf[left] & 0xc0) === 0x80) left--;
  while ((buf[right] & 0xc0) === 0x80) right++;
  return (
    buf.toString('utf8', 0, left) + '…' + (right - left) + ' bytes truncated…' + buf.toString('utf8', right)
  );
}
function humanText(text: string) {
  return text
    .replace(/# AGENTS\.md instructions[^\n]*\s*<instructions>[\s\S]*?<\/instructions>/gi, '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/^\s*<skill>[\s\S]*?<\/skill>\s*$/i, '')
    .trim();
}
function message(p: RecordValue) {
  const role = p.role;
  if ((role !== 'user' && role !== 'assistant') || p.phase === 'analysis' || !Array.isArray(p.content))
    return;
  const content: { type: string; text: string }[] = [];
  for (const item of p.content) {
    const c = record(item);
    let text =
      typeof c.text === 'string'
        ? c.text
        : c.type === 'input_image' || c.type === 'input_audio'
          ? '[media omitted]'
          : '';
    if (role === 'user') text = humanText(text);
    if (text) content.push({ type: role === 'user' ? 'input_text' : 'output_text', text });
  }
  if (!content.length) return;
  const text = content.map((c) => c.text).join('\n');
  const kinds = record(p.internal_chat_message_metadata_passthrough).content_item_kinds;
  let tier: Tier =
    role === 'user' ? 'human user' : p.phase === 'commentary' ? 'assistant commentary' : 'assistant final';
  if (
    /^(?:<subagent_notification>|<inter_agent_communication>|Message Type:.*\nTask name:)/i.test(text) ||
    (Array.isArray(kinds) && kinds.some((k) => String(k).startsWith('multi_agent.')))
  )
    tier = 'other agent';
  else if (
    role === 'user' &&
    Array.isArray(kinds) &&
    kinds.length &&
    kinds.every((k) => !String(k).startsWith('user.'))
  )
    tier = 'harness context';
  return { tier, payload: { type: 'message', role, content }, identity: text };
}
interface Row {
  tier: Tier;
  text: string;
  size: number;
  pair?: string;
  fallback: boolean;
}

async function* safeRows(file: SessionFile, signal?: AbortSignal) {
  const blocked = new Set<string>(),
    questions = new Map<string, string>();
  let turn = '';
  for await (const event of sessionEvents(file, signal)) {
    const p = record(event.payload),
      kind = String(p.type ?? '');
    if (event.type === 'turn_context' || (event.type === 'event_msg' && kind === 'task_started')) {
      if (typeof p.turn_id === 'string') turn = p.turn_id;
      continue;
    }
    const fallback = event.type === 'event_msg';
    if (!fallback && event.type !== 'response_item') continue;
    let tier: Tier = 'tool',
      payload: unknown,
      pair: string | undefined;
    const call = typeof p.call_id === 'string' ? p.call_id : '';
    if ((kind === 'message' && !fallback) || (fallback && ['user_message', 'agent_message'].includes(kind))) {
      const m = message(
        fallback
          ? {
              role: kind === 'user_message' ? 'user' : 'assistant',
              phase: p.phase,
              content: [{ text: p.message }],
            }
          : p,
      );
      if (!m) continue;
      tier = m.tier;
      payload = m.payload;
      pair = 'msg:' + turn + ':' + tier + ':' + createHash('sha256').update(m.identity).digest('hex');
    } else if (!fallback && (kind === 'function_call' || kind === 'custom_tool_call')) {
      const args = p.arguments ?? p.input;
      if (call && privateCall(typeof args === 'string' ? args : (JSON.stringify(args) ?? '')))
        blocked.add(call);
      if (blocked.has(call)) continue;
      if (call && String(p.name).endsWith('request_user_input'))
        questions.set(call, JSON.stringify(safeValue(args)));
      payload = { type: kind, name: p.name, call_id: call, arguments: args };
    } else if (['function_call_output', 'custom_tool_call_output', 'exec_command_end'].includes(kind)) {
      if (call && privateCall(JSON.stringify(p.command ?? ''))) blocked.add(call);
      if (blocked.has(call)) continue;
      const output = p.output ?? p.aggregated_output ?? p.stdout ?? '';
      if (call) pair = 'output:' + call;
      const question = questions.get(call);
      if (question && /"answers"\s*:/.test(typeof output === 'string' ? output : JSON.stringify(output))) {
        tier = 'human user';
        payload = { question, reply: output };
        questions.delete(call);
      } else
        payload = {
          type: 'function_call_output',
          call_id: call,
          output,
          ...(p.exit_code !== undefined ? { exit_code: p.exit_code } : {}),
        };
    } else continue;
    // Keep an event's occurrence separate from its text: users may repeat a message on a later turn.
    const occurrence =
      event.ordinal ?? p.id ?? event.timestamp ?? (call || (turn && pair ? turn : undefined));
    const timestamp = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN;
    yield {
      tier,
      pair,
      occurrence: occurrence === undefined ? undefined : JSON.stringify([event.type, kind, occurrence]),
      fallback,
      timestamp: Number.isFinite(timestamp) ? timestamp : undefined,
      payload: JSON.stringify(safeValue(payload)),
    };
  }
}
export async function renderSession(file: SessionFile, signal?: AbortSignal) {
  // Keep digests for the whole logical conversation, but retain only a bounded window of text.
  const identities: { digest: string; pair?: string; fallback: boolean; timestamp?: number }[] = [];
  const canonical = new Map<string, number>();
  const occurrences = new Set<string>();
  const rows: (Row & { ordinal: number })[] = [];
  let used = 0,
    head = 0;
  for await (const row of safeRows(file, signal)) {
    const { tier, pair, fallback } = row;
    const digest = createHash('sha256').update(tier).update(row.payload).digest('hex');
    if (row.occurrence) {
      const identity = row.occurrence + ':' + digest;
      if (occurrences.has(identity)) continue;
      occurrences.add(identity);
    }
    const ordinal = identities.push({ digest, pair, fallback, timestamp: row.timestamp }) - 1;
    if (pair && !fallback) canonical.set(pair, (canonical.get(pair) ?? 0) + 1);
    const text = '[' + tier + ']\n' + trimMiddle(row.payload, tier === 'tool' && pair ? 7904 : 9904) + '\n';
    const size = bytes(text);
    rows.push({ tier, text, size, pair, fallback, ordinal });
    used += size;
    while (used > recentBytes && head < rows.length) used -= rows[head++].size;
    if (head > 512 && head * 2 > rows.length) {
      rows.splice(0, head);
      head = 0;
    }
  }
  const hash = createHash('sha256'),
    duplicates = new Set<number>(),
    seenOutputs = new Set<string>();
  let updatedAt: number | undefined;
  for (const [i, row] of identities.entries()) {
    const count = row.pair && row.fallback ? (canonical.get(row.pair) ?? 0) : 0;
    if (count) {
      canonical.set(row.pair!, count - 1);
      duplicates.add(i);
      continue;
    }
    if (row.pair?.startsWith('output:')) {
      const key = row.pair + row.digest;
      if (seenOutputs.has(key)) {
        duplicates.add(i);
        continue;
      }
      seenOutputs.add(key);
    }
    hash.update(row.digest);
    if (row.timestamp !== undefined && (updatedAt === undefined || row.timestamp > updatedAt))
      updatedAt = row.timestamp;
  }
  const unique = rows.slice(head).filter((r) => !duplicates.has(r.ordinal));
  let remaining = renderBytes - bytes(omitted);
  const selected = new Map<number, string>();
  function take(i: number, budget: number) {
    const item = trimMiddle(unique[i].text, budget);
    selected.set(i, item);
    remaining -= bytes(item) + bytes(omitted);
  }
  // Always leave room for the newest observations, even after a long sequence of user messages.
  let tail = Math.floor(renderBytes / 8);
  for (let i = unique.length - 1; i >= 0 && tail > 180; i--) {
    if (unique[i].tier !== 'tool') continue;
    take(i, tail - bytes(omitted));
    tail -= bytes(selected.get(i)!) + bytes(omitted);
  }
  for (const tier of priorities) {
    for (let i = unique.length - 1; i >= 0 && remaining > bytes(omitted) + 96; i--) {
      if (unique[i].tier === tier && !selected.has(i)) take(i, remaining - bytes(omitted));
    }
  }
  const chunks: string[] = [];
  for (let i = 0; i < unique.length; i++) {
    if (selected.has(i)) chunks.push(selected.get(i)!);
    else if (chunks.at(-1) !== omitted) chunks.push(omitted);
  }
  return { text: chunks.join(''), version: hash.digest('hex'), updatedAt };
}
