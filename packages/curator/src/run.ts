import { parseArgs } from 'node:util';
import { runMember } from './member.js';
import { runCurator } from './index.js';

try {
  const { values } = parseArgs({
    options: {
      'member-project': { type: 'string' },
      repo: { type: 'string' },
      once: { type: 'boolean' },
      'interval-ms': { type: 'string' },
      'state-dir': { type: 'string' },
    },
  });
  if (values['member-project']) {
    await runMember(values['member-project']);
  } else {
    if (!values.repo) throw new Error('请用 --repo owner/name 指定团队知识库');
    const status = await runCurator(values.repo, {
      once: values.once,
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
