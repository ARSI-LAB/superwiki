import { join } from 'node:path';
import { git } from './adapters.js';
import { scratch } from './local.js';

export type TreeEdit =
  | { path: string; remove: true }
  | { path: string; mode: string; oid: string }
  | { path: string; mode: string; body: Buffer | string };

/** Build from an immutable base without borrowing the checkout's index or worktree. */
export function writeGitTree(dir: string, base: string, edits: TreeEdit[]) {
  return scratch(async (tmp) => {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') };
    await git(dir, ['read-tree', base], { env });
    const removals: string[] = [];
    const entries: string[] = [];
    for (const edit of edits) {
      if (edit.path.includes('\0')) throw Error('Git 路径不能包含空字符。');
      if ('remove' in edit) {
        removals.push(edit.path);
      } else {
        const oid =
          'oid' in edit ? edit.oid : await git(dir, ['hash-object', '-w', '--stdin'], { input: edit.body });
        entries.push(edit.mode + ' ' + oid + '\t' + edit.path);
      }
    }
    if (removals.length)
      await git(dir, ['update-index', '--force-remove', '-z', '--stdin'], {
        env,
        input: removals.join('\0') + '\0',
      });
    if (entries.length)
      await git(dir, ['update-index', '-z', '--index-info'], {
        env,
        input: entries.join('\0') + '\0',
      });
    return git(dir, ['write-tree'], { env });
  });
}
