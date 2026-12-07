import { git, gitBytes } from './adapters.js';
import { isMemberInbox, markdownTitle, projectId, validWikiSegment } from './wiki-format.js';

export interface WikiBlob {
  oid: string;
  size: number;
  executable: boolean;
}

export class InvalidWikiTree extends Error {}

export function checkWikiPath(name: string, keys: Map<string, string>) {
  const parts = name.split('/');
  for (let i = 0; i < parts.length; i++) {
    const segment = parts[i]!;
    if (!validWikiSegment(segment)) throw new InvalidWikiTree('知识库含无效路径：' + name);
    const prefix = parts.slice(0, i + 1).join('/');
    const key = prefix.normalize('NFC').toLowerCase();
    if (keys.has(key) && keys.get(key) !== prefix)
      throw new InvalidWikiTree(
        '知识库路径存在大小写或 Unicode 规范化冲突：' + keys.get(key) + ' / ' + prefix,
      );
    keys.set(key, prefix);
  }
}

export async function wikiProjectsAt(checkout: string, commit: string) {
  const root = (await git(checkout, ['ls-tree', '-z', commit])).split('\0');
  const format = root.find((row) => row.slice(row.indexOf('\t') + 1) === 'format.md');
  if (!format) throw new InvalidWikiTree('知识库缺少根目录 format.md。');
  if (!/^100(?:644|755) blob /.test(format))
    throw new InvalidWikiTree('根目录的 format.md 必须是普通文件，请先处理这个同名路径。');
  const candidates = root
    .filter((row) => row.startsWith('040000 tree '))
    .map((row) => row.split('\t')[1]!)
    .filter((id) => /^[a-z0-9][a-z0-9_-]*$/.test(id) && id !== 'templates');
  const projects = await Promise.all(
    candidates.map(async (id) => {
      const marker = await git(checkout, ['ls-tree', commit, '--', id + '/PROJECT.md']);
      if (!/^100(?:644|755) blob /.test(marker)) return;
      try {
        projectId(id);
      } catch {
        throw new InvalidWikiTree('项目目录名称不符合标识规则，请先重命名：' + id);
      }
      const title = markdownTitle(await git(checkout, ['show', commit + ':' + id + '/PROJECT.md']), id);
      return { id, title };
    }),
  );
  return projects.filter((p) => p !== undefined);
}

export async function readWikiTree(checkout: string, commit: string, id: string) {
  const files = new Map<string, WikiBlob>();
  const entries = (await gitBytes(checkout, ['ls-tree', '-rzl', commit, '--', projectId(id), 'format.md']))
    .toString()
    .split('\0')
    .filter(Boolean);
  const keys = new Map<string, string>();
  for (const entry of entries) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (path.startsWith(id + '/curator/')) continue;
    if (isMemberInbox(path) && !path.toLowerCase().endsWith('.md')) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40,64}) +(\d+)\t(.+)$/s.exec(entry);
    if (!match) throw new InvalidWikiTree('正式知识只支持普通文件。');
    const name = match[3]!;
    checkWikiPath(name, keys);
    files.set(name, { oid: match[1]!, size: Number(match[2]), executable: entry.startsWith('100755 ') });
  }
  if (!files.has('format.md')) throw new InvalidWikiTree('知识库缺少 format.md。');
  if (!files.has(id + '/PROJECT.md')) throw new InvalidWikiTree('找不到项目 ' + id + ' 的 PROJECT.md。');
  return files;
}
