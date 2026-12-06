import { parseArgs } from 'node:util';
import { runMember } from './member-worker.js';
import { runCurator } from './curator-worker.js';

try {
  const { values } = parseArgs({
    options: {
      'project-id': { type: 'string' },
      'member-project': { type: 'string' },
      'member-task': { type: 'string' },
      repo: { type: 'string' },
      once: { type: 'boolean' },
      task: { type: 'string' },
      'interval-ms': { type: 'string' },
      'state-dir': { type: 'string' },
    },
  });
  if (values['member-project']) {
    const task = values['member-task'];
    if (task !== 'review' && task !== 'scan') throw Error('缺少成员助手任务类型。');
    await runMember(values['member-project'], task, values.once, values['project-id']);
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
