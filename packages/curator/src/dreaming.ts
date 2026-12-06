import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { commitGitTree, git, locked } from '@superwiki/core';
import type { Host } from './github.js';
import { checkout } from './repository.js';
import { digest, readJson, storeJson } from './state.js';
import { runTeamAgent, withTeamCheckout, type TeamAgent } from './team-agent.js';
import { bindDreamDirectories, dreamRepositories } from './dream-repositories.js';
import { validateDreamTree } from './dream-edits.js';

export interface DreamReport {
  commit: string;
  discussionVersion: string;
  summary: string;
}
interface Checkpoint extends DreamReport {
  completed: true;
  issues: Record<number, string>;
}
type DreamHost = Pick<Host, 'meta' | 'login' | 'teamIssues'>;

async function includesCommit(dir: string, commit: string, base: string) {
  // A saved checkpoint may belong to history that has since been replaced.
  try {
    return (await git(dir, ['merge-base', commit, base])) === commit;
  } catch (error) {
    const code = (error as Error & { cause?: { code?: number } }).cause?.code;
    if (code === 1 || code === 128) return false;
    throw error;
  }
}

/** Git's index also carries executable bits explicitly set on filesystems without Unix modes. */
async function stageWiki(mirror: string, dir: string, base: string, projectId: string) {
  const options = { env: { GIT_INDEX_FILE: join(dirname(dir), 'publication-index') } };
  await git(mirror, ['read-tree', base], options);
  await git(mirror, ['--work-tree=' + dir, 'add', '-A', '--', projectId, 'format.md'], options);
  const staged = await git(
    mirror,
    ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z', base, '--', projectId],
    {
      env: { GIT_INDEX_FILE: join(dirname(dir), 'metadata', 'index') },
    },
  );
  if (staged) {
    const rows = staged.split('\0'),
      updates = [];
    const candidate = await git(mirror, ['ls-files', '--stage', '-z', '--', projectId, 'format.md'], options);
    const entries = new Set(candidate.split('\0'));
    for (let i = 0; i + 1 < rows.length; i += 2) {
      const [before, mode, , oid] = rows[i]!.slice(1).split(' ');
      if (before === mode || (mode !== '100644' && mode !== '100755')) continue;
      const path = rows[i + 1]!,
        other = mode === '100644' ? '100755' : '100644';
      if (entries.has(other + ' ' + oid + ' 0\t' + path)) updates.push(mode + ' ' + oid + '\t' + path);
    }
    if (updates.length)
      await git(mirror, ['update-index', '-z', '--index-info'], {
        ...options,
        input: updates.join('\0') + '\0',
      });
  }
  return git(mirror, ['write-tree'], options);
}
export async function readDreamReport(root: string): Promise<DreamReport | undefined> {
  const saved = await readJson<DreamReport>(join(root, 'dreaming.json'));
  if (saved?.commit && typeof saved.summary === 'string') {
    const { commit, discussionVersion, summary } = saved;
    return { commit, discussionVersion, summary };
  }
}
export const askDreaming: TeamAgent = (dir, task) => runTeamAgent('superwiki-dreaming', dir, task);

export function dream(
  repo: string,
  projectId: string,
  root: string,
  host: DreamHost,
  manual: boolean,
  act = askDreaming,
) {
  return locked(join(root, 'dreaming.lock'), async (): Promise<DreamReport> => {
    const mirror = join(root, 'dreaming-git'),
      done = join(root, 'dreaming.json'),
      pending = join(root, 'dreaming-pending.json');
    const meta = await host.meta();
    const ref = 'refs/heads/' + meta.default_branch;
    let base = await checkout(mirror, meta, projectId);
    const push = (commit: string) =>
      git(mirror, [
        'push',
        '--force-with-lease=' + ref + ':' + base,
        '--',
        meta.clone_url,
        commit + ':' + ref,
      ]);
    const interrupted = await readJson<{ base: string; report: Checkpoint }>(pending);
    if (interrupted) {
      // Reconcile a lost push acknowledgement before processing fresh inputs.
      if (base === interrupted.base) {
        await push(interrupted.report.commit);
        base = interrupted.report.commit;
      }
      if (await includesCommit(mirror, interrupted.report.commit, base))
        await storeJson(done, interrupted.report);
      await rm(pending);
    }
    const saved = await readJson<Checkpoint>(done);
    const previous = saved?.completed ? saved : undefined;
    const issues = Object.fromEntries(
      (await host.teamIssues()).map((i) => [
        i.number,
        digest([i.title, i.body, i.state, i.updated_at, i.comments]),
      ]),
    );
    const discussionVersion = digest(issues);
    const changed = Object.keys(issues)
      .map(Number)
      .filter((n) => previous?.issues?.[n] !== issues[n]);
    const prior =
      previous?.commit &&
      /^[a-f0-9]{40,64}$/.test(previous.commit) &&
      (await includesCommit(mirror, previous.commit, base))
        ? previous.commit
        : undefined;
    if (!manual && prior && previous?.discussionVersion === discussionVersion) {
      const changedPaths =
        base !== prior &&
        (await git(mirror, ['diff', '--name-only', '-z', prior, base, '--', projectId, 'format.md']));
      if (!changedPaths) return { commit: base, discussionVersion, summary: previous.summary };
    }
    return withTeamCheckout(mirror, base, projectId, async (dir) => {
      const repositories = await dreamRepositories(mirror, base, projectId);
      const summary = await act(dir, {
        codeRepositories: repositories.origins,
        repo,
        projectId,
        base,
        previousCommit: prior,
        issues: changed,
        manual,
      });
      // Stage from the working files with the publisher's own index and Git configuration.
      const staged = await stageWiki(mirror, dir, base, projectId);
      const tree = await bindDreamDirectories(mirror, base, staged, repo, repositories);
      await validateDreamTree(mirror, base, tree, repo, projectId);
      const commit =
        tree === (await git(mirror, ['rev-parse', base + '^{tree}']))
          ? base
          : await commitGitTree(mirror, {
              tree,
              parent: base,
              title: 'Dreaming：整理团队 Wiki',
              login: await host.login(),
            });
      const latest = await checkout(mirror, meta, projectId);
      if (latest !== base) throw Error('默认分支已更新，下轮从新提交重新整理。');
      const report: Checkpoint = { commit, summary, discussionVersion, issues, completed: true };
      if (commit !== base) {
        await git(mirror, ['update-ref', 'refs/superwiki/dreaming-prepared', commit]);
        await storeJson(pending, { base, report });
        await push(commit);
      }
      await storeJson(done, report);
      if (commit !== base) await rm(pending);
      return { commit, summary, discussionVersion };
    });
  });
}
