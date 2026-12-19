import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  commitGitTree,
  git,
  locked,
  shareConflictIssue,
  writeGitTree,
  type ExperienceConflict,
} from '@superwiki/core';
import type { Host } from './github.js';
import { checkout } from './repository.js';
import { digest, readJson, storeJson } from './state.js';
import { runTeamAgent, TeamAgentToolError, withTeamCheckout, type TeamAgent } from './team-agent.js';
import { bindDreamDirectories, dreamRepositories } from './dream-repositories.js';
import { validateDreamTree } from './dream-edits.js';

import { readDreamActions } from './dream-actions.js';
import {
  pendingDecisionTargets,
  dreamDiscussions,
  dreamingInstructions,
  materialDiff,
  strategyVersion,
} from './dream-material.js';
import { checkNewEntrypoints } from './dream-navigation.js';
import { runDreamAgent } from './dream-workspace.js';

export interface DreamReport {
  counts?: Awaited<ReturnType<typeof validateDreamTree>>;
  preparedAt?: string;
  questions?: string[];
  conflicts?: string[];
  commit: string;
  discussionVersion: string;
  summary: string;
}
interface Checkpoint extends DreamReport {
  completed: true;
  strategy?: string;
  issues: Record<number, string>;
}
interface Pending {
  base: string;
  report: Checkpoint;
  disputes?: ExperienceConflict[];
}
type DreamHost = Pick<Host, 'meta' | 'login' | 'openConflicts' | 'teamIssues' | 'comments'>;
function publicReport(saved: DreamReport): DreamReport {
  const { commit, discussionVersion, summary, questions, conflicts, counts, preparedAt } = saved;
  return {
    commit,
    discussionVersion,
    summary,
    counts,
    preparedAt,
    ...(questions?.length ? { questions } : {}),
    ...(conflicts?.length ? { conflicts } : {}),
  };
}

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
async function pendingEdits(
  dir: string,
  base: string,
  commit: string,
  repo: string,
  project: string,
  host: DreamHost,
) {
  const changed = await git(dir, ['diff', '--name-only', '--no-renames', '-z', base, commit]);
  const held = await pendingDecisionTargets(host, repo, project);
  return changed.split('\0').filter((path) => held.has(path));
}

/** Recheck open decisions at publication, including changes made by index generation. */
export async function assertNoPendingDecisions(...args: Parameters<typeof pendingEdits>) {
  const blocked = await pendingEdits(...args);
  if (blocked.length) throw Error('以下页面正在等待团队裁决，暂不发布：' + blocked.join('、'));
}

/** Validate and stage the same publication tree for Dreaming and Issue follow-up. */
export async function prepareWikiTree(
  mirror: string,
  dir: string,
  base: string,
  repo: string,
  projectId: string,
  repositories?: Awaited<ReturnType<typeof dreamRepositories>>,
  discussions: ReadonlySet<string> = new Set(),
) {
  let tree = await stageWiki(mirror, dir, base, projectId);
  if (repositories || (await git(mirror, ['diff', '--name-only', base, tree, '--', projectId]))) {
    tree = await bindDreamDirectories(
      mirror,
      base,
      tree,
      repo,
      repositories ?? (await dreamRepositories(mirror, base, projectId)),
    );
  }
  await validateDreamTree(mirror, base, tree, repo, projectId, discussions);
  await checkNewEntrypoints(mirror, base, tree, projectId);
  return tree;
}
export async function readDreamReport(root: string): Promise<DreamReport | undefined> {
  const saved = await readJson<DreamReport>(join(root, 'dreaming.json'));
  if (saved?.commit && typeof saved.summary === 'string') {
    return publicReport(saved);
  }
}

export const askDreaming: TeamAgent = async (dir, task) => {
  return runTeamAgent('superwiki-dreaming', dir, task);
};

