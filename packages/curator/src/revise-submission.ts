import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  commitGitTree,
  git,
  github,
  handoffWork,
  memberDirectory,
  readWikiTree,
  readWork,
  repoURL,
  workRoute,
  workChanged,
  WorkChangedError,
  writeGitTree,
  type Project,
  type TreeEdit,
} from '@superwiki/core';

// Only edit existing Markdown in the author's own submission. No checkout of untrusted files.
export async function reviseSubmission(
  project: Project,
  number: number,
  login: string,
  revision: { head: string; branch: string; author?: string; own: boolean; base: string },
  raw: string,
  verify: (contents: string[]) => Promise<void>,
  signal: AbortSignal,
) {
  const { repo, projectId } = project;
  const { branch, head, base } = revision;
  if (
    !revision.own ||
    revision.author?.toLowerCase() !== login ||
    !branch.toLowerCase().startsWith('submissions/' + login + '/' + projectId.toLowerCase() + '/') ||
    !/^[a-f0-9]{40,64}$/.test(head) ||
    base === branch
  )
    throw Error('只能修订本人在当前项目的投稿分支。');
  const changes = JSON.parse(raw);
  if (!Array.isArray(changes) || !changes.length || raw.length > 300000) throw Error('修改内容无效。');
  const dir = await mkdtemp(join(tmpdir(), 'superwiki-revise-'));
  try {
    const url = repoURL(repo) + '.git';
    const ref = 'refs/heads/' + branch;
    await git(dir, ['init', '--quiet', '--template=']);
    await git(dir, ['check-ref-format', ref]);
    await git(dir, ['check-ref-format', 'refs/heads/' + base]);
    await git(
      dir,
      [
        'fetch',
        '--quiet',
        '--no-tags',
        '--',
        url,
        'refs/heads/' + base + ':refs/check/base',
        ref + ':refs/check/head',
      ],
      { signal },
    );
    if ((await git(dir, ['rev-parse', 'refs/check/head'])) !== head) throw Error('投稿版本已变化。');
    const parent = await git(dir, ['merge-base', 'refs/check/base', head]);
    const files = (await git(dir, ['diff', '--no-renames', '--name-only', '-z', parent, head, '--']))
      .split('\0')
      .filter(Boolean);
    const prefix = memberDirectory(projectId, login) + '/';
    if (!files.length || files.some((path) => !path.startsWith(prefix)))
      throw Error('投稿含本人目录之外的改动。');
    const original = await readWikiTree(dir, head, projectId);
    const edits: (Extract<TreeEdit, { body: unknown }> & { body: string })[] = [];
    for (const entry of changes) {
      const path = entry?.path,
        body = entry?.body;
      if (
        typeof path !== 'string' ||
        !files.includes(path) ||
        !path.endsWith('.md') ||
        !original.has(path) ||
        original.get(path)?.executable ||
        edits.some((e) => e.path === path) ||
        typeof body !== 'string' ||
        !body.trim() ||
        body.includes('\0')
      )
        throw Error('仅可修订该投稿中已有的本人 Markdown。');
      edits.push({ path, body, mode: '100644' });
    }
    const tree = await writeGitTree(dir, head, edits);
    if (tree === (await git(dir, ['rev-parse', head + '^{tree}']))) throw Error('没有实际修改。');
    await readWikiTree(dir, tree, projectId);
    const commit = await commitGitTree(dir, {
      tree,
      parent: head,
      title: '按审阅意见修订投稿 #' + number,
      login,
    });
    // Paths and modes already exist in the remote PR and cannot be changed here.
    await verify(edits.map((edit) => edit.body));
    signal.throwIfAborted();
    await git(dir, ['push', '--force-with-lease=' + ref + ':' + head, '--', url, commit + ':' + ref], {
      signal,
    });
    // Publishing can advance updated_at between the two Issues API reads.
    // Retry only the pre-write conflict, never the push or a lost PATCH response.
    let current = await readWork(repo, number, signal);
    for (let attempt = 0; ; attempt++) {
      const pr = JSON.parse(
        await github(
          repo,
          ['pr', 'view', String(number), '--json', 'headRefOid,state,isDraft,headRefName,baseRefName'],
          { signal },
        ),
      );
      const route = workRoute(current, login);
      if (
        pr.headRefOid !== commit ||
        pr.state !== 'OPEN' ||
        pr.isDraft ||
        pr.headRefName !== branch ||
        pr.baseRefName !== base ||
        !route.automatic ||
        route.owners.length !== 1
      )
        throw Error('分支已推送，复审交接前状态发生变化，请复核。');
      try {
        await handoffWork(repo, current, { human: true, owners: [] }, signal);
        break;
      } catch (error) {
        if (
          attempt ||
          !(error instanceof WorkChangedError) ||
          current.updated_at === error.current.updated_at ||
          workChanged({ ...current, updated_at: error.current.updated_at }, error.current)
        )
          throw error;
        current = error.current;
      }
    }
  } finally {
    await rm(dir, { force: true, recursive: true, maxRetries: 3 });
  }
}
