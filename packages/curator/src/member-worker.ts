import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { withProjectSelection, binding, locked, writeJson } from '@superwiki/core';
import { acquire, type WorkerLease } from './worker-process.js';
import { digest } from './runtime-files.js';
import { collectRecentSessions } from '@superwiki/collector';
import { sharePending, scanAssignments } from './member-tasks.js';
import { AgentConfigurationError } from './agent.js';
import { dailySlot } from './config.js';
import { launchMemberWorker } from './member-process.js';
import {
  memberPaths,
  configAt,
  reviewSlot,
  active,
  exists,
  workerPaths,
  taskProgress,
  tasks,
  type MemberTask as Task,
  type MemberPaths,
  type MemberRun,
  type ReportMemberStep,
  type MemberConfig,
} from './member-state.js';

export async function runMember(project: string, task: Task, once = false, expectedProjectId?: string) {
  const p = await memberPaths(project);
  if (expectedProjectId && p.project.projectId !== expectedProjectId) throw Error('本地目录已切换项目。');
  const config = await configAt(p);
  if (!tasks.includes(task) || (!once && !active(config, task))) return;
  const lease = await acquire(workerPaths(p, task).lock, once ? 'once' : 'resident');
  if (!lease) return;
  try {
    await withProjectSelection({ ...p.project, dir: p.project.projectDir }, () =>
      runOwnedMember(p, task, config, lease, once),
    );
  } finally {
    await lease.release();
  }
  if (once)
    await locked(join(p.root, 'settings.lock'), async () => {
      if (active(await configAt(p), task)) await launchMemberWorker(p, task);
    });
}