export function dream(
  repo: string,
  projectId: string,
  root: string,
  host: DreamHost,
  manual: boolean,
  act?: TeamAgent,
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
    async function finish(item: Pending) {
      if (item.disputes?.length) {
        const login = await host.login();
        item.report.conflicts = [];
        for (const dispute of item.disputes)
          item.report.conflicts.push(
            (await shareConflictIssue(repo, projectId, dispute, login, root)).html_url,
          );
        await storeJson(join(root, 'experience-conflicts.json'), { repo, open: true });
      }
      await storeJson(done, item.report);
      await rm(pending, { force: true });
    }
    const interrupted = await readJson<Pending>(pending);
    if (interrupted) {
      if (base === interrupted.base && base !== interrupted.report.commit) {
        const blocked = await pendingEdits(mirror, base, interrupted.report.commit, repo, projectId, host);
        if (!blocked.length) {
          await push(interrupted.report.commit);
          base = interrupted.report.commit;
        }
      }
      if (await includesCommit(mirror, interrupted.report.commit, base)) await finish(interrupted);
      else await rm(pending, { force: true });
    }
    const saved = await readJson<Checkpoint>(done);
    const instructions = await dreamingInstructions();
    const strategy = await strategyVersion(mirror, base, projectId, instructions);
    const discussions = await dreamDiscussions(host);
    const issues = Object.fromEntries(discussions.map((d) => [d.number, digest(d)]));
    const discussionVersion = digest(issues);
    // Compare both commits with the current prompt so a prompt-only update keeps the incremental base.
    const prior =
      saved?.completed &&
      saved.strategy &&
      /^[a-f0-9]{40,64}$/.test(saved.commit) &&
      (await includesCommit(mirror, saved.commit, base)) &&
      (saved.strategy === strategy ||
        (await strategyVersion(mirror, saved.commit, projectId, instructions)) === strategy)
        ? saved.commit
        : undefined;
    const changed = [...new Set([...Object.keys(issues), ...Object.keys(saved?.issues ?? {})])]
      .map(Number)
      .filter((n) => !prior || saved?.issues[n] !== issues[n]);
    const { materials, changes } = await materialDiff(
      mirror,
      repo,
      projectId,
      base,
      prior,
      discussions,
      changed,
      manual,
    );
    if (!manual && prior && saved && !changes.length && !changed.length) {
      const checkpoint = { ...saved, commit: base, strategy };
      if (saved.strategy !== strategy) await storeJson(done, checkpoint);
      return publicReport(checkpoint);
    }
    const links = new Set(discussions.flatMap((d) => [d.url, ...d.replies.map((r) => r.url)]));
    const auditDir = join(root, 'dreaming-runs');
    await mkdir(auditDir, { recursive: true });
    const audit = await mkdtemp(join(auditDir, 'run-'));
    const diff = materials.get('team_experience_diff.md')!;
    await writeFile(join(audit, 'team_experience_diff.md'), diff);
    async function attempt(dir: string, fileTools: boolean) {
      for (const [path, body] of materials) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), body);
      }
      const repositories = await dreamRepositories(mirror, base, projectId);
      const task = {
        repo,
        projectId,
        base,
        previousCommit: prior,
        issues: changed,
        manual,
        codeRepositories: repositories.origins,
      };
      await storeJson(join(audit, 'input.json'), task);
      async function inspectEdits() {
        const staged = await stageWiki(mirror, dir, base, projectId);
        let official = staged;
        const actions = await readDreamActions(dir, projectId, repo, base, links);
        const held = await pendingDecisionTargets(host, repo, projectId);
        for (const dispute of actions.cases) for (const path of dispute.targets) held.add(path);
        const restore = [];
        for (const path of held) {
          if (
            !(await git(mirror, ['--literal-pathspecs', 'diff', '--name-only', base, official, '--', path]))
          )
            continue;
          const row = await git(mirror, ['--literal-pathspecs', 'ls-tree', base, '--', path]);
          if (row) {
            const [mode, , oid] = row.split('\t')[0]!.split(' ');
            restore.push({ path, mode: mode!, oid: oid! });
          } else restore.push({ path, remove: true as const });
        }
        if (restore.length) official = await writeGitTree(mirror, official, restore);
        const indexed = await bindDreamDirectories(
          mirror,
          base,
          official,
          repo,
          repositories,
          manual || !prior,
        );
        // Registration must not rewrite a PROJECT.md held by a decision raised in this same run.
        if (!held.has(repositories.indexPath)) official = indexed;
        const counts = await validateDreamTree(
          mirror,
          base,
          official,
          repo,
          projectId,
          links,
          new Set(changes.filter((c) => !c.status.startsWith('A')).flatMap((c) => c.paths)),
        );
        await checkNewEntrypoints(mirror, base, official, projectId);
        return { official, actions, counts };
      }
      const summary = fileTools
        ? await runDreamAgent(dir, task, materials, audit, async () => {
            await inspectEdits();
            return { valid: true };
          })
        : await (act ?? askDreaming)(dir, task);
      const latest = await checkout(mirror, meta, projectId);
      if (latest !== base) throw Error('默认分支已更新，下轮从新提交重新整理。');
      const { official, actions, counts } = await inspectEdits();
      const tree = official;
      const commit =
        tree === (await git(mirror, ['rev-parse', base + '^{tree}']))
          ? base
          : await commitGitTree(mirror, {
              tree,
              parent: base,
              title: 'Dreaming：整理团队 Wiki',
              login: await host.login(),
            });
      const report: Checkpoint = {
        commit,
        summary,
        counts,
        preparedAt: new Date().toISOString(),
        discussionVersion,
        strategy,
        issues,
        completed: true,
      };
      const receipt: Pending = {
        base,
        report,
        disputes: actions.cases,
      };
      await writeFile(
        join(audit, 'knowledge.diff'),
        await git(mirror, ['-c', 'core.quotePath=false', 'diff', base, official]),
      );
      await storeJson(join(audit, 'result.json'), {
        base,
        commit,
        summary,
        strategy,
        cases: actions.cases,
      });
      if (commit !== base) await git(mirror, ['update-ref', 'refs/superwiki/dreaming-prepared', commit]);
      await storeJson(pending, receipt);
      if (commit !== base) {
        await assertNoPendingDecisions(mirror, base, commit, repo, projectId, host);
        await push(commit);
      }
      await finish(receipt);
      return publicReport(report);
    }
    try {
      return await withTeamCheckout(mirror, base, projectId, (dir) => attempt(dir, false));
    } catch (error) {
      if (
        act ||
        process.platform !== 'win32' ||
        !(error instanceof TeamAgentToolError) ||
        !/package identity|包标识|包身份/i.test(error.message)
      )
        throw error;
      return withTeamCheckout(mirror, base, projectId, (dir) => attempt(dir, true));
    }
  });
}
