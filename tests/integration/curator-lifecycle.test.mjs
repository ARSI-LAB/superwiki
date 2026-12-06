import { installGh } from './fixtures/install-gh.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('直接转人工的分享能轮询到关闭、重开与合并，并在重启后保留最终状态', { timeout: 45_000 }, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-curator-lifecycle-'));
  const bin = path.join(temp, 'bin');
  const dir = path.join(temp, 'state/demo/wiki/storefront');
  await mkdir(bin);
  await installGh(bin, new URL('./fixtures/curator-lifecycle-gh.mjs', import.meta.url));
  const phaseFile = path.join(temp, 'phase');
  const commentsFile = path.join(temp, 'comments.json');
  await writeFile(commentsFile, '[]');
  const phase = async (value) => {
    await writeFile(phaseFile + '.tmp', value);
    await rename(phaseFile + '.tmp', phaseFile);
  };
  await phase('open');
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + process.env.PATH,
    SUPERWIKI_TEST_REMOTE_DIR: temp,
  };
  delete env.SUPERWIKI_WEBHOOK_PORT;
  const args = [
    entry,
    '--project-id',
    'storefront',
    '--repo',
    'demo/wiki',
    '--state-dir',
    path.join(temp, 'state'),
    '--interval-ms',
    '150',
  ];
  const child = spawn(process.execPath, args, { env, stdio: 'ignore' });
  const done = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await done;
    await rm(temp, { recursive: true, force: true });
  });
  async function waitFor(expected) {
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const status = JSON.parse(await readFile(path.join(dir, 'status.json'), 'utf8'));
        assert.equal(status.lastError, undefined);
        if (status.recent[0]?.status === expected) return status.recent[0];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      await delay(80);
    }
    assert.fail('未同步到 ' + expected);
  }
  await waitFor('review');
  await phase('closed');
  await waitFor('closed');
  await phase('open');
  await waitFor('review');
  await phase('merged');
  const final = await waitFor('merged');
  assert.equal(final.entryUrl, undefined);
  assert.equal(JSON.parse(await readFile(commentsFile, 'utf8')).length, 1);
  const journal = JSON.parse(await readFile(path.join(dir, 'items/submission-51.json'), 'utf8'));
  assert.equal(journal.result.status, 'merged');
  assert.equal(journal.prepared, undefined);
  child.kill('SIGTERM');
  await done;
  const restarted = spawn(process.execPath, [...args, '--once'], { env, stdio: 'ignore' });
  assert.equal((await once(restarted, 'exit'))[0], 0);
  assert.deepEqual(await waitFor('merged'), final);
});

