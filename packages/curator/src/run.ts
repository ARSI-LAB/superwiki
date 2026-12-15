import { parseArgs } from 'node:util';
import { withProjectSelection } from '@superwiki/core';
import { runMember } from './member-worker.js';
import { runCurator } from './curator-worker.js';

try {
  const { values } = parseArgs({
    options: {
      'project-id': { type: 'string' },
      'member-project': { type: 'string' },
      'member-login': { type: 'string' },
      'member-task': { type: 'string' },
      repo: { type: 'string' },
      once: { type: 'boolean' },
      task: { type: 'string' },
      'interval-ms': { type: 'string' },
      'state-dir': { type: 'string' },
    },
  });
  if (values['member-project']) {
    const dir = values['member-project'];
    const { repo, 'project-id': projectId, 'member-login': memberLogin, 'member-task': task } = values;
    if (!repo || !projectId || !memberLogin) throw Error('缺少成员助手的项目绑定。');
    if (task !== 'review' && task !== 'scan') throw Error('缺少成员助手任务类型。');
    // Pin the parent's selection before the worker reads any member state or takes a lease.
    await withProjectSelection({ dir, repo, projectId, memberLogin }, () =>
      runMember(dir, task, values.once),
    );
  } else {
    if (!values.repo) throw new Error('请用 --repo owner/name 指定团队知识库');
    if (
      values.task !== undefined &&
      values.task !== 'submission' &&
      values.task !== 'bounty' &&
      values.task !== 'dreaming' &&
      values.task !== 'reviewSkill'
    )
      throw Error('未知任务');
    const status = await runCurator(values.repo, {
      projectId: values['project-id'] ?? '',
      once: values.once,
      kind: values.task,
      stateDir: values['state-dir'],
      pollIntervalMs: values['interval-ms'] ? Number(values['interval-ms']) : undefined,
    });
    if (values.once) {
      console.log(JSON.stringify(status, null, 2));
      if (status.lastError) process.exitCode = 1;
    }
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
