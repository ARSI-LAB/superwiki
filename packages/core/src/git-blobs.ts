import { gitBytes } from './adapters.js';

interface Blob {
  oid: string;
  size: number;
}
export const batchLimit = 4 * 1024 * 1024;

/** Keep small objects in bounded batches and retain the transport's full limit for a single large blob. */
export async function* readGitBlobs<T extends Blob>(dir: string, entries: T[]): AsyncGenerator<[T, Buffer]> {
  let start = 0;
  while (start < entries.length) {
    const first = entries[start]!;
    if (first.size >= batchLimit) {
      yield [first, await gitBytes(dir, ['cat-file', 'blob', first.oid])];
      start++;
      continue;
    }
    let end = start;
    let bytes = 0;
    while (end < entries.length) {
      const next = entries[end]!;
      const cost = next.size + next.oid.length + 32;
      if (end > start && bytes + cost > batchLimit) break;
      end++;
      bytes += cost;
    }
    const group = entries.slice(start, end);
    const batch = await gitBytes(dir, ['cat-file', '--batch'], {
      input: group.map((entry) => entry.oid).join('\n') + '\n',
    });
    let offset = 0;
    for (const entry of group) {
      const eol = batch.indexOf(10, offset);
      const tail = eol + 1 + entry.size;
      if (
        eol < 0 ||
        batch.subarray(offset, eol).toString() !== entry.oid + ' blob ' + entry.size ||
        batch[tail] !== 10
      )
        throw Error('Git 批量读取结果与知识快照不符。');
      yield [entry, batch.subarray(eol + 1, tail)];
      offset = tail + 1;
    }
    start = end;
  }
}
