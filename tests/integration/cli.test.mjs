import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const cli = fileURLToPath(new URL('../../apps/cli/dist/cli.js', import.meta.url));
test('缺少 gh 时提示安装、PATH 和可直接运行的验证命令', () => {
  const emptyPath = fileURLToPath(new URL('./fixtures/', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 'wiki', 'init', 'example/team-wiki', '--json'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: emptyPath },
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(JSON.parse(result.stderr).error, /安装 GitHub CLI.*PATH.*gh --version/);
});
test('仅接受 GitHub 已支持的主机、协议与端口组合', async () => {
  const { repoSlug } = await import('../../packages/core/dist/index.js');
  for (const address of [
    'https://github.com:80/',
    'ssh://git@github.com:443/',
    'ssh://git@ssh.github.com:22/',
    'https://ssh.github.com:443/',
    'ssh://git@github.com.example/',
    'https://user@github.com/',
  ]) {
    assert.throws(() => repoSlug(address + 'example/team-wiki'), /GitHub 仓库/);
  }
});
test('未安装全局 CLI 也可显示使用说明和稳定的 JSON 错误', () => {
  const help = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /superwiki curator run/);
  const detail = spawnSync(process.execPath, [cli, 'help', 'project', 'join'], { encoding: 'utf8' });
  assert.equal(detail.status, 0, detail.stderr);
  assert.match(detail.stdout, /--read-only/);
  assert.doesNotMatch(detail.stdout, /--once/);
  for (const cmd of [
    ['wiki', 'sync', '--issue', '1'],
    ['question', 'show'],
    ['question', 'missing'],
    ['draft', 'publish'],
    ['nonesuch'],
    ['wiki', 'sync', 'unexpected'],
    ['sync'],
    ['curator', 'status', '--once'],
  ]) {
    const error = spawnSync(process.execPath, [cli, ...cmd, '--json'], { encoding: 'utf8' });
    assert.equal(error.status, 1);
    assert.ok(JSON.parse(error.stderr).error);
    assert.equal(error.stdout, '');
  }
});
