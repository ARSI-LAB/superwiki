import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

test('直接转人工的投稿能轮询到关闭、重开与合并，并在重启后保留最终状态', { timeout: 45_000 }, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-curator-lifecycle-'));
  const bin = path.join(temp, 'bin');
  const dir = path.join(temp, 'state/demo/wiki');
  await mkdir(bin);
  const script = fileURLToPath(new URL('./fixtures/curator-lifecycle-gh.mjs', import.meta.url));
  if (process.platform === 'win32') {
    await writeFile(path.join(bin, 'gh.cmd'), '@"' + process.execPath + '" "' + script + '" %*\r\n');
  } else {
    await copyFile(script, path.join(bin, 'gh'));
    await chmod(path.join(bin, 'gh'), 0o755);
  }
  const phaseFile = path.join(temp, 'phase');
  const commentsFile = path.join(temp, 'comments.json');
  await writeFile(commentsFile, '[]');
  const phase = async (value) => {
    await writeFile(phaseFile + '.tmp', value);
    await rename(phaseFile + '.tmp', phaseFile);
  };
  await phase('open');
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, SUPERWIKI_TEST_REMOTE_DIR: temp };
  delete env.SUPERWIKI_WEBHOOK_PORT;
  const args = [entry, '--repo', 'demo/wiki', '--state-dir', path.join(temp, 'state'), '--interval-ms', '150'];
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
  const gh = path.join(temp, process.platform === 'win32' ? 'gh.cmd' : 'gh');
  const unavailable = process.platform === 'win32' ? '@echo offline 1>&2\r\n@exit /b 1\r\n' : '#!/bin/sh\necho offline >&2\nexit 1\n';
  await writeFile(gh, unavailable, { mode: 0o755 });
  const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
  const proc = spawn(process.execPath, [cli, 'curator', 'run', '--once', '--repo', 'demo/wiki', '--json'], {
    env: { ...process.env, PATH: temp + path.delimiter + process.env.PATH, SUPERWIKI_CURATOR_HOME: path.join(temp, 'state') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  proc.stdout.on('data', (chunk) => { stdout += chunk; });
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  assert.equal((await once(proc, 'close'))[0], 1);
  assert.equal(stdout, '');
  assert.deepEqual(JSON.parse(stderr), { error: 'gh: offline' });
});

test('Webhook 常驻进程只做启动和手动扫描，记录本次运行的签名投递', { timeout: 20_000 }, async t => {
  const { createServer } = await import('node:net');
  const { createHmac } = await import('node:crypto');
  const { configureCurator, controlCurator, curatorStatus } = await import('../../packages/curator/dist/index.js');
  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  const temp = await mkdtemp(path.join(tmpdir(), 'superwiki-webhook-'));
  const opts = { stateDir: path.join(temp, 'state') };
  const repo = 'demo/wiki';
  const secret = 'test-signature-key';
  const config = { mode: 'webhook', port, publicUrl: 'https://example.org/github', secret };
  await configureCurator(repo, config, opts);
  await configureCurator(repo, { ...config, secret: '' }, opts);
  const gh = process.platform === 'win32' ? 'gh.cmd' : 'gh';
  const script = fileURLToPath(new URL('./fixtures/curator-lifecycle-gh.mjs', import.meta.url));
  if (process.platform === 'win32') {
    await writeFile(path.join(temp, gh), '@"' + process.execPath + '" "' + script + '" %*\r\n');
  } else {
    await copyFile(script, path.join(temp, gh));
    await chmod(path.join(temp, gh), 0o755);
  }
  const phase = path.join(temp, 'phase');
  await writeFile(phase, 'open');
  await writeFile(path.join(temp, 'comments.json'), '[]');
  const entry = fileURLToPath(new URL('../../packages/curator/dist/run.js', import.meta.url));
  const child = spawn(process.execPath, [entry, '--repo', repo, '--state-dir', opts.stateDir, '--interval-ms', '100'], {
    env: { ...process.env, SUPERWIKI_TEST_REMOTE_DIR: temp, PATH: temp + path.delimiter + process.env.PATH },
    stdio: 'ignore',
  });
  const done = once(child, 'exit');
  t.after(async () => { child.kill(); await done; await rm(temp, { recursive: true, force: true }); });
  async function waitStatus(predicate) {
    for (let i = 0; i < 100; i++) {
      const status = await curatorStatus(repo, opts);
      if (status.lastError) throw Error(status.lastError);
      if (predicate(status)) return status;
      await delay(50);
    }
    assert.fail('状态更新超时');
  }
  const startup = await waitStatus(s => s.listenPort === port && s.recent[0]?.status === 'review');
  assert.equal(startup.activeMode, 'webhook');
  assert.equal(JSON.stringify(startup).includes(secret), false);
  await writeFile(phase, 'closed');
  async function send(event, key, slug) {
    const body = JSON.stringify({ repository: { full_name: slug }, pull_request: { number: 51 } });
    return fetch('http://127.0.0.1:' + port + '/github', { method: 'POST', body,
      headers: {
        'x-github-event': event, 'x-github-delivery': 'delivery-1',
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
  await controlCurator(repo, 'scan', opts);
  const scanned = await waitStatus(s => s.recent[0]?.status === 'closed');
  assert.ok(scanned.lastPollAt > startup.lastPollAt);
  await writeFile(phase, 'open');
  assert.equal((await send('pull_request', secret, repo)).status, 202);
  const reopened = await waitStatus(s => s.recent[0]?.status === 'review');
  assert.equal(reopened.lastPollAt, scanned.lastPollAt);
  await controlCurator(repo, 'stop', opts);
  assert.equal((await done)[0], 0);
  const stopped = await curatorStatus(repo, opts);
  assert.equal(stopped.running, false);
  assert.equal(stopped.listenPort, undefined);
  assert.equal(stopped.delivery, undefined);
});