test('一次性 CLI 轮询失败时只输出单个 JSON 错误', async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-curator-json-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  await installGh(temp, "console.error('offline'); process.exit(1);");
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const proc = spawn(
    process.execPath,
    [cli, 'curator', 'run', '--once', '--project-id', 'storefront', '--repo', 'demo/wiki', '--json'],
    {
      env: {
        ...process.env,
        PATH: temp + path.delimiter + process.env.PATH,
        SUPERWIKI_CURATOR_HOME: path.join(temp, 'state'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  proc.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  assert.equal((await once(proc, 'close'))[0], 1);
  assert.equal(stdout, '');
  assert.deepEqual(JSON.parse(stderr), { error: 'gh: offline', code: 'COMMAND_FAILED' });
});

test('Webhook 常驻进程只做启动和手动扫描，记录本次运行的签名投递', { timeout: 20_000 }, async (t) => {
  const { createServer } = await import('node:net');
  const { createHmac } = await import('node:crypto');
  const { configureCurator, curatorStatus, setCuratorTask } =
    await import('../../packages/curator/dist/index.js');
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-webhook-'));
  const opts = { projectId: 'storefront', stateDir: path.join(temp, 'state') };
  const repo = 'demo/wiki';
  const secret = 'test-signature-key';
  const config = { mode: 'webhook', port, publicUrl: 'https://example.org/github', secret };
  await configureCurator(repo, config, opts);
  await configureCurator(repo, { ...config, secret: '' }, opts);
  await installGh(temp, new URL('./fixtures/curator-lifecycle-gh.mjs', import.meta.url));
  const phase = path.join(temp, 'phase');
  await writeFile(phase, 'open');
  await writeFile(path.join(temp, 'comments.json'), '[]');
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [
      entry,
      '--project-id',
      'storefront',
      '--repo',
      repo,
      '--state-dir',
      opts.stateDir,
      '--interval-ms',
      '100',
    ],
    {
      env: {
        ...process.env,
        SUPERWIKI_TEST_REMOTE_DIR: temp,
        PATH: temp + path.delimiter + process.env.PATH,
      },
      stdio: 'ignore',
    },
  );
  const done = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await done;
    await rm(temp, { recursive: true, force: true });
  });
  async function waitStatus(predicate) {
    for (let i = 0; i < 100; i++) {
      const status = await curatorStatus(repo, opts);
      if (status.lastError) throw Error(status.lastError);
      if (predicate(status)) return status;
      await delay(50);
    }
    assert.fail('状态更新超时');
  }
  const startup = await waitStatus((s) => s.listenPort === port && s.recent[0]?.status === 'review');
  assert.equal(startup.activeMode, 'webhook');
  assert.equal(JSON.stringify(startup).includes(secret), false);
  await writeFile(phase, 'closed');
  async function send(event, key, slug) {
    const body = JSON.stringify({ repository: { full_name: slug }, pull_request: { number: 51 } });
    return fetch('http://127.0.0.1:' + port + '/github', {
      method: 'POST',
      body,
      headers: {
        'x-github-event': event,
        'x-github-delivery': 'delivery-1',
        'x-hub-signature-256': 'sha256=' + createHmac('sha256', key).update(body).digest('hex'),
      },
    });
  }
  assert.equal((await send('ping', 'wrong', repo)).status, 401);
  assert.equal((await send('ping', secret, 'other/wiki')).status, 404);
  assert.equal((await curatorStatus(repo, opts)).delivery, undefined);
  assert.equal((await send('ping', secret, repo)).status, 202);
  const ping = await curatorStatus(repo, opts);
  assert.equal(ping.delivery.event, 'ping');
  assert.equal(ping.delivery.id, 'delivery-1');
  await delay(420);
  assert.equal((await curatorStatus(repo, opts)).lastPollAt, startup.lastPollAt);
  assert.equal((await curatorStatus(repo, opts)).recent[0]?.status, 'review');
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  function request(action) {
    const output = execFileSync(
      process.execPath,
      [cli, 'curator', action, '--project-id', 'storefront', '--repo', repo, '--json'],
      {
        encoding: 'utf8',
        env: { ...process.env, SUPERWIKI_CURATOR_HOME: opts.stateDir },
      },
    );
    assert.deepEqual(JSON.parse(output), { repo, projectId: 'storefront', requested: action });
  }
  request('scan');
  const scanned = await waitStatus((s) => s.recent[0]?.status === 'closed');
  assert.ok(scanned.lastPollAt > startup.lastPollAt);
  await writeFile(phase, 'open');
  assert.equal((await send('pull_request', secret, repo)).status, 202);
  const reopened = await waitStatus((s) => s.recent[0]?.status === 'review');
  assert.equal(reopened.lastPollAt, scanned.lastPollAt);
  await setCuratorTask(repo, 'submission', false, opts);

  await writeFile(phase, 'closed');
  assert.equal((await send('pull_request', secret, repo)).status, 202);
  await delay(420);
  assert.equal((await curatorStatus(repo, opts)).recent[0].status, 'review');
  await setCuratorTask(repo, 'submission', true, opts);
  await waitStatus((s) => s.recent[0]?.status === 'closed');
  request('stop');
  assert.equal((await done)[0], 0);
  const stopped = await curatorStatus(repo, opts);
  assert.equal(stopped.running, false);
  assert.equal(stopped.listenPort, undefined);
  assert.equal(stopped.delivery, undefined);
});

test('每天审阅在本机设定时间只触发一次，提问轮询独立继续', { timeout: 20000 }, async (t) => {
  const { configureCurator, curatorStatus } = await import('../../packages/curator/dist/index.js');
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-schedules-'));
  const opts = { projectId: 'storefront', stateDir: path.join(temp, 'state') };
  const repo = 'demo/wiki';
  await configureCurator(
    repo,
    {
      mode: 'poll',
      port: 8787,
      publicUrl: '',
      secret: '',
      schedules: { submission: { mode: 'daily', time: '18:00' }, bounty: { mode: 'poll', time: '09:00' } },
    },
    opts,
  );
  const clock = path.join(temp, 'clock.mjs');
  // Start this worker just before the local daily slot while its real timers run normally.
  await writeFile(
    clock,
    `const RealDate=Date;
    const offset = new RealDate(2030,1,1,17,59,57).getTime()-RealDate.now();
    globalThis.Date=class extends RealDate {
      constructor(...args){super(...(args.length?args:[RealDate.now()+offset]));}
      static now(){return RealDate.now()+offset;}
    };`,
  );
  const log = path.join(temp, 'scans');
  await writeFile(log, '');
  await installGh(
    temp,
    "import {appendFileSync} from 'node:fs'; appendFileSync(process.env.SCAN_LOG,process.argv.slice(2).join(' ')+'\\n');console.log('[[]]');",
  );
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [
      '--import',
      pathToFileURL(clock).href,
      entry,
      '--project-id',
      'storefront',
      '--repo',
      repo,
      '--state-dir',
      opts.stateDir,
      '--interval-ms',
      '200',
    ],
    {
      env: { ...process.env, PATH: temp + path.delimiter + process.env.PATH, SCAN_LOG: log },
      stdio: 'ignore',
    },
  );
  const done = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await done;
    await rm(temp, { recursive: true, force: true });
  });
  let calls = '';
  for (let i = 0; i < 140; i++) {
    calls = await readFile(log, 'utf8');
    if (
      calls.includes('/pulls?') &&
      calls.slice(calls.indexOf('/pulls?')).includes('/issues?') &&
      (await curatorStatus(repo, opts)).history?.submission?.lastScan
    )
      break;
    await delay(60);
  }
  assert.match(calls, /\/issues\?[\s\S]+\/pulls\?[\s\S]+\/issues\?/);
  assert.equal(calls.split('/pulls?').length - 1, 1);
  const status = await curatorStatus(repo, opts);
  assert.equal(new Date(status.history.submission.lastScan).getHours(), 18);
  assert.equal(new Date(status.history.submission.nextScan).getDate(), 2);
});

