import { lstat, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { currentLogin, defaultHead, git, github } from './adapters.js';
import { isMemorySubmission, submissionBranch } from './github-items.js';
import { readGitBlobs } from './git-blobs.js';
import { commitGitTree, writeGitTree } from './git-tree.js';
import { mirror } from './knowledge.js';
import { binding, local, locked } from './local.js';
import { memberInbox, validWikiSegment } from './wiki-format.js';
import { publishWikiRevision } from './wiki-publish.js';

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

export async function syncCodexMemory(projectDir: string, signal?: AbortSignal) {
  const project = await binding(projectDir);
  const files = await readProjectMemory(project.projectDir, signal);
  if (!files.size) return '没有可同步的个人记忆';
  const login = await currentLogin(signal);
  if (project.memberLogin?.toLowerCase() !== login.toLowerCase()) throw Error('当前账号与项目成员不一致。');
  return locked(await local(project, 'state/sync.lock'), async () => {
    const dir = await mirror(project);
    const branch = await defaultHead(dir);
    const ref = 'refs/heads/' + branch;
    await git(dir, ['fetch', '--no-tags', 'origin', ref], { signal });
    const base = await git(dir, ['rev-parse', 'FETCH_HEAD']);
    const pending: { headRefName: string; isCrossRepository: boolean; url: string }[] = JSON.parse(
      await github(
        project.repo,
        [
          'pr',
          'list',
          '--state',
          'open',
          '--author',
          login,
          '--base',
          branch,
          '--label',
          'superwiki-submission',
          '--limit',
          '1000',
          '--json',
          'headRefName,isCrossRepository,url',
        ],
        { signal },
      ),
    );
    const open = pending.find((pr) => {
      const source = submissionBranch(pr.headRefName);
      return (
        !pr.isCrossRepository &&
        source?.login.toLowerCase() === login.toLowerCase() &&
        isMemorySubmission(source.id)
      );
    });
    let parent = base;
    const pendingRef = open && 'refs/heads/' + open.headRefName;
    if (pendingRef) {
      await git(dir, ['fetch', '--no-tags', 'origin', pendingRef], { signal });
      parent = await git(dir, ['rev-parse', 'FETCH_HEAD']);
    }
    const root = memberInbox(login) + '/memory/';
    // Codex may rename a summary after the same chat resumes. Keep its first shared path.
    const entries = (await git(dir, ['ls-tree', '-rzl', parent, '--', root + 'rollout_summaries']))
      .split('\0')
      .flatMap((line) => {
        const m = /^100644 blob ([a-f0-9]+) +(\d+)\t(.+)$/s.exec(line);
        return m ? [{ oid: m[1], size: Number(m[2]), path: m[3] }] : [];
      });
    const paths = new Map<string, string>();
    for await (const [entry, blob] of readGitBlobs(dir, entries)) {
      const id = /^thread_id: ([\w-]+)\r?\n/.exec(blob.toString('utf8', 0, 160))?.[1];
      if (id) paths.set(id, entry.path);
    }
    const edits = Array.from(files, ([id, item]) => ({
      path: paths.get(id) ?? root + item.name,
      mode: '100644',
      body: item.body,
    }));
    const tree = await writeGitTree(dir, parent, edits);
    if (tree === (await git(dir, ['rev-parse', parent + '^{tree}'])))
      return open ? '等待记忆 PR 归档：' + open.url : '个人记忆已同步';
    if (pendingRef && open) {
      const commit = await commitGitTree(dir, { tree, parent, title: '更新待归档的个人记忆', login });
      await git(
        dir,
        ['push', '--force-with-lease=' + pendingRef + ':' + parent, 'origin', commit + ':' + pendingRef],
        { signal },
      );
      return '已更新记忆同步 PR：' + open.url;
    }
    signal?.throwIfAborted();
    const result = await publishWikiRevision(
      dir,
      { repo: project.repo, id: 'memory-' + base.slice(0, 12), base, tree },
      {
        login,
        target: project.repo,
        title: '同步 ' + login + ' 的个人记忆',
        description: '同步个人记忆总览和本项目的会话摘要。',
        submission: true,
      },
    );
    return '已提交记忆同步 PR：' + result.url;
  });
}
