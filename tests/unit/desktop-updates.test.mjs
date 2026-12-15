import assert from 'node:assert/strict';
import test from 'node:test';
import { createUpdateController } from '../../apps/desktop/src/main/update-controller.ts';

test('推迟更新后会发现新版本，暂时离线保留原下载入口', async () => {
  const downloads = [];
  let latest = '2';
  const updates = createUpdateController('1', async () => {
    if (!latest) throw Error('离线');
    const version = latest;
    return {
      version,
      async download() {
        downloads.push(version);
        return null;
      },
    };
  });
  assert.equal((await updates.check()).nextVersion, '2');
  latest = '';
  assert.equal((await updates.check()).nextVersion, '2');
  latest = '3';
  assert.equal((await updates.check()).nextVersion, '3');
  assert.deepEqual(downloads, []);
  await updates.download();
  assert.deepEqual(downloads, ['3']);
});

test('后台检查只下载一次，下载完成后等待用户明确安装', async () => {
  const phases = [];
  const pending = Promise.withResolvers();
  let installs = 0;
  let downloads = 0;
  const updates = createUpdateController(
    '1',
    async () => ({
      version: '2',
      download: async () => {
        downloads++;
        return pending.promise;
      },
    }),
    { autoDownload: true, changed: (state) => phases.push(state.phase) },
  );
  const checking = updates.check();
  await Promise.resolve();
  assert.equal((await updates.check()).phase, 'downloading');
  assert.equal((await updates.download()).phase, 'downloading');
  pending.resolve({ phase: 'ready', install: () => installs++ });
  assert.equal((await checking).phase, 'ready');
  assert.equal((await updates.check()).phase, 'ready');
  assert.equal(downloads, 1);
  assert.equal(installs, 0);
  assert.deepEqual(phases, ['checking', 'downloading', 'ready']);
  updates.install();
  assert.equal(installs, 1);
});

test('重复检查和下载只启动一次；取消后可重新下载并定位已校验的文件', async () => {
  let checks = 0;
  let reveals = 0;
  const check = Promise.withResolvers();
  const downloads = [];
  const updates = createUpdateController('1.0.0', (version) => {
    assert.equal(version, '1.0.0');
    checks++;
    return check.promise;
  });
  const pendingCheck = updates.check();
  assert.equal((await updates.check()).phase, 'checking');
  assert.equal((await updates.download()).phase, 'checking');
  assert.equal(checks, 1);
  check.resolve({
    version: '2.0.0',
    download(progress) {
      const download = Promise.withResolvers();
      downloads.push({ ...download, progress });
      return download.promise;
    },
  });
  assert.equal((await pendingCheck).phase, 'available');
  const cancelled = updates.download();
  downloads[0].progress(25.7);
  assert.deepEqual(await updates.download(), {
    version: '1.0.0',
    nextVersion: '2.0.0',
    phase: 'downloading',
    percent: 26,
  });
  assert.equal(downloads.length, 1);
  downloads[0].resolve(null);
  assert.equal((await cancelled).phase, 'available');
  const retried = updates.download();
  downloads[0].progress(99);
  assert.equal(updates.status().percent, 0);
  downloads[1].resolve({ phase: 'manual', reveal: () => reveals++ });
  assert.equal((await retried).phase, 'manual');
  assert.throws(() => updates.install(), /先下载更新/);
  updates.reveal();
  assert.equal(reveals, 1);
});

test('检查及下载失败后可重新检查；安装器异步失败可重试且旧回调不覆盖新状态', async () => {
  let checks = 0;
  let downloads = 0;
  const installers = [];
  const updates = createUpdateController('1', async () => {
    checks++;
    if (checks === 1) throw Error('离线');
    if (checks === 2) return;
    return {
      version: '2',
      async download() {
        if (++downloads === 1) throw Error('校验失败');
        return { phase: 'ready', install: (onError) => installers.push(onError) };
      },
    };
  });
  assert.deepEqual(await updates.check(), { version: '1', phase: 'error', error: '离线' });
  assert.equal((await updates.check()).phase, 'current');
  await updates.check();
  assert.deepEqual(await updates.download(), { version: '1', phase: 'error', error: '校验失败' });
  await updates.check();
  assert.equal((await updates.download()).phase, 'ready');
  updates.install();
  assert.equal(updates.status().phase, 'installing');
  installers[0](Error('安装程序启动失败'));
  assert.equal(updates.status().error, '安装程序启动失败');
  await updates.check();
  await updates.download();
  updates.install();
  installers[0](Error('之前的错误'));
  assert.equal(updates.status().phase, 'installing');
  assert.equal(installers.length, 2);
});
