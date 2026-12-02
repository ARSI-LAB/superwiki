import { git, gitBytes } from './adapters.js';
import { isMemberInbox, validWikiSegment } from './wiki-format.js';

export async function checkWikiFormat(checkout: string, ref: string) {
  let version;
  try {
    const item = await git(checkout, ['ls-tree', ref, '--', 'superwiki.json']);
    if (!/^100644 blob /.test(item)) throw new Error();
    version = JSON.parse(await git(checkout, ['show', ref + ':superwiki.json'])).formatVersion;
  } catch {
    throw new Error('Wiki 缺少可读的 superwiki.json，需要 formatVersion 1。');
  }
  if (version !== 1)
    throw new Error('此 Wiki 的 formatVersion 为 ' + String(version) + '，当前客户端仅支持版本 1。');
}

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

export async function readWikiTree(checkout: string, commit: string) {
  const files = new Map<string, WikiBlob>();
  const entries = (await gitBytes(checkout, ['ls-tree', '-rzl', commit, '--', 'wiki']))
    .toString()
    .split('\0')
    .filter(Boolean);
  const keys = new Map<string, string>();
  for (const entry of entries) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (isMemberInbox(path) && !path.toLowerCase().endsWith('.md')) continue;
    const match = /^100(?:644|755) blob ([a-f0-9]{40,64}) +(\d+)\t(wiki\/.+)$/s.exec(entry);
    if (!match) throw new InvalidWikiTree('正式知识只支持普通文件。');
    const name = match[3]!;
    checkWikiPath(name, keys);
    files.set(name, { oid: match[1]!, size: Number(match[2]), executable: entry.startsWith('100755 ') });
  }
  if (!files.has('wiki/index.md')) throw new InvalidWikiTree('知识库缺少 wiki/index.md。');
  return files;
}

// A published revision must be readable by the same client that installs its snapshot.
export async function readSnapshotTree(checkout: string, ref: string) {
  await checkWikiFormat(checkout, ref);
  return readWikiTree(checkout, ref);
}
