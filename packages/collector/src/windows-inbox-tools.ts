import { lstat, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicWrite, openAgentTools, tool, validWikiSegment } from '@superwiki/core';
import { redact, redactExperienceText } from './privacy.js';

// The Windows shell sandbox requires reading the host root. Keep the signed-in CLI on
// Windows and expose just the files prepared for this Manager invocation over MCP.
export async function windowsInboxTools(work: string, operations: string[]) {
  const folders = ['raw-experiences', 'inbox', 'conflicts'];
  async function entries() {
    const files = ['experience_diff.md'];
    for (const folder of folders) {
      if (!(await lstat(join(work, folder))).isDirectory()) throw Error('无效的工作区目录。');
      for (const entry of await readdir(join(work, folder), { withFileTypes: true }))
        if (entry.isFile() && entry.name.endsWith('.md')) files.push(folder + '/' + entry.name);
    }
    return files;
  }
  async function resolveFile(path: string, writable = false) {
    if (path !== 'experience_diff.md' || writable) {
      const [folder, name, ...rest] = path.split('/');
      if (
        !folders.includes(folder) ||
        !name ||
        rest.length ||
        !validWikiSegment(name) ||
        name.startsWith('.') ||
        !name.endsWith('.md') ||
        (writable && (folder === 'raw-experiences' || redactExperienceText(name) !== name)) ||
        !(await lstat(join(work, folder))).isDirectory()
      )
        throw Error('路径超出本次工作区。');
    }
    const file = join(work, path);
    const stat = await lstat(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('只支持普通 Markdown 文件。');
    return file;
  }
  async function read(path: string) {
    return readFile(await resolveFile(path), 'utf8');
  }
  return openAgentTools({
    list_files: tool('列出本轮整合工作区的 Markdown 路径。', {}, async () => {
      const files = await entries();
      operations.push('list');
      return files;
    }),
    search_files: tool('按文本查找相关文件，返回相对路径。', { text: '要查找的文字' }, async ({ text }) => {
      const matches = [];
      for (const path of await entries()) if ((await read(path)).includes(text)) matches.push(path);
      operations.push('search');
      return matches;
    }),
    read_file: tool('读取一个 Markdown 文件。', { path: '相对路径' }, async ({ path }) => {
      const body = await read(path);
      operations.push('read ' + redact(path));
      return body;
    }),
    write_file: tool(
      '新增或修改 inbox/ 或 conflicts/ 下的 Markdown 文件。',
      { path: '相对路径', body: '完整 Markdown 正文' },
      async ({ path, body }) => {
        const safe = redactExperienceText(body);
        if (!safe.trim() || Buffer.byteLength(safe) > 240000) throw Error('正文为空或过长。');
        await atomicWrite(await resolveFile(path, true), safe);
        operations.push('write ' + redact(path));
        return path;
      },
      false,
    ),
    delete_file: tool(
      '撤回 inbox/ 或 conflicts/ 中的文件。',
      { path: '相对路径' },
      async ({ path }) => {
        await unlink(await resolveFile(path, true));
        operations.push('delete ' + redact(path));
        return path;
      },
      false,
    ),
  });
}
