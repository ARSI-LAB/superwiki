import { join } from 'node:path';
import { git, gitBytes } from './adapters.js';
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
    // A Git index automatically removes a file if an edit introduces a child at that path (and vice versa).
    // Validate the resulting index while it is still private to this operation.
    const requested = new Set(edits.map((edit) => edit.path));
    const changed = await gitBytes(
      dir,
      ['diff', '--cached', '--no-renames', '--name-only', '-z', base, '--'],
      {
        env,
      },
    );
    for (const file of changed.toString().split('\0')) {
      if (file && !requested.has(file)) throw Error('改动会覆盖其他文件：' + file);
    }
    return git(dir, ['write-tree'], { env });
  });
}

export function commitGitTree(
  dir: string,
  {
    tree,
    parent,
    title,
    login,
    previous,
  }: { tree: string; parent: string; title: string; login: string; previous?: string },
) {
  const email = login + '@users.noreply.github.com';
  return git(
    dir,
    [
      '-c',
      'commit.gpgSign=false',
      'commit-tree',
      tree,
      '-p',
      parent,
      ...(previous && previous !== parent ? ['-p', previous] : []),
    ],
    {
      input: title + '\n',
      env: {
        GIT_AUTHOR_NAME: login,
        GIT_COMMITTER_NAME: login,
        GIT_AUTHOR_EMAIL: email,
        GIT_COMMITTER_EMAIL: email,
      },
    },
  );
}
