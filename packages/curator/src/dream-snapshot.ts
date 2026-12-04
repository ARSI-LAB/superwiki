import { posix } from 'node:path';
import { gitBytes, checkWikiPath, isMemberInbox, readGitBlobs } from '@superwiki/core';
import { digest } from './state.js';

export const formatPath = 'wiki/project/format.md';
export interface BlobEntry {
  path: string;
  mode: string;
  oid: string;
  size: number;
}
export interface Source {
  version: string;
  files: BlobEntry[];
}
export async function snapshot(dir: string, commit: string) {
  const entries = (await gitBytes(dir, ['ls-tree', '-rzl', commit, '--', 'wiki', 'curator/memory.md']))
    .toString()
    .split('\0')
    .filter(Boolean);
  const files = new Map<string, BlobEntry>(),
    keys = new Map<string, string>();
  for (const line of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]{40,64}) +(\d+)\t(.+)$/s.exec(line);
    if (!match) throw Error('Wiki 快照含非常规文件：' + line.slice(line.indexOf('\t') + 1));
    const path = match[4]!;
    checkWikiPath(path, keys);
    files.set(path, { path, mode: match[1]!, oid: match[2]!, size: Number(match[3]) });
  }
  if (!files.has(formatPath)) throw Error('团队 Wiki 缺少 ' + formatPath + '，请补充本库整理规范后重试。');
  const groups = new Map<string, BlobEntry[]>();
  for (const entry of files.values()) {
    if (!isMemberInbox(entry.path)) continue;
    const parts = entry.path.split('/');
    const bundle = parts.slice(0, 5).join('/') + '/SKILL.md';
    if (!files.has(bundle) && posix.basename(entry.path) === '.gitkeep') continue;
    const source = files.has(bundle) ? bundle : entry.path;
    const group = groups.get(source) ?? [];
    group.push(entry);
    groups.set(source, group);
  }
  const sources = new Map<string, Source>();
  for (const [path, group] of groups) sources.set(path, { files: group, version: digest(group) });
  return { files, sources };
}
export async function inlinePages(
  dir: string,
  files: Map<string, BlobEntry>,
  pending: string[],
  related: string[],
) {
  const selected: BlobEntry[] = [];
  let budget = 100_000;
  for (const path of new Set([
    formatPath,
    'wiki/index.md',
    'curator/memory.md',
    ...pending,
    ...related,
    ...files.keys(),
  ])) {
    const entry = files.get(path);
    if (!entry || !path.toLowerCase().endsWith('.md')) continue;
    if (path !== formatPath && (entry.size > budget || entry.size > 32000)) continue;
    selected.push(entry);
    budget -= entry.size;
  }
  const pages: Record<string, string> = Object.create(null);
  for await (const [entry, bytes] of readGitBlobs(dir, selected)) {
    try {
      pages[entry.path] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      if (entry.path === formatPath || pending.includes(entry.path))
        throw Error('待整理文件不是有效 UTF-8：' + entry.path);
    }
  }
  if (!pages[formatPath]?.trim()) throw Error('Wiki 格式文件为空：' + formatPath);
  return pages;
}
