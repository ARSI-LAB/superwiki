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

async function installMemberPullFixture(bin, temp) {
  const repo = path.join(temp, 'wiki');
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  await mkdir(path.join(repo, 'storefront', 'members', 'member'), { recursive: true });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'member@example.invalid');
  git('config', 'user.name', 'member');
  await writeFile(path.join(repo, 'storefront/PROJECT.md'), '# Team');
  await writeFile(path.join(repo, 'format.md'), '# Format');
  git('add', '.');
  git('commit', '-qm', 'team wiki');
  git('switch', '-qc', 'notes');
  await writeFile(path.join(repo, 'storefront/members/member/notes.md'), '# Note');
  git('add', '.');
  git('commit', '-qm', 'member note');
  await writeFile(path.join(temp, 'head'), git('rev-parse', 'HEAD'));
  await installGh(bin, new URL('./fixtures/curator-lifecycle-gh.mjs', import.meta.url));
}

test('直接转人工的分享能轮询到关闭、重开与合并，并在重启后保留最终状态', { timeout: 45_000 }, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-curator-lifecycle-'));
  const bin = path.join(temp, 'bin');
  const dir = path.join(temp, 'state/demo/wiki/storefront');
  await mkdir(bin);
  await installMemberPullFixture(bin, temp);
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
  assert.equal(JSON.parse(await readFile(commentsFile, 'utf8')).length, 0);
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
  execFileSync('git', ['init', '-q', temp]);
  await mkdir(path.join(temp, '.superwiki'));
  await writeFile(
    path.join(temp, '.superwiki/config.json'),
    JSON.stringify({ repo: 'demo/wiki', projectId: 'storefront', memberLogin: 'demo' }),
  );
  await installGh(temp, "console.error('offline'); process.exit(1);");
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const proc = spawn(process.execPath, [cli, 'curator', 'run', '--once', '--project', temp, '--json'], {
    env: {
      ...process.env,
      PATH: temp + path.delimiter + process.env.PATH,
      SUPERWIKI_CURATOR_HOME: path.join(temp, 'state'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
  const { curatorStatus } = await import('../../packages/curator/dist/index.js');
  const status = await curatorStatus('demo/wiki', {
    projectId: 'storefront',
    stateDir: path.join(temp, 'state'),
  });
  assert.deepEqual(status.failedTasks?.sort(), ['bounty', 'submission']);
});

test('每天审阅在本机设定时间只触发一次，提问轮询独立继续', { timeout: 20000 }, async (t) => {
  const { configureCurator, curatorStatus } = await import('../../packages/curator/dist/index.js');
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-schedules-'));
  const opts = { projectId: 'storefront', stateDir: path.join(temp, 'state') };
  const repo = 'demo/wiki';
  await configureCurator(repo, { kind: 'submission', schedule: { mode: 'daily', time: '18:00' } }, opts);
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

test('在投稿列表返回前停止工作器，不再发起争议查询或记录扫描完成', async (t) => {
  const { runCurator, controlCurator } = await import('../../packages/curator/dist/index.js');
  const root = await mkdtemp(path.join(tmpdir(), 'superwiki-stop-'));
  const repo = 'demo/wiki';
  const opts = { stateDir: root, projectId: 'storefront' };
  const resident = path.join(root, repo, opts.projectId, 'resident.json');
  const calls = path.join(root, 'calls');
  const resume = path.join(root, 'release');
  await installGh(
    root,
    `import { appendFileSync, existsSync } from 'node:fs';
     import { setTimeout as delay } from 'node:timers/promises';
     appendFileSync(${JSON.stringify(calls)}, process.argv.slice(2).join(' ') + '\\n');
     for (let i = 0; i < 400 && !existsSync(${JSON.stringify(resume)}); i++) await delay(25);
     console.log('[[]]');`,
  );
  const oldPath = process.env.PATH;
  process.env.PATH = root + path.delimiter + oldPath;
  const worker = runCurator(repo, opts);
  t.after(async () => {
    process.env.PATH = oldPath;
    await rm(root, { recursive: true, force: true });
  });
  try {
    for (let i = 0; i < 200; i++) {
      if ((await readFile(calls, 'utf8').catch(() => '')).includes('/pulls?')) break;
      await delay(25);
    }
    assert.match(await readFile(calls, 'utf8'), /\/pulls\?/);
  } finally {
    const startup = await readFile(resident);
    await controlCurator(repo, 'stop', opts);
    // Replay a late startup write while the scan is still blocked.
    await writeFile(resident, startup);
    await writeFile(resume, '');
  }
  const status = await worker;
  assert.equal(JSON.parse(await readFile(resident, 'utf8')), false);
  assert.equal(status.lastError, undefined);
  assert.ok(status.history.submission.lastRun);
  assert.equal(status.history.submission.lastScan, undefined);
  assert.equal((await readFile(calls, 'utf8')).trim().split('\n').length, 1);
});

test('工作台恢复漏过的每日任务，保留其他任务的截止时间，并尊重显式停止', async (t) => {
  const { configureCurator, controlCurator, curatorStatus, resumeCurator, runCurator, setCuratorTask } =
    await import('../../packages/curator/dist/index.js');
  const root = await mkdtemp(path.join(tmpdir(), 'superwiki-recover-'));
  const opts = { stateDir: root, projectId: 'storefront' };
  const repo = 'demo/wiki';
  const folder = path.join(root, 'demo/wiki/storefront');
  const schedule = { mode: 'daily', time: '12:15' };
  for (const kind of ['submission', 'bounty']) await configureCurator(repo, { kind, schedule }, opts);
  const expired = new Date(Date.now() - 86_400_000).toISOString();
  const later = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  await writeFile(path.join(folder, 'resident.json'), JSON.stringify(expired));
  await resumeCurator(repo, opts, () => assert.fail('旧配置不能按默认开关自行恢复'));
  await writeFile(path.join(folder, 'resident.json'), JSON.stringify({ since: expired }));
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
  assert.equal((await curatorStatus(repo, opts)).history.submission.nextScan, undefined);
  assert.equal(
    JSON.parse(await readFile(path.join(folder, 'status.json'), 'utf8')).history.submission.nextScan,
    expired,
  );
  await resumeCurator(repo, opts);
  const state = await until(
    (s) => s.history?.submission?.lastScan && s.history.submission.nextScan > expired,
  );
  assert.equal(state.lastError, undefined);
  assert.equal(state.history.bounty.nextScan, later);
  assert.ok(Date.parse(state.history.submission.nextScan) > Date.now());
  await controlCurator(repo, 'stop', opts);
  await until((s) => !s.running);
  assert.equal((await curatorStatus(repo, opts)).history.bounty.nextScan, undefined);
  await setCuratorTask(repo, 'bounty', false, opts);
  assert.equal((await curatorStatus(repo, opts)).history.bounty.nextScan, undefined);
  await resumeCurator(repo, opts);
  assert.equal((await curatorStatus(repo, opts)).running, false);
});

test('用户设置的轮询间隔不受旧环境变量影响，仅显式运行参数可覆盖', async (t) => {
  const { configureCurator, curatorStatus } = await import('../../packages/curator/dist/index.js');
  const stateDir = await mkdtemp(path.join(tmpdir(), 'wiki-interval-'));
  const opts = { stateDir, projectId: 'storefront' };
  const key = 'SUPERWIKI_CURATOR_INTERVAL_MS';
  const old = process.env[key];
  t.after(async () => {
    if (old === undefined) delete process.env[key];
    else process.env[key] = old;
    await rm(stateDir, { recursive: true, force: true });
  });
  process.env[key] = '1000';
  await configureCurator(
    'demo/wiki',
    { kind: 'submission', schedule: { mode: 'poll', intervalMinutes: 120 } },
    opts,
  );
  assert.equal((await curatorStatus('demo/wiki', opts)).intervals.submission, 7200000);
  assert.equal(
    (await curatorStatus('demo/wiki', { ...opts, pollIntervalMs: 200 })).intervals.submission,
    200,
  );
});

test('团队单项启动只开启指定任务，运行中改频率不补跑，最后一项关闭后退出', async (t) => {
  const { configureCurator, controlCurator, curatorStatus, toggleCuratorTask } =
    await import('../../packages/curator/dist/index.js');
  const stateDir = await mkdtemp(path.join(tmpdir(), 'wiki-toggle-'));
  const opts = { stateDir, projectId: 'storefront' };
  const repo = 'demo/wiki';
  const status = () => curatorStatus(repo, opts);
  const stopped = () => t.waitFor(async () => assert.equal((await status()).running, false));
  t.after(async () => {
    if ((await status()).running) {
      await controlCurator(repo, 'stop', opts);
      await stopped();
    }
    await rm(stateDir, { recursive: true, force: true });
  });
  const time = new Date(Date.now() + 3600000).toTimeString().slice(0, 5);
  for (const kind of ['bounty', 'dreaming'])
    await configureCurator(repo, { kind, schedule: { mode: 'daily', time } }, opts);
  const first = await toggleCuratorTask(repo, 'dreaming', true, opts);
  assert.deepEqual(first.tasks, { submission: false, bounty: false, dreaming: true, reviewSkill: false });
  await toggleCuratorTask(repo, 'bounty', true, opts);
  await t.waitFor(async () => assert.ok((await status()).history.bounty.nextScan));
  const deadline = (await status()).history.bounty.nextScan;
  for (const intervalMinutes of [60, 15]) {
    await configureCurator(repo, { kind: 'dreaming', schedule: { mode: 'poll', intervalMinutes } }, opts);
    await t.waitFor(async () => {
      const state = await status();
      assert.equal(state.pid, first.pid);
      assert.equal(state.intervals.dreaming, intervalMinutes * 60000);
      assert.ok(
        Math.abs(Date.parse(state.history.dreaming.nextScan) - Date.now() - intervalMinutes * 60000) < 10000,
      );
      assert.equal(state.history.dreaming.lastRun, undefined);
      assert.equal(state.history.bounty.nextScan, deadline);
    });
  }
  await toggleCuratorTask(repo, 'dreaming', false, opts);
  await toggleCuratorTask(repo, 'bounty', false, opts);
  await stopped();
});