test('并发启动接管旧进程锁时只产生一个有效持有者', async (t) => {
  const { acquire, owner } = await import('../../packages/curator/dist/worker-process.js');
  const root = await mkdtemp(path.join(tmpdir(), 'superwiki-worker-lease-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'process.lock');
  const expired = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  await once(expired, 'exit');
  await writeFile(
    file,
    JSON.stringify({ pid: expired.pid, token: 'old', startedAt: new Date(0).toISOString() }),
  );
  await utimes(file, new Date(0), new Date(0));

  const acquired = (await Promise.all(Array.from({ length: 12 }, () => acquire(file)))).filter(Boolean);
  assert.equal(acquired.length, 1);
  const [first] = acquired;
  assert.equal((await owner(file)).token, first.token);
  assert.equal(await acquire(file, 'once'), undefined);
  await first.release();

  const next = await acquire(file, 'once');
  assert.ok(next);
  assert.notEqual(next.token, first.token);
  await first.release();
  assert.deepEqual(await owner(file), {
    token: next.token,
    startedAt: next.startedAt,
    once: true,
    configuring: false,
    pid: process.pid,
  });
  await next.release();
  assert.equal(await owner(file), undefined);
});

test('工作台恢复漏过的每日任务，保留其他任务的截止时间，并尊重显式停止', async (t) => {
  const { configureCurator, controlCurator, curatorStatus, resumeCurator, runCurator, setCuratorTask } =
    await import('../../packages/curator/dist/index.js');
  const root = await mkdtemp(path.join(tmpdir(), 'superwiki-recover-'));
  const opts = { stateDir: root, projectId: 'storefront' };
  const repo = 'demo/wiki';
  const folder = path.join(root, 'demo/wiki/storefront');
  const schedule = { mode: 'daily', time: '12:15' };
  await configureCurator(repo, { mode: 'poll', schedules: { submission: schedule, bounty: schedule } }, opts);
  const expired = new Date(Date.now() - 86_400_000).toISOString();
  const later = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  await writeFile(path.join(folder, 'resident.json'), JSON.stringify(expired));
  await writeFile(
    path.join(folder, 'status.json'),
    JSON.stringify({
      history: {
        submission: { dailyTime: schedule.time, nextScan: expired },
        bounty: { dailyTime: schedule.time, nextScan: later },
      },
    }),
  );
  await installGh(root, "console.log('[[]]')");
  const oldPath = process.env.PATH;
  process.env.PATH = root + path.delimiter + oldPath;
  async function until(predicate) {
    for (let i = 0; i < 150; i++) {
      const state = await curatorStatus(repo, opts);
      if (predicate(state)) return state;
      await delay(50);
    }
    assert.fail('工作器未达到期望状态');
  }
  t.after(async () => {
    process.env.PATH = oldPath;
    if ((await curatorStatus(repo, opts)).running) {
      await controlCurator(repo, 'stop', opts);
      await until((s) => !s.running);
    }
    await rm(root, { recursive: true, force: true });
  });
  await runCurator(repo, { ...opts, kind: 'bounty', once: true });
  assert.equal((await curatorStatus(repo, opts)).history.submission.nextScan, expired);
  await resumeCurator(repo, opts);
  const state = await until(
    (s) => s.history?.submission?.lastScan && s.history.submission.nextScan > expired,
  );
  assert.equal(state.lastError, undefined);
  assert.equal(state.history.bounty.nextScan, later);
  assert.ok(Date.parse(state.history.submission.nextScan) > Date.now());
  await controlCurator(repo, 'stop', opts);
  await until((s) => !s.running);
  await setCuratorTask(repo, 'bounty', false, opts);
  await resumeCurator(repo, opts);
  assert.equal((await curatorStatus(repo, opts)).running, false);
});
