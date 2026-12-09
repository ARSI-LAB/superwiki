import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { assetsRoot, experienceDigest } from '@superwiki/core';
import { collectorProvider } from './provider.js';
import { accountExtract } from './account.js';
import { maskedSecret, redactExperienceText } from './privacy.js';
import { record, type SessionFile, type RecordValue } from './sessions.js';

export interface Experience {
  summary: string;
  slug: string;
}
export function chunks(text: string) {
  const data = Buffer.from(text),
    messages = [];
  for (let start = 0; start < data.length;) {
    let end = Math.min(data.length, start + 8900);
    while (end < data.length && (data[end] & 0xc0) === 0x80) end--;
    messages.push({
      type: 'message',
      role: 'user',
      content: [{ type: 'input_text', text: data.toString('utf8', start, end) }],
    });
    start = end;
  }
  return messages;
}
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['experiences'],
  properties: {
    experiences: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['slug', 'summary'],
        properties: { slug: { type: 'string' }, summary: { type: 'string' } },
      },
    },
  },
};

function outputText(result: RecordValue) {
  if (result.status !== 'completed') throw Error('模型请求未完整结束，请重试。');
  if (typeof result.output_text === 'string') return result.output_text;
  return (Array.isArray(result.output) ? result.output : [])
    .filter((m) => m?.type === 'message')
    .flatMap((m) =>
      Array.isArray(m.content)
        ? m.content
            .filter((c: RecordValue) => c.type === 'output_text' && typeof c.text === 'string')
            .map((c: RecordValue) => c.text)
        : [],
    )
    .join('');
}
async function responseText(res: Response) {
  if (!res.headers.get('content-type')?.includes('text/event-stream'))
    return outputText(record(await res.json()));
  if (!res.body) throw Error('模型服务没有返回内容。');
  const decoder = new TextDecoder(),
    reader = res.body.getReader();
  let buffer = '',
    deltas = '',
    done = '',
    terminal: RecordValue | undefined;
  function consume(line: string) {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    const event = record(JSON.parse(data));
    if (event.type === 'response.output_text.delta' && typeof event.delta === 'string') deltas += event.delta;
    if (event.type === 'response.output_text.done' && typeof event.text === 'string') done += event.text;
    if (event.type === 'response.completed') terminal = record(event.response);
    if (['error', 'response.failed', 'response.incomplete'].includes(String(event.type)))
      throw Error('模型服务返回未完成的响应。');
  }
  try {
    for (;;) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        consume(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
      }
      if (chunk.done) break;
    }
    consume(buffer);
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (!terminal) throw Error('模型响应中断，请重试。');
  return outputText(terminal) || done || deltas;
}

async function requestStructured(
  provider: Awaited<ReturnType<typeof collectorProvider>>,
  instructions: string,
  input: ReturnType<typeof chunks>,
  name: string,
  format: RecordValue,
  signal?: AbortSignal,
) {
  if (provider.mode === 'codex') {
    const text = input.map((message) => message.content[0]!.text).join('');
    return record(await accountExtract(instructions, text, format, provider.model, signal));
  }
  const { url, model, key } = provider;
  url.pathname = url.pathname.replace(/\/+$/, '') + '/responses';
  const body = {
    model,
    instructions,
    input,
    tools: [],
    parallel_tool_calls: false,
    reasoning: { effort: 'low' },
    text: { format: { type: 'json_schema', name, strict: true, schema: format } },
    stream: true,
    store: false,
  };
  const timeout = AbortSignal.timeout(8 * 60_000);
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw Error('经验提取服务返回 HTTP ' + res.status + '，本次未完成。');
  }

  try {
    return record(JSON.parse(await responseText(res)));
  } catch (cause) {
    throw Error('模型响应无效或不完整，请重试。', { cause });
  }
}

export async function extract(
  file: SessionFile,
  rendered: string,
  signal?: AbortSignal,
  topics: { slug: string; title: string }[] = [],
): Promise<Experience[]> {
  const assets = join(assetsRoot(), 'collector');
  const [system, template] = await Promise.all(
    ['stage_one_system_v2.md', 'stage_one_input_v2.md'].map((f) => readFile(join(assets, f), 'utf8')),
  );
  const provider = await collectorProvider();
  const key = provider.mode === 'api' ? provider.key : '';
  const fields: Record<string, string> = {
    rollout_path: 'codex/' + file.meta.threadId + '.jsonl',
    rollout_cwd: redactExperienceText(basename(file.meta.cwd.replace(/\\/g, '/'))),
    rollout_git_branch: redactExperienceText(file.meta.branch),
    rollout_contents: redactExperienceText(rendered, key),
    existing_topics: JSON.stringify(
      topics.map(({ slug, title }) => ({
        slug: redactExperienceText(slug),
        title: redactExperienceText(title),
      })),
    ),
  };
  let input = template
    .replaceAll('\r\n', '\n')
    .replace(/{{\s*(\w+)\s*}}/g, (_, name: string) => fields[name]);
  if (key) {
    for (const form of new Set([key, JSON.stringify(key).slice(1, -1)]))
      input = input.replaceAll(form, () => maskedSecret);
  }
  const value = await requestStructured(
    provider,
    system.replaceAll('\r\n', '\n').trimEnd(),
    chunks(input),
    'codex_output_schema',
    schema,
    signal,
  );
  if (Object.keys(value).length !== 1 || !Array.isArray(value.experiences))
    throw Error('模型返回的经验列表不符合格式，请重试。');
  const slugs = new Set<string>();
  const candidates = value.experiences.map((item: unknown) => {
    const entry = record(item);
    const { summary, slug } = entry;
    if (Object.keys(entry).length !== 2 || typeof summary !== 'string' || typeof slug !== 'string')
      throw Error('模型返回的经验正文或短名不符合格式，请重试。');
    const safeSummary = redactExperienceText(summary, key).trim();
    const safeSlug = redactExperienceText(slug, key) === slug ? slug : '';
    if (
      !/^# [^\r\n]+\r?\n\s*\S/.test(safeSummary) ||
      (safeSlug &&
        (safeSlug.length > 96 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(safeSlug) || slugs.has(safeSlug))) ||
      !slug
    )
      throw Error('模型返回的经验正文或短名不符合格式，请重试。');
    if (safeSlug) slugs.add(safeSlug);
    return { summary: safeSummary, slug: safeSlug };
  });
  for (const candidate of candidates) {
    if (candidate.slug) continue;
    const base = 'experience-' + experienceDigest(candidate.summary).slice(0, 16);
    let slug = base;
    for (let suffix = 2; slugs.has(slug); suffix++) slug = base + '-' + suffix;
    candidate.slug = slug;
    slugs.add(slug);
  }
  return candidates;
}
