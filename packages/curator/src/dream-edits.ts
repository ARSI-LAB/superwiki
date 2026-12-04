import { posix } from 'node:path';
import MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';
import { isMemberInbox, validWikiSegment, gitBytes, type TreeEdit } from '@superwiki/core';
import { formatPath, type BlobEntry, type Source } from './dream-snapshot.js';

const markdown = new MarkdownIt();
function links(body: string) {
  const result = new Set<string>();
  function visit(tokens: Token[]) {
    for (const token of tokens) {
      const url = token.attrGet(token.type === 'image' ? 'src' : 'href');
      if (url) result.add(url);
      if (token.children) visit(token.children);
    }
  }
  visit(markdown.parse(body, {}));
  return result;
}

export interface Outcome {
  source: string;
  status: 'stored' | 'covered' | 'skipped' | 'waiting';
  pages: string[];
  reason: string;
}
export interface Decision {
  summary: string;
  edits: { path: string; body: string }[];
  moves?: { from: string; to: string }[];
  bundles: { source: string; target: string }[];
  questions: { title: string; body: string; sources: string[] }[];
  outcomes: Outcome[];
}
export type Reads = Map<string, [number, number][]>;
function writable(path: string) {
  return (
    typeof path === 'string' &&
    path.startsWith('wiki/') &&
    path.split('/').every(validWikiSegment) &&
    !isMemberInbox(path) &&
    path.toLowerCase() !== formatPath
  );
}
function rangesCover(ranges: [number, number][], start: number, end: number) {
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    if (a > start) break;
    start = Math.max(start, b);
    if (start >= end) return true;
  }
  return false;
}
export async function dreamEdits(
  decision: Decision,
  ctx: {
    dir: string;
    files: Map<string, BlobEntry>;
    sources: Map<string, Source>;
    formatChanged: boolean;
    pending: string[];
    pages: Record<string, string>;
    reads: Reads;
    sourceURL: string;
    discussions: { url: string }[];
  },
) {
  if (
    !Array.isArray(decision.outcomes) ||
    !Array.isArray(decision.edits) ||
    !Array.isArray(decision.bundles) ||
    !Array.isArray(decision.questions) ||
    typeof decision.summary !== 'string'
  )
    throw Error('Dreaming 返回结果无效。');
  const edits: TreeEdit[] = [];
  const targets = new Set<string>();
  const moved = new Set<string>();
  for (const { from, to } of decision.moves ?? []) {
    const entry = ctx.files.get(from);
    if (
      !ctx.formatChanged ||
      !entry ||
      !writable(from) ||
      !writable(to) ||
      from.endsWith('/index.md') ||
      ctx.files.has(to) ||
      targets.has(to) ||
      moved.has(from)
    )
      throw Error('无效的格式迁移：' + from + ' → ' + to);
    moved.add(from);
    targets.add(to);
    edits.push({ path: from, remove: true }, { path: to, mode: entry.mode, oid: entry.oid });
  }
  for (const { source, target } of decision.bundles) {
    const group = ctx.sources.get(source);
    if (
      !group ||
      !ctx.pending.includes(source) ||
      !source.endsWith('/SKILL.md') ||
      !writable(target) ||
      !target.startsWith('wiki/repos/')
    )
      throw Error('无效的 Skill 收录路径：' + target);
    const prefix = posix.dirname(source) + '/';
    for (const entry of group.files) {
      const path = target + '/' + entry.path.slice(prefix.length);
      const old = ctx.files.get(path);
      if (!writable(path) || targets.has(path) || (old && (old.oid !== entry.oid || old.mode !== entry.mode)))
        throw Error('Skill 文件冲突，请保留人工修改并求证：' + path);
      edits.push({ path, mode: entry.mode, oid: entry.oid });
      targets.add(path);
    }
  }
  const texts = new Map<string, string>();
  for (const { path, body } of decision.edits) {
    if (
      !writable(path) ||
      !path.endsWith('.md') ||
      texts.has(path) ||
      moved.has(path) ||
      typeof body !== 'string' ||
      !body.trim()
    )
      throw Error('Dreaming 修改超出可编辑的正式 Markdown 范围：' + path);
    const existing = ctx.files.get(path);
    if (existing && !Object.hasOwn(ctx.pages, path)) {
      const previous = (await gitBytes(ctx.dir, ['cat-file', 'blob', existing.oid])).toString();
      if (!rangesCover(ctx.reads.get(path) ?? [], 0, previous.length)) throw Error('请先读完整旧页：' + path);
    }
    texts.set(path, body);
    targets.add(path);
    const copied = edits.findIndex((e) => e.path === path);
    if (copied >= 0) edits.splice(copied, 1);
    edits.push({ path, mode: existing?.mode ?? '100644', body });
  }
  const toCheck = new Map(texts);
  for (const e of edits) {
    if ('oid' in e && e.path.endsWith('.md'))
      toCheck.set(e.path, (await gitBytes(ctx.dir, ['cat-file', 'blob', e.oid])).toString());
  }
  if (moved.size) {
    for (const [path, entry] of ctx.files) {
      if (!path.endsWith('.md') || !writable(path) || moved.has(path) || toCheck.has(path)) continue;
      const body = ctx.pages[path] ?? (await gitBytes(ctx.dir, ['cat-file', 'blob', entry.oid])).toString();
      if (
        [...links(body)].some((url) =>
          moved.has(posix.join(posix.dirname(path), decodeURIComponent(url.split('#')[0]!))),
        )
      )
        throw Error('迁移遗漏了引用旧路径的页面：' + path);
    }
  }
  const pageLinks = new Map<string, Set<string>>();
  for (const [path, body] of toCheck) {
    const previous = ctx.files.get(path);
    const oldBody = previous
      ? (ctx.pages[path] ?? (await gitBytes(ctx.dir, ['cat-file', 'blob', previous.oid])).toString())
      : '';
    const oldLinks = links(oldBody);
    const references = links(body);
    pageLinks.set(path, references);
    for (const raw of references) {
      if (oldLinks.has(raw) && !moved.size) continue;
      if (
        raw.startsWith(ctx.sourceURL.slice(0, ctx.sourceURL.lastIndexOf('/blob/') + 6)) &&
        !raw.startsWith(ctx.sourceURL)
      ) {
        // Old citations may move between pages. Verify that the revision and blob really exist in this repository.
        const parts = /^([a-f0-9]{40}|[a-f0-9]{64})\/(wiki\/[^#?]+)(?:#(L[1-9]\d*(?:-L[1-9]\d*)?))?$/.exec(
          raw.split('/blob/')[1] ?? '',
        );
        if (!parts) throw Error('来源须指向固定 Git 版本：' + raw);
        const value = (
          await gitBytes(ctx.dir, ['show', parts[1] + ':' + decodeURIComponent(parts[2]!)])
        ).toString();
        const [start, end] = parts[3]?.slice(1).split('-L').map(Number) ?? [];
        if (start && ((end ?? start) > value.split('\n').length || (end ?? start) < start))
          throw Error('历史来源行段越界：' + raw);
        continue;
      }
      if (raw.startsWith(ctx.sourceURL)) {
        const [encoded, anchor] = raw.slice(ctx.sourceURL.length).split('#');
        const source = decodeURIComponent(encoded!);
        const blob = ctx.files.get(source);
        if (!blob) throw Error('来源不存在：' + raw);
        if (anchor) {
          const lines = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor);
          if (!lines) throw Error('来源行段无效：' + raw);
          const value =
            ctx.pages[source] ?? (await gitBytes(ctx.dir, ['cat-file', 'blob', blob.oid])).toString();
          const rows = value.split('\n'),
            start = Number(lines[1]),
            end = Number(lines[2] ?? lines[1]);
          if (start > end || end > rows.length) throw Error('来源行段越界：' + raw);
          const offset = rows.slice(0, start - 1).reduce((sum, row) => sum + row.length + 1, 0);
          if (
            !Object.hasOwn(ctx.pages, source) &&
            !rangesCover(
              ctx.reads.get(source) ?? [],
              offset,
              offset + rows.slice(start - 1, end).join('\n').length,
            )
          )
            throw Error('请先查阅引用的来源：' + raw);
        }
      } else if (!/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(raw)) {
        const name = decodeURIComponent(raw.split('#')[0]!);
        const target = posix.normalize(posix.join(posix.dirname(path), name));
        if (name && (moved.has(target) || (!ctx.files.has(target) && !targets.has(target))))
          throw Error('站内链接目标不存在：' + path + ' → ' + raw);
      }
    }
  }
  for (const question of decision.questions) {
    if (!Array.isArray(question.sources) || question.sources.some((p) => !ctx.pending.includes(p)))
      throw Error('求证来源超出本批范围。');
  }
  const accounted = new Set<string>();
  for (const row of decision.outcomes) {
    if (
      !ctx.pending.includes(row.source) ||
      accounted.has(row.source) ||
      !['stored', 'covered', 'skipped', 'waiting'].includes(row.status) ||
      !row.reason?.trim() ||
      !Array.isArray(row.pages)
    )
      throw Error('来源处理结果无效：' + row.source);
    const input = ctx.sources.get(row.source)?.files.find((f) => f.path === row.source);
    if (input && row.source.endsWith('.md') && !Object.hasOwn(ctx.pages, row.source)) {
      const content = (await gitBytes(ctx.dir, ['cat-file', 'blob', input.oid])).toString();
      if (!rangesCover(ctx.reads.get(row.source) ?? [], 0, content.length))
        throw Error('来源尚未读完：' + row.source);
    }
    if (['stored', 'covered'].includes(row.status) && !row.pages.length)
      throw Error('缺少收录目标：' + row.source);
    if (row.pages.some((p) => moved.has(p) || !writable(p) || (!targets.has(p) && !ctx.files.has(p))))
      throw Error('收录目标不存在：' + row.pages.join(', ') + '（来源 ' + row.source + '）');
    if (input && row.status === 'stored' && !decision.bundles.some((b) => b.source === row.source)) {
      const fixedPath = '/' + row.source.split('/').map(encodeURIComponent).join('/');
      const repoPrefix = ctx.sourceURL.split('/blob/')[0] + '/blob/';
      const cited = row.pages.some((p) =>
        [...(pageLinks.get(p) ?? [])].some(
          (url) =>
            (url.startsWith(repoPrefix) && url.split('#')[0]?.endsWith(fixedPath)) ||
            ctx.discussions.some((d) => url.split('#')[0] === d.url),
        ),
      );
      if (!cited) throw Error('收录页面缺少对应的固定来源链接：' + row.source);
    }
    if (
      row.status === 'waiting' &&
      !decision.questions.some((q) => q.sources?.includes(row.source)) &&
      !ctx.discussions.some((d) => row.reason.includes(d.url))
    )
      throw Error('待求证来源缺少关联问题：' + row.source);
    accounted.add(row.source);
  }
  if (accounted.size !== ctx.pending.length) throw Error('本批仍有来源缺少处理结果。');
  return edits;
}