async function runOwnedMember(
  p: MemberPaths,
  task: Task,
  config: MemberConfig,
  lease: WorkerLease,
  once: boolean,
) {
  const worker = workerPaths(p, task);
  async function verifyBinding() {
    const bound = await binding(p.project.projectDir);
    if (bound.memberLogin !== config.login) throw Error('项目绑定已变化，请重新开启助手。');
  }
  const progress = await taskProgress(p, task);
  const controller = new AbortController();
  const stopWorker = () => controller.abort();
  const monitor = setInterval(() => {
    void exists(worker.stop)
      .then((found) => {
        if (found) stopWorker();
      })
      .catch(stopWorker);
  }, 250);
  process.once('SIGTERM', stopWorker);
  process.once('SIGINT', stopWorker);
  let bountyLease: WorkerLease | undefined;
  const persist = () => writeJson(worker.progress, progress);
  const runs = (progress.runs ??= []);
  for (const previous of runs) {
    if (previous.status === 'running') previous.status = 'interrupted';
  }
  let run: MemberRun | undefined;
  const report: ReportMemberStep = async (message, discussion) => {
    if (!run) return;
    run.message = progress.activity = message;
    if (discussion) {
      const existing = run.discussions.find((item) => item.url === discussion.url);
      if (existing) Object.assign(existing, discussion);
      else run.discussions.push(discussion);
    }
    await persist();
  };
  async function begin(manual: boolean, now: Date, message: string) {
    run = {
      task,
      workerToken: lease.token,
      manual,
      startedAt: now.toISOString(),
      status: 'running',
      message,
      discussions: [],
    };
    runs.unshift(run);
    runs.splice(100);
    await report(message);
  }
  let saved = '';
  let fullScan = config.bountyMode === 'poll';
  let retryAt = Date.parse(progress.retryAt ?? '') || 0;
  let retryMinutes = 1;
  try {
    if (!once && task === 'scan') {
      bountyLease = await acquire(p.bountyLock);
      if (!bountyLease)
        throw Error(
          '本机已有另一个检出在自动跟进分派给你的 Issue 和 PR。请先关闭另一检出的「自动跟进分派给我的事项」。',
        );
    }
    await writeJson(worker.ready, lease.token);
    while (!controller.signal.aborted) {
      const now = new Date();
      const requestFile = worker.request;
      const manual = once || (await exists(requestFile));
      try {
        if (task === 'review') {
          const slot = reviewSlot(config, now);
          progress.nextRun = once ? undefined : reviewSlot(config, now, true);
          const due =
            slot &&
            slot > (progress.attemptedReviewSlot ?? progress.autoScanStartedAt ?? '') &&
            slot >= config.enabledAt;
          if (manual || due) {
            // Keep discovery progress separate from scheduling. A failed slot must not
            // turn into an unbounded loop, or move the first scan's seven-day window.
            if (!manual) progress.attemptedReviewSlot = slot;
            const since =
              progress.reviewSince ??
              new Date(
                progress.autoScanStartedAt
                  ? Date.parse(progress.autoScanStartedAt) - 60_000
                  : now.getTime() - 7 * 86400_000,
              ).toISOString();
            if (!manual) progress.reviewSince = since;
            await begin(manual, now, '正在整理项目经验');
            await rm(requestFile, { force: true });
            await verifyBinding();
            const { sessions, failures, blocked, canShare } = await collectRecentSessions(
              p.project.projectDir,
              since,
              controller.signal,
            );
            const count = new Set(
              sessions
                .filter((s) => s.status === 'created' || s.status === 'updated')
                .flatMap((s) => s.changeSets.flatMap((change) => change.files)),
            ).size;
            const result = count ? `已整理 ${count} 份经验草稿` : '没有新的经验草稿';
            const sharing = canShare ? await sharePending(p, controller.signal, report, blocked) : undefined;
            const pendingDrafts = sharing?.pendingDrafts ?? [];
            const summary =
              [
                result,
                sharing?.shared.PR ? `已提交 ${sharing.shared.PR} 份供团队审阅` : '',
                sharing?.shared.Issue ? `已发起 ${sharing.shared.Issue} 个争议 Issue` : '',
                pendingDrafts.length ? `${pendingDrafts.length} 份草稿留在本机，待核对` : '',
                failures.length ? `${failures.length} 项整理失败，保留到下次重试` : '',
                !canShare && (await configAt(p)).autoShare ? '本轮暂停自动提交' : '',
              ]
                .filter(Boolean)
                .join('。') + '。';
            progress.reviewResult = { summary, pendingDrafts };
            if (run) {
              run.message = [summary, ...failures].join('\n');
              if (failures.length)
                run.status = count || sharing?.shared.PR || sharing?.shared.Issue ? 'partial' : 'failed';
              else if (sharing?.failed) run.status = 'partial';
            }
            if (run?.status !== 'failed') progress.lastRun = now.toISOString();
            if (failures.length) progress.reviewSince = since;
            else if (!manual) {
              progress.autoScanStartedAt = now.toISOString();
              delete progress.reviewSince;
            }
            progress.error = failures.length ? failures.join('\n') : undefined;
          }
        } else {
          const polling =
            config.bountyMode === 'poll' &&
            now.getTime() - Date.parse(progress.lastScan ?? '1970-01-01') >= config.pollMinutes * 60000;
          const slot = config.bountyMode === 'daily' && dailySlot(config.bountyTime, now);
          const dailyDue =
            slot && slot >= (config.bountyEnabledAt ?? config.enabledAt) && slot > (progress.lastScan ?? '');
          if (manual || ((fullScan || dailyDue || polling) && now.getTime() >= retryAt)) {
            await begin(manual, now, '正在检查分派给我的 Issue 和 PR');
            await rm(requestFile, { force: true });
            await verifyBinding();
            const checked = await scanAssignments(p, controller.signal, report, !once && fullScan);
            if (run) run.message = checked ? '已检查 ' + checked + ' 项分派' : '没有分派给我的 Issue 和 PR';
            progress.lastScan = now.toISOString();
            progress.error = undefined;
            delete progress.retryAt;
            retryAt = 0;
            retryMinutes = 1;
            fullScan = false;
          }
        }
      } catch (e) {
        if (run && !controller.signal.aborted) {
          run.status = 'failed';
          run.message = String(e);
        }
        if (!controller.signal.aborted) {
          progress.error = String(e);
          if (task === 'scan') {
            // Invalid credentials and unsupported model selections affect every assignment.
            // Leave the configured model and its memory intact. Manual scans can retry immediately.
            if (e instanceof AgentConfigurationError) retryMinutes = Math.max(30, retryMinutes);
            retryAt = Date.now() + retryMinutes * 60_000;
            progress.retryAt = new Date(retryAt).toISOString();
            if (!once && e instanceof AgentConfigurationError) {
              progress.error += ' 已暂停自动重试 ' + retryMinutes + ' 分钟，修正设置后可立即手动检查。';
              if (run) run.message = progress.error;
            }
            retryMinutes = Math.min(60, retryMinutes * 2);
            if (config.bountyMode !== 'daily') fullScan = true;
          }
        }
      }
      if (run) {
        if (controller.signal.aborted) run.status = 'interrupted';
        else if (run.status === 'running') run.status = 'completed';
        run.finishedAt = new Date().toISOString();
        run = undefined;
      }
      progress.activity = undefined;
      const data = digest(progress);
      if (data !== saved) {
        await persist();
        saved = data;
      }
      if (once) break;
      await wait(1000);
    }
  } catch (e) {
    progress.error = String(e);
    throw e;
  } finally {
    clearInterval(monitor);
    process.off('SIGTERM', stopWorker);
    process.off('SIGINT', stopWorker);
    progress.activity = undefined;
    try {
      await persist();
    } finally {
      await bountyLease?.release();
    }
  }
}
