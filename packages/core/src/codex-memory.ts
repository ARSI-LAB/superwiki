import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { validWikiSegment } from './wiki-format.js';

async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function readProjectMemory(project: string, signal?: AbortSignal) {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  const files = new Map<string, { name: string; body: string; updated: string }>();
  for (const version of ['memories_v2', 'memories']) {
    const root = join(home, version);
    if (!(await fileInfo(root))?.isDirectory()) continue;
    const summary = join(root, 'memory_summary.md');
    if ((await fileInfo(summary))?.isFile())
      files.set('summary', { name: 'memory_summary.md', body: await readFile(summary, 'utf8'), updated: '' });
    const dir = join(root, 'rollout_summaries');
    if ((await fileInfo(dir))?.isDirectory()) {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        signal?.throwIfAborted();
        if (!entry.isFile() || !entry.name.endsWith('.md') || !validWikiSegment(entry.name)) continue;
        const text = await readFile(join(dir, entry.name), 'utf8');
        const separator = /\r?\n\r?\n/.exec(text);
        if (!separator) continue;
        const header = text.slice(0, separator.index);
        const cwd = /^cwd: (.+)$/m.exec(header)?.[1];
        const id = /^thread_id: ([\w-]+)$/m.exec(header)?.[1];
        if (!id || !cwd || !isAbsolute(cwd) || relative(project, cwd) !== '') continue;
        const updated = /^updated_at: (.+)$/m.exec(header)?.[1] ?? '';
        const previous = files.get(id);
        if (previous && previous.updated >= updated) continue;
        const body =
          header
            .split(/\r?\n/)
            .filter((line) => /^(thread_id|updated_at): /.test(line))
            .join('\n') +
          '\n\n' +
          text.slice(separator.index + separator[0].length);
        files.set(id, { name: 'rollout_summaries/' + entry.name, body, updated });
      }
    }
    if (files.size) break;
  }
  return files;
}
